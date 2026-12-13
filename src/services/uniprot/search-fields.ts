/**
 * @fileoverview Suggested UniProtKB search fields for an explicit unknown-field rejection.
 * @module services/uniprot/search-fields
 */
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';

/** Only the complete, bounded diagnostic qualifies. Keep field names out of public error data. */
export class UnknownSearchField extends McpError {
  readonly fields: string[];
  suggestions: string[] = [];

  constructor(message: string, fields: string[], cause: McpError) {
    super(JsonRpcErrorCode.InvalidParams, message, undefined, { cause });
    this.fields = fields;
  }
}

/** Retain the tool's declared hint verbatim unless a close match is available. */
export function searchRecovery(error: McpError, hint: string) {
  if (!(error instanceof UnknownSearchField && error.suggestions.length)) return;
  return { recovery: { hint: `${hint} Try ${error.suggestions.join(', ')}.` } };
}

const term = z.string().regex(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/);
const group = z.array(
  z.object({
    term: term.optional(),
    autoCompleteQueryTerm: term.optional(),
    items: z.array(z.unknown()).optional(),
    siblings: z.array(z.unknown()).optional(),
  }),
);

/** Traverse groups iteratively, including aliases and siblings at every depth. */
function vocabulary(input: unknown): string[] | undefined {
  const pending = [input];
  const terms = new Set<string>();
  while (pending.length) {
    const parsed = group.safeParse(pending.pop());
    if (!parsed.success) return;
    for (const field of parsed.data) {
      if (field.term) terms.add(field.term);
      if (field.autoCompleteQueryTerm) terms.add(field.autoCompleteQueryTerm);
      if (field.items) pending.push(field.items);
      if (field.siblings) pending.push(field.siblings);
    }
  }
  return terms.size ? [...terms] : undefined;
}

/** Match complete words, not arbitrary substrings (e.g. date in lit_pubdate). */
function closeMatch(candidate: string, field: string): boolean {
  if (candidate === field) return false;
  if (`_${candidate}_`.includes(`_${field}_`)) return true;
  // One insertion, deletion or substitution on a longer name.
  if (field.length < 5 || Math.abs(candidate.length - field.length) > 1) return false;
  let i = 0;
  while (i < field.length && field[i] === candidate[i]) i++;
  return (
    field.slice(i + Number(field.length >= candidate.length)) ===
    candidate.slice(i + Number(candidate.length >= field.length))
  );
}

/** One bounded fetch per service, shared across callers. Only successful reads stay cached. */
export class SearchFields {
  private load: Promise<string[] | undefined> | undefined;

  async suggest(
    error: UnknownSearchField,
    ctx: Context,
    baseUrl: string,
    timeoutMs: number,
  ): Promise<void> {
    ctx.signal.throwIfAborted();
    // A slow primary request must not spend the remainder of the client's minute on a hint.
    if (Date.now() - Date.parse(ctx.timestamp) + timeoutMs >= 60_000) return;
    this.load ??= this.read(baseUrl, timeoutMs).then((terms) => {
      if (!terms) this.load = undefined;
      return terms;
    });
    // Each waiter owns its cancellation. The request has its own independent deadline.
    const cancelled = Promise.withResolvers<never>();
    const abort = () => cancelled.reject(ctx.signal.reason);
    ctx.signal.addEventListener('abort', abort, { once: true });
    try {
      const terms = await Promise.race([this.load, cancelled.promise]);
      ctx.signal.throwIfAborted();
      if (terms)
        error.suggestions = terms.filter((candidate) =>
          error.fields.some((field) => closeMatch(candidate, field)),
        );
    } finally {
      ctx.signal.removeEventListener('abort', abort);
    }
  }

  private async read(baseUrl: string, timeoutMs: number): Promise<string[] | undefined> {
    const signal = AbortSignal.timeout(timeoutMs);
    let body: unknown;
    try {
      const response = await fetch(`${baseUrl}/configure/uniprotkb/search-fields`, { signal });
      if (!response.ok) {
        await response.body?.cancel();
        return;
      }
      body = await response.json();
    } catch (error) {
      if (!signal.aborted && !(error instanceof SyntaxError || error instanceof TypeError))
        throw error;
      return;
    }
    return vocabulary(body);
  }
}
