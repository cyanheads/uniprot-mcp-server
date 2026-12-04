/**
 * @fileoverview The release headers rest.uniprot.org sends on every response, for
 *   stubbed upstream responses in the release-reporting tests (#62).
 * @module tests/release-headers
 */

/** Release 2026_04 as rest.uniprot.org named it on every response (captured 2026-12-04). */
export const RELEASE_2026_04 = {
  'X-UniProt-Release': '2026_04',
  'X-UniProt-Release-Date': '04-November-2026',
} as const;

/** A second, earlier release, for calls whose responses name two. */
export const RELEASE_2026_03 = {
  'X-UniProt-Release': '2026_03',
  'X-UniProt-Release-Date': '17-September-2026',
} as const;

/** `response` with release headers set: `RELEASE_2026_04` unless `headers` names others. */
export function released(
  response: Response,
  headers: Readonly<Record<string, string>> = RELEASE_2026_04,
): Response {
  for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
  return response;
}
