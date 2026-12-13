/**
 * @fileoverview GO and database references shared by UniProtKB entries and hits.
 * @module mcp-server/tools/protein-annotations
 */
import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline, markdown } from '@cyanheads/mcp-ts-core/utils';

/** Optional GO rows in upstream order. */
export const GoTermsSchema = z
  .array(
    z
      .object({
        id: z.string().describe('GO identifier, e.g. "GO:0006915".'),
        term: z
          .string()
          .describe('GO term label, e.g. "apoptotic process", or "unknown" when absent.'),
        aspect: z
          .string()
          .describe(
            'GO aspect: P (process), F (function), C (component), or "unknown" when unspecified.',
          ),
        evidenceType: z
          .string()
          .optional()
          .describe(
            'GO evidence code and its assigning source, e.g. "IDA:UniProtKB" or "IEA:InterPro". Omitted when none.',
          ),
      })
      .describe('A Gene Ontology annotation.'),
  )
  .optional()
  .describe('GO annotations. Absent when none.');

/** Each database maps to all its IDs. */
export const XrefsSchema = z
  .record(
    z.string(),
    z.array(z.string().describe('A cross-reference identifier in that database.')),
  )
  .optional()
  .describe('Cross-reference IDs grouped by database. GO rows are in goTerms. Absent when none.');

/** An entity-shaped run ending a value (`&amp`, `&#38`), which a `;` written after it completes. */
const TRAILING_REFERENCE = /&(?=(?:#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31})$)/;

/**
 * An upstream value as running text, read back exactly as UniProt sent it: `escapeMarkdownInline`,
 * plus a backslash before the `&` of an entity-shaped run that ends the value, since the `;` of a
 * list or clause separator written after it ("…&amp; physiological direction") would complete a
 * reference the escaper, seeing the value alone, leaves open. Identifiers — accessions, feature IDs,
 * RHEA, CHEBI, GO, and keyword IDs, evidence strings — never come through here: their `|` and
 * intraword `_` form no Markdown outside a table.
 */
export function inlineText(value: string): string {
  return escapeMarkdownInline(value).replace(TRAILING_REFERENCE, '\\&');
}

/** Render every term with its aspect and evidence when supplied. */
export function renderGo(terms: NonNullable<z.infer<typeof GoTermsSchema>>): string {
  return `**GO:** ${terms.map((g) => `${g.id} [${inlineText(g.aspect)}] ${inlineText(g.term)}${g.evidenceType ? ` (${inlineText(g.evidenceType)})` : ''}`).join('; ')}`;
}

/** Keep database names and IDs copyable, including punctuation. */
export function renderXrefs(xrefs: Record<string, string[]>): string[] {
  const lines = ['**Cross-references:**'];
  for (const [db, ids] of Object.entries(xrefs))
    lines.push(
      `- ${markdown().inlineCode(db).build()}: ${ids.map((id) => markdown().inlineCode(id).build()).join(', ')}`,
    );
  return lines;
}
