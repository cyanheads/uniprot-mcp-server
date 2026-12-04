/**
 * @fileoverview The UniProt releases one call's upstream responses name. Every
 *   rest.uniprot.org response carries `X-UniProt-Release` (e.g. "2026_04") and
 *   `X-UniProt-Release-Date` (e.g. "04-November-2026"), and a cached response
 *   carries the release that produced it, so one call can read two. The request
 *   layer records each response's release here, per call and in first-seen
 *   order, and mirrors the log into the call's enrichment; resources read it back.
 * @module services/uniprot/release-log
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';

/** One release a response named. `date` is `YYYY-MM-DD`, omitted when the date header was absent or unreadable. */
export type UniProtRelease = { release: string; date?: string };

const RELEASE_HEADER = 'x-uniprot-release';
const RELEASE_DATE_HEADER = 'x-uniprot-release-date';

/** The headers that name a release, for `fetchWithTimeout`'s `errorHeaders` to copy off a non-2xx. */
export const RELEASE_HEADERS = [RELEASE_HEADER, RELEASE_DATE_HEADER];

/**
 * Each call's releases, keyed by its `ctx.enrich`: the framework creates one per
 * call, and every `{ ...ctx, signal }` the service derives copies it by
 * reference, so a call's derived contexts share one log while concurrent calls on
 * the one shared service instance never do.
 */
const logs = new WeakMap<Context['enrich'], UniProtRelease[]>();

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

/**
 * The release date header, `DD-Month-YYYY` (a one-digit day, any case, and a
 * three-letter month read too), as `YYYY-MM-DD`; undefined for any other form or
 * a day the month does not have.
 */
function parseReleaseDate(value: string | null): string | undefined {
  const match = value?.trim().match(/^(\d{1,2})-([A-Za-z]+)-(\d{4})$/);
  if (!match) return;
  const [, dayText = '', name = '', yearText = ''] = match;
  const lower = name.toLowerCase();
  const month = MONTHS.findIndex((m) => m === lower || m.slice(0, 3) === lower);
  if (month === -1) return;
  const day = Number(dayText);
  const year = Number(yearText);
  const date = new Date(Date.UTC(year, month, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day)
    return;
  return `${yearText}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Record the release `headers` name for the call `ctx` belongs to, unless the call
 * already saw it, and mirror the call's releases into its enrichment. A response
 * naming no release (absent or blank) records nothing.
 */
export function recordRelease(ctx: Context, headers: Headers): void {
  const release = headers.get(RELEASE_HEADER)?.trim();
  if (!release) return;
  let log = logs.get(ctx.enrich);
  if (!log) {
    log = [];
    logs.set(ctx.enrich, log);
  }
  if (log.some((seen) => seen.release === release)) return;
  const date = parseReleaseDate(headers.get(RELEASE_DATE_HEADER));
  log.push({ release, ...(date ? { date } : {}) });
  ctx.enrich({ uniprotReleases: [...log] });
}

/** Record the release a non-2xx response named, from the headers `fetchWithTimeout` copied onto its error. */
export function recordFailedRelease(ctx: Context, err: unknown): void {
  const headers =
    err instanceof McpError ? (err.data?.headers as Record<string, string> | undefined) : undefined;
  if (headers) recordRelease(ctx, new Headers(headers));
}

/** `{ uniprotReleases }` with the call's releases in first-seen order; `{}` when no response named one. */
export function uniprotReleasesField(ctx: Context): { uniprotReleases?: UniProtRelease[] } {
  const log = logs.get(ctx.enrich);
  return log ? { uniprotReleases: [...log] } : {};
}
