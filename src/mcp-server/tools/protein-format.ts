/**
 * @fileoverview Text fragments the tools render the same way in `content[]`: a
 *   row's molecule label, a protein's length with its sequence flags, an inactive
 *   accession's description, and the enrichment trailer's notice. Each returns
 *   Markdown that is already safe — the upstream and caller text inside it is
 *   escaped, so a CommonMark parse reads it back as written — and callers
 *   interpolate it as-is.
 * @module mcp-server/tools/protein-format
 */

import { escapeMarkdownInline, markdown } from '@cyanheads/mcp-ts-core/utils';
import { describeInactiveInFull } from '@/services/uniprot/types.js';

/** A row's molecule as a leading label ("Isoform 2: "), or nothing when it has none. */
export function moleculeLabel(molecule: string | undefined): string {
  return molecule ? `${escapeMarkdownInline(molecule)}: ` : '';
}

/** A protein's length in residues, with its sequence flags when UniProt sets any: "393 aa", "50 aa (Fragment)". */
export function lengthLabel(length: number, sequenceFlags: string[] | undefined): string {
  return `${length} aa${sequenceFlags?.length ? ` (${escapeMarkdownInline(sequenceFlags.join(', '))})` : ''}`;
}

/**
 * `describeInactiveInFull` with UniProt's free-text reason and deletion reason
 * escaped. The accessions and the UniParc ID in the sentence are identifiers and
 * stay as written; escaping leaves MERGED, DEMERGED, and DELETED unchanged, so
 * the sentence takes the branch it would unescaped.
 */
export function inactiveDescription(entry: Parameters<typeof describeInactiveInFull>[0]): string {
  return describeInactiveInFull({
    ...entry,
    reason: entry.reason && escapeMarkdownInline(entry.reason),
    deletedReason: entry.deletedReason && escapeMarkdownInline(entry.deletedReason),
  });
}

/**
 * A notice as the trailer's block quote, escaped so the caller and upstream text
 * it names reads back as written: the framework quotes a notice line by line and
 * escapes nothing, so each tool's `enrichmentTrailer.notice.render` calls this.
 * `copyable` marks the range of the notice an agent passes back in its next call
 * (a filter, a ticket), which renders as a code span so it carries no escape —
 * unless it holds a line break, which a code span would read back as a space.
 */
export function quoteNotice(notice: string, copyable?: { start: number; end: number }): string {
  const value = copyable ? notice.slice(copyable.start, copyable.end) : '';
  const text =
    copyable && value && !/[\r\n]/.test(value)
      ? `${escapeMarkdownInline(notice.slice(0, copyable.start))}${markdown().inlineCode(value).build()}${escapeMarkdownInline(notice.slice(copyable.end))}`
      : escapeMarkdownInline(notice);
  // The escaper writes each line break as a hard break, so the quote holds one paragraph.
  return text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}
