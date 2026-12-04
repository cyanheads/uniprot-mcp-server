/**
 * @fileoverview The `uniprotReleases` enrichment field every tool declares: its
 *   schema and its `content[]` trailer line. The service layer records the
 *   releases (`services/uniprot/release-log`) and enriches the call with them.
 * @module mcp-server/tools/release-enrichment
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import type { UniProtRelease } from '@/services/uniprot/release-log.js';

export const UniProtReleasesSchema = z
  .array(
    z
      .object({
        release: z.string().describe('Release number, e.g. "2026_04".'),
        date: z
          .string()
          .optional()
          .describe('Release date, YYYY-MM-DD; omitted when absent or unreadable.'),
      })
      .describe('One UniProt release.'),
  )
  .optional()
  .describe(
    "UniProt releases this call's responses named, first seen first; more than one when a cached response came from an older release. Absent when none named one.",
  );

/** `**UniProt release:** 2026_04 (2026-11-04)`; several are listed after `**UniProt releases:**`. */
export function renderUniProtReleases(releases: UniProtRelease[]): string {
  const listed = releases
    .map(({ release, date }) => `${escapeMarkdownInline(release)}${date ? ` (${date})` : ''}`)
    .join(', ');
  return `**UniProt release${releases.length === 1 ? '' : 's'}:** ${listed}`;
}
