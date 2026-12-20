/**
 * @fileoverview Lineages, GO and database references shared by UniProtKB entries and hits.
 * @module mcp-server/tools/protein-annotations
 */
import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline, markdown } from '@cyanheads/mcp-ts-core/utils';

/** The gene list is required even when no selected names exist. */
export const GeneNamesSchema = z
  .array(z.string().describe('A gene name, synonym, ordered-locus name, or ORF name.'))
  .describe(
    'Selected names of each gene in UniProt order: primary, synonyms, ordered-locus names and ORF names. All categories by default or with gene_names.',
  );

/** Taxonomy records carry a rank for each ancestor. */
export const LineageEntrySchema = z
  .object({
    taxonId: z.number().describe('NCBI taxonomy ID of the lineage node.'),
    scientificName: z.string().describe('Scientific name of the lineage node.'),
    commonName: z.string().optional().describe('Common name of the node. Omitted when none.'),
    rank: z.string().describe('Taxonomic rank, e.g. "phylum", "clade", "no rank".'),
  })
  .describe('A node in the lineage, ordered root → near.');

/** UniProtKB may omit the rank on a protein's ancestor. */
export const ProteinLineageSchema = z
  .array(
    LineageEntrySchema.partial({ rank: true }).describe('An ancestor in root-to-parent order.'),
  )
  .optional()
  .describe(
    'All ancestors in UniProt order, including hidden nodes. Only when lineage is requested and available.',
  );

/** Render every ancestor, retaining any common name and rank. */
export function renderLineage(nodes: NonNullable<z.infer<typeof ProteinLineageSchema>>): string {
  const labels = nodes.map(
    ({ scientificName, commonName, taxonId, rank }) =>
      `${inlineText(scientificName)}${commonName ? ` (${inlineText(commonName)})` : ''} [taxon ${taxonId}${rank ? `, ${inlineText(rank)}` : ''}]`,
  );
  return `**Lineage:** ${labels.join(' → ')}`;
}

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
