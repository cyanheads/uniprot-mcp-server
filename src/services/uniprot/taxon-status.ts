/**
 * @fileoverview The status of a taxon ID in UniProt taxonomy, as the best-effort
 *   lookup `UniProtService.taxonStatus` reads it, and the sentence it adds to an empty
 *   taxon-filtered result. UniProtKB files entries under the current taxon only, so a
 *   merged, deleted, or unknown taxon ID matches nothing; naming why beats advising a
 *   broader search.
 * @module services/uniprot/taxon-status
 */

/**
 * What UniProt taxonomy says of `taxonId`. `merged` names the successor UniProt
 * redirects it to. `unavailable` means the status is unknown — the lookup failed, ran
 * out of time, or answered in a form this server cannot classify — and is never read
 * as active or absent.
 */
export type TaxonStatus = { taxonId: number } & (
  | { status: 'active' }
  | { status: 'merged'; successor: number }
  | { status: 'deleted' }
  | { status: 'no_record' }
  | { status: 'unavailable' }
);

/** The tool input a taxon ID arrived in, named in a merged taxon's retry advice. */
export type TaxonInputName = 'organism_id' | 'taxon_id' | 'tax_id';

/**
 * The sentence an empty taxon-filtered result (a search, an ID-mapping page, a
 * reference-proteome lookup) adds for its taxon's status, and whether it takes the
 * place of that result's usual advice (broaden, check syntax, a parent taxon). A
 * merged, deleted, or unknown taxon explains the empty result, so its sentence replaces
 * the advice; an unchecked status keeps the advice and says so; an active taxon adds
 * nothing.
 */
export function taxonStatusAdvice(
  status: TaxonStatus,
  input: TaxonInputName,
): { sentence: string; replacesAdvice: boolean } | undefined {
  switch (status.status) {
    case 'active':
      return;
    case 'merged':
      return {
        sentence: `Taxon ${status.taxonId} was merged into ${status.successor}. Retry with ${input} ${status.successor}.`,
        replacesAdvice: true,
      };
    case 'deleted':
      return {
        sentence: `Taxon ${status.taxonId} was deleted from UniProt taxonomy.`,
        replacesAdvice: true,
      };
    case 'no_record':
      return { sentence: `UniProt taxonomy has no taxon ${status.taxonId}.`, replacesAdvice: true };
    case 'unavailable':
      return {
        sentence: `Whether taxon ${status.taxonId} is still active could not be checked.`,
        replacesAdvice: false,
      };
  }
}
