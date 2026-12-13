/**
 * @fileoverview Shared projection and output for UniProtKB search and proteome pages.
 * @module mcp-server/tools/protein-hit
 */
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { GoTermsSchema, XrefsSchema } from '@/mcp-server/tools/protein-annotations.js';
import {
  ignoredFieldsNotice,
  SEARCH_FIELD_LIST,
  searchFieldRequest,
} from '@/services/uniprot/return-fields.js';

/** Fields change the page projection without changing the query cursor. */
export const HitFieldsSchema = z
  .string()
  .optional()
  .describe(
    `Comma-separated UniProtKB return fields, case-insensitive. Omit for the default hit with name, genes, organism, length, reviewed status, annotation score, protein existence and a function snippet. Identity always comes back. Include cc_function to keep the snippet. Supported fields: ${SEARCH_FIELD_LIST}. Use "go,xref_interpro,xref_mane-select" for annotations. Each GO selector returns all GO rows UniProt sends, which may mix aspects. Reduce size for heavily annotated hits. Unsupported names appear in ignoredFields with a notice. Malformed values can fail invalid_query.`,
  );

/** Names omitted from the upstream projection. */
export const IgnoredFieldsSchema = z
  .array(z.string().describe('A requested field name, lowercased, that hits do not carry.'))
  .optional()
  .describe(
    'Names in fields that hits do not carry, in request order — left out of the UniProt request, so the search answered without them. Absent when every name was returned.',
  );

/** Report skipped names alongside any other notices on this page. */
export function hitProjection(input: string | undefined, ctx: Context, notices: string[]) {
  // A requested field a hit cannot carry is not fetched; the search answers without it and says so.
  const { fields, ignored } = searchFieldRequest(input);
  if (ignored.length > 0) {
    ctx.enrich({ ignoredFields: ignored });
    notices.push(ignoredFieldsNotice(ignored, 'search'));
  }
  return fields === undefined ? {} : { fields };
}

/** A hit includes requested annotations only when UniProt supplies them. */
export const ProteinHitSchema = z
  .object({
    accession: z
      .string()
      .describe(
        'UniProtKB primary accession, e.g. "P04637". The lookup key for uniprot_get_entry and uniprot_get_sequence.',
      ),
    entryName: z
      .string()
      .describe('UniProtKB mnemonic ID, e.g. "P53_HUMAN". Not an input key — use accession.'),
    proteinName: z
      .string()
      .optional()
      .describe('Recommended full protein name. Omitted when the entry has none.'),
    geneNames: z
      .array(z.string().describe('A gene name, synonym, ordered-locus name, or ORF name.'))
      .describe(
        'Every name of each gene for the protein in UniProt order: gene name, synonyms, ordered-locus names (e.g. "b3296", "JW3258"), and ORF names (e.g. "J0580").',
      ),
    organism: z
      .object({
        scientificName: z.string().describe('Organism scientific name, e.g. "Homo sapiens".'),
        commonName: z
          .string()
          .optional()
          .describe('Organism common name, e.g. "Human". Omitted when none.'),
        taxonId: z.number().describe('NCBI taxonomy ID, e.g. 9606.'),
      })
      .describe('Source organism.'),
    length: z.number().describe('Canonical sequence length in residues.'),
    sequenceFlags: z
      .array(z.string().describe('One flag, as UniProt words it.'))
      .optional()
      .describe(
        'UniProt\'s sequence flags: "Fragment" or "Fragments" (several non-adjacent pieces) when the sequence is incomplete, so length counts only the residues UniProt holds, not the whole protein; "Precursor" when the sequence is processed into a shorter mature form (signal, propeptide, transit peptide, or initiator methionine cleaved). Omitted when UniProt flags none.',
      ),
    reviewed: z
      .boolean()
      .describe(
        'True for reviewed Swiss-Prot (manually curated), false for unreviewed TrEMBL (computationally predicted).',
      ),
    annotationScore: z
      .number()
      .describe('Annotation confidence on a 1–5 scale; higher means more curation evidence.'),
    proteinExistence: z
      .string()
      .describe(
        'Evidence level for the protein\'s existence, e.g. "1: Evidence at protein level".',
      ),
    functionSnippet: z
      .string()
      .optional()
      .describe(
        'Opening of the first FUNCTION annotation, evidence references stripped: whole sentences within 250 characters (at least the first; one over 400 is cut at a word and ends with …). The complete annotation with evidence is uniprot_get_entry function. Omitted when no function is annotated.',
      ),
    functionSnippetMolecule: z
      .string()
      .optional()
      .describe(
        'The isoform, chain, or peptide the functionSnippet annotation is about, as UniProt names it, e.g. "Glucagon" or "Isoform 2". Omitted when UniProt names none, so the snippet is about the protein the hit describes, and whenever functionSnippet is.',
      ),
    goTerms: GoTermsSchema,
    xrefs: XrefsSchema,
  })
  .describe('A UniProtKB search hit.');
