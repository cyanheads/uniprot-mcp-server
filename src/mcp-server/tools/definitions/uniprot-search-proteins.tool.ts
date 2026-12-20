/**
 * @fileoverview uniprot_search_proteins — the discovery entry point. Searches
 *   UniProtKB by free text (`text_search`) or a structured Lucene `query`,
 *   foregrounds the reviewed (Swiss-Prot) filter, optionally returns upstream
 *   facet counts, and walks results with an opaque forward cursor. Inactive
 *   accessions the query names are split into inactive[], never built into
 *   hits; an `active:false` branch keeps the reviewed and organism filters from
 *   dropping them. Chain the result accessions into uniprot_get_entry.
 * @module mcp-server/tools/definitions/uniprot-search-proteins
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { activeServerConfig } from '@/config/server-config.js';
import { clampPageSize, countInput, PAGE_SIZE_CAP } from '@/mcp-server/tools/input-limits.js';
import { renderGo, renderLineage, renderXrefs } from '@/mcp-server/tools/protein-annotations.js';
import {
  inactiveDescription,
  lengthLabel,
  moleculeLabel,
  quoteNotice,
} from '@/mcp-server/tools/protein-format.js';
import {
  HitFieldsSchema,
  hitProjection,
  IgnoredFieldsSchema,
  ProteinHitSchema,
} from '@/mcp-server/tools/protein-hit.js';
import {
  renderUniProtReleases,
  UniProtReleasesSchema,
} from '@/mcp-server/tools/release-enrichment.js';
import { queryCursor } from '@/services/uniprot/query-cursor.js';
import { searchRecovery } from '@/services/uniprot/search-fields.js';
import { taxonStatusAdvice } from '@/services/uniprot/taxon-status.js';
import type { SearchPage } from '@/services/uniprot/types.js';
import {
  ACCESSION_TOKEN_REGEX,
  groupClause,
  MAX_OR_CONDITIONS,
  orConditionCount,
  unbalancedParenthesis,
} from '@/services/uniprot/types.js';
import { getUniProtService, isCursorRejection } from '@/services/uniprot/uniprot-service.js';

const LUCENE_PUNCTUATION = /[+\-!(){}[\]^"~:\\/&|]/g;
const LUCENE_BOOLEAN_WORD = /(?<![\p{L}\p{N}_])(?:AND|OR|NOT)(?![\p{L}\p{N}_])/gu;
/** An organism_id: clause in a structured query; UniProt reads field names in any case. */
const EXACT_NODE_CLAUSE = /\borganism_id:/i;

/** UniProt expands even backslash-escaped wildcards outside a quoted term. */
function plainTextClause(text: string): string {
  return text.replace(/\S+/gu, (term) =>
    /[*?]/.test(term)
      ? `"${term.replace(/["\\]/g, '\\$&')}"`
      : term.replace(LUCENE_PUNCTUATION, '\\$&').replace(LUCENE_BOOLEAN_WORD, '"$&"'),
  );
}

const InactiveHitSchema = z
  .object({
    accession: z.string().describe('The inactive UniProtKB accession the query matched.'),
    reason: z
      .string()
      .optional()
      .describe(
        'UniProt inactiveReasonType: MERGED, DEMERGED, or DELETED. Omitted when UniProt names none.',
      ),
    replacedBy: z
      .array(z.string().describe('A replacement UniProtKB accession.'))
      .optional()
      .describe(
        'Accessions that replace it — the merge target (MERGED) or the demerge products (DEMERGED). Look these up instead.',
      ),
    deletedReason: z
      .string()
      .optional()
      .describe('Why UniProt deleted the entry, when it says. Present on DELETED only.'),
    uniParcId: z
      .string()
      .optional()
      .describe('UniParc ID that still holds the sequence, when UniProt gives one.'),
  })
  .describe('An inactive accession the query matched, with where to go instead.');

export const searchProteins = tool('uniprot_search_proteins', {
  title: 'uniprot-mcp-server: search proteins',
  description:
    'Search UniProtKB and return curated protein records. Pass text_search for a plain-language query (the 80% case) or query for the full Lucene field syntax (gene:TP53 AND organism_id:9606 AND reviewed:true) — exactly one is required. Reviewed (Swiss-Prot) entries are manually curated; unreviewed (TrEMBL) are computationally predicted and ~30x more numerous, so reviewed defaults to true to avoid drowning in predictions — set it false to search both tiers together (for TrEMBL only, put reviewed:false in query). The organism_id and reviewed filters apply to the whole query. Request facets (e.g. reviewed, model_organism) for server-side count breakdowns. Results page forward with an opaque cursor; UniProtKB has no offset paging. An inactive accession the query names (merged, demerged, or deleted) comes back in inactive[] with the accessions that replace it, never as a result — the reviewed and organism_id filters do not drop it. This is the discovery entry point — chain results[].accession into uniprot_get_entry for full records, or uniprot_get_sequence for FASTA.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    text_search: z
      .string()
      .optional()
      .describe(
        'Plain-language search across protein names, gene names, and function, e.g. "kinase apoptosis". UniProt tokenizes punctuation and uppercase AND/OR/NOT as text. * and ? do not expand here and cannot be the only terms. Use query for wildcards, operators and field syntax. Provide this OR query, not both.',
      ),
    query: z
      .string()
      .optional()
      .describe(
        'UniProtKB Lucene query with field prefixes — gene, organism_id, keyword (KW-xxxx), go (GO id), reviewed, protein_name, family, length, existence, accession. Example: "gene:BRCA1 AND organism_id:9606 AND reviewed:true". Provide this OR text_search, not both. Filter by first publication with date_created:[2002-01-01 TO 2005-12-31], by last entry change with date_modified or by last sequence change with date_sequence_modified.',
      ),
    reviewed: z
      .boolean()
      .default(true)
      .describe(
        'Restrict to reviewed Swiss-Prot entries. Defaults to true (curated only). false applies no tier filter, returning reviewed and unreviewed TrEMBL entries together; for TrEMBL only, put reviewed:false in query. Ignored when query already contains a reviewed: clause; plain text never overrides this filter. An inactive accession the query names carries no tier and still comes back in inactive[].',
      ),
    organism_id: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Restrict to an NCBI taxon and its descendants, including strains and subspecies, e.g. 9606 for human or 562 for E. coli. Applies taxonomy_id to the whole query, except that an inactive accession the query names carries no organism and still comes back in inactive[]; use an explicit organism_id: clause in query for an exact taxon. Resolve names with uniprot_get_taxonomy.',
      ),
    fields: HitFieldsSchema,
    facets: z
      .string()
      .optional()
      .describe(
        'Comma-separated upstream facet names for count breakdowns, e.g. "reviewed,model_organism,proteins_with". Returns a facets array alongside the hits.',
      ),
    size: countInput(PAGE_SIZE_CAP, (clamped) => {
      const fallback = activeServerConfig().defaultPageSize;
      return clamped
        ? `Number of hits per page. Default ${fallback}; a value above ${PAGE_SIZE_CAP}, UniProt's page maximum, returns ${PAGE_SIZE_CAP} and says so.`
        : `Number of hits per page, at most ${PAGE_SIZE_CAP}. Default ${fallback}.`;
    }).optional(),
    cursor: z
      .string()
      .optional()
      .describe(
        'Opaque forward cursor from this tool for the same exact effective query and filters. Size, fields, and facets may change. Older raw cursors are rejected; restart without cursor. Random access to page N is not supported.',
      ),
  }),
  output: z.object({
    results: z
      .array(ProteinHitSchema)
      .describe('Matching active protein hits for this page. Inactive accessions are in inactive.'),
    inactive: z
      .array(InactiveHitSchema)
      .optional()
      .describe(
        "Matching accessions that are inactive in UniProtKB (merged, demerged, or deleted) — not proteins to read, but pointers to the accessions that replace them. Present only when the page held any. Under the reviewed or organism_id filter these are the accessions query or text_search names, unless the query already spends more than 98 of UniProt's 100 OR conditions (each OR operand or space-separated term is one); with reviewed: false and no organism_id, every inactive accession the query matches comes back.",
      ),
    facets: z
      .array(
        z
          .object({
            name: z.string().describe('Facet identifier, e.g. "reviewed".'),
            label: z.string().describe('Human-readable facet label, e.g. "Status".'),
            values: z
              .array(
                z
                  .object({
                    value: z.string().describe('Facet value, e.g. "true".'),
                    label: z
                      .string()
                      .describe('Human-readable value label, e.g. "Reviewed (Swiss-Prot)".'),
                    count: z.number().describe('Number of matches in this bucket.'),
                  })
                  .describe('A single facet bucket.'),
              )
              .describe('Count buckets for this facet.'),
          })
          .describe('A server-side facet breakdown.'),
      )
      .optional()
      .describe('Upstream facet count breakdowns. Present only when facets were requested.'),
  }),
  enrichment: {
    totalResults: z
      .number()
      .describe(
        'Total matches for the query before pagination (from the upstream result count), inactive accessions included — they fall in no facet bucket, so facet counts can sum below it.',
      ),
    effectiveQuery: z
      .string()
      .describe('The query as the server assembled and sent it to UniProtKB.'),
    cursor: z
      .string()
      .optional()
      .describe('Forward cursor for the next page. Absent on the last page.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance: the requested and applied size when size was above the 500-row page maximum; when fields named fields hits do not carry, those fields, where to get them, and the fields hits carry; and, when nothing matched, how to broaden — distinguishing plain text from a structured query — except that an organism_id taxon UniProt taxonomy merged (naming the organism_id to retry with), deleted, or has no record of is named instead, and one whose status could not be checked is said to be unchecked; when a structured query with an organism_id: clause matched nothing, also that organism_id: matches the exact taxon node only while taxonomy_id: includes strains and subspecies.',
      ),
    ignoredFields: IgnoredFieldsSchema,
    uniprotReleases: UniProtReleasesSchema,
  },
  enrichmentTrailer: {
    // Ignored names are field-shaped (return-fields FIELD_NAME), so they render without escaping.
    ignoredFields: { render: (names: string[]) => `**Ignored fields:** ${names.join(', ')}` },
    notice: { render: quoteNotice },
    uniprotReleases: { render: renderUniProtReleases },
  },
  errors: [
    {
      reason: 'missing_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Neither text_search nor query was provided.',
      recovery: 'Provide either text_search for plain language or query for Lucene field syntax.',
    },
    {
      reason: 'conflicting_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Both text_search and query were provided.',
      recovery: 'Provide only one of text_search or query, not both, then retry.',
    },
    {
      reason: 'invalid_query',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The query has unbalanced parentheses or text_search contains only wildcards and whitespace (rejected before any request), or UniProtKB rejected the query, text_search, fields, or facets value — the message names the rejected value.',
      recovery:
        'Fix the field name, facet, or syntax named in the message — balance parentheses and quotes, use UniProtKB query and return field names — then retry.',
    },
    {
      reason: 'invalid_cursor',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'The cursor is malformed, from an older version, belongs to another tool or effective query, or UniProt could not continue from it (HTTP 500).',
      recovery:
        'Re-call with the same query and filters but no cursor to restart from the first page.',
    },
  ],

  async handler(input, ctx) {
    const textSearch = input.text_search?.trim() ?? '';
    const luceneQuery = input.query?.trim() ?? '';
    if (!textSearch && !luceneQuery) {
      throw ctx.fail('missing_query');
    }
    if (textSearch && luceneQuery) {
      throw ctx.fail('conflicting_query');
    }

    if (textSearch && !/[^\s*?]/u.test(textSearch)) {
      throw ctx.fail('invalid_query', 'text_search contains only wildcards and whitespace.', {
        recovery: {
          hint: 'Include a search term in text_search or use query for wildcard syntax.',
        },
      });
    }
    const clause = luceneQuery || plainTextClause(textSearch);
    const unbalanced = luceneQuery && unbalancedParenthesis(luceneQuery);
    if (unbalanced) {
      throw ctx.fail('invalid_query', `Unbalanced parentheses in query: ${unbalanced}.`);
    }
    // reviewed: true restricts to Swiss-Prot; false adds no tier clause, so both tiers
    // return. A reviewed: clause in the structured query wins over either.
    const callerPinsTier = /\breviewed:/i.test(luceneQuery);
    const filters: string[] = [];
    if (input.organism_id) filters.push(`taxonomy_id:${input.organism_id}`);
    if (input.reviewed && !callerPinsTier) filters.push('reviewed:true');
    let effectiveQuery = clause;
    if (filters.length) {
      // UniProtKB binds AND tighter than OR, so the caller's clause is parenthesized before
      // any filter is ANDed on — unwrapped, a top-level OR takes the filters on its last
      // branch only. The balance check above keeps a stray ")" from closing this group early.
      // Escaped text always has paired backslashes; only raw Lucene needs the trailing-escape guard.
      const grouped = luceneQuery ? groupClause(clause) : `(${clause})`;
      const filter = filters.join(' AND ');
      // An inactive stub carries no tier and no organism, so either filter excludes it
      // upstream; OR-ing active:false beside the filters admits the stubs a clause naming an
      // accession matches. A clause naming none is sent as before, since a negation or a
      // match-all would admit every stub in UniProtKB. The branch spends two OR conditions,
      // so a clause already holding more than 98 goes without it.
      const admitsNamedStubs =
        ACCESSION_TOKEN_REGEX.test(clause) && orConditionCount(clause) + 2 <= MAX_OR_CONDITIONS;
      effectiveQuery = admitsNamedStubs
        ? `${grouped} AND ((${filter}) OR active:false)`
        : `${grouped} AND ${filter}`;
    }
    const cursor = queryCursor.decode(input.cursor, 'uniprot_search_proteins', effectiveQuery);
    // ctx.enrich.notice is last-wins, so every notice the call raises is collected here and sent once.
    const notices: string[] = [];
    const pageSize =
      input.size === undefined
        ? undefined
        : clampPageSize(input.size, 'uniprot_search_proteins', ctx);
    if (pageSize?.notice) notices.push(pageSize.notice);
    let page: SearchPage;
    try {
      page = await getUniProtService().search(
        effectiveQuery,
        {
          ...hitProjection(input.fields, ctx, notices),
          ...(input.facets ? { facets: input.facets } : {}),
          ...(pageSize ? { size: pageSize.applied } : {}),
          ...(cursor ? { cursor } : {}),
        },
        ctx,
      );
    } catch (err) {
      // The service types a cursor UniProt refused; any other InvalidParams is UniProt's
      // 400, relayed with UniProt's own message.
      if (isCursorRejection(err)) {
        throw ctx.fail('invalid_cursor', (err as Error).message, undefined, { cause: err });
      }
      if (err instanceof McpError && err.code === JsonRpcErrorCode.InvalidParams) {
        throw ctx.fail(
          'invalid_query',
          err.message,
          searchRecovery(err, ctx.recoveryFor('invalid_query').recovery.hint),
          { cause: err },
        );
      }
      throw err;
    }

    ctx.enrich.echo(effectiveQuery);
    ctx.enrich({ totalResults: page.totalResults });
    if (page.cursor)
      ctx.enrich({
        cursor: queryCursor.encode(page.cursor, 'uniprot_search_proteins', effectiveQuery),
      });
    const tier = callerPinsTier ? 'from query' : input.reviewed ? 'reviewed' : 'both';
    if (page.results.length === 0 && page.inactive.length === 0) {
      const guidance =
        tier === 'reviewed'
          ? 'Broaden the terms or set reviewed: false to search both Swiss-Prot and unreviewed TrEMBL.'
          : 'Broaden the terms.';
      let advice = `${guidance}${luceneQuery ? ' Check field syntax in query.' : ''}`;
      // Only an empty organism_id search pays for the taxon lookup: UniProtKB files no entry
      // under a merged, deleted, or unknown taxon, which no broadening fixes.
      const taxon = input.organism_id
        ? taxonStatusAdvice(
            await getUniProtService().taxonStatus(input.organism_id, ctx),
            'organism_id',
          )
        : undefined;
      if (taxon) advice = taxon.replacesAdvice ? taxon.sentence : `${advice} ${taxon.sentence}`;
      notices.push(
        `No proteins matched the ${luceneQuery ? 'query' : 'plain-text search'}. ${advice}`,
      );
      if (EXACT_NODE_CLAUSE.test(luceneQuery)) {
        notices.push(
          'organism_id: in query matches the exact taxon node only; taxonomy_id: includes strains and subspecies.',
        );
      }
    }
    if (notices.length) ctx.enrich.notice(notices.join(' '));

    ctx.log.info('UniProtKB search completed', {
      total: page.totalResults,
      shown: page.results.length,
      inactive: page.inactive.length,
      tier,
    });

    return {
      results: page.results,
      ...(page.inactive.length ? { inactive: page.inactive } : {}),
      ...(page.facets ? { facets: page.facets } : {}),
    };
  },

  // UniProt text is escaped per value, so content[] reads back as structuredContent does;
  // accessions, taxon IDs, and facet names are identifiers and stay as written.
  format: (result) => {
    const esc = escapeMarkdownInline;
    const lines: string[] = [];
    for (const hit of result.results) {
      lines.push(`## ${esc(hit.proteinName ?? hit.entryName)} (${hit.accession})`);
      lines.push(`**Entry:** ${esc(hit.entryName)}`);
      const meta = [
        hit.reviewed ? 'Reviewed (Swiss-Prot)' : 'Unreviewed (TrEMBL)',
        `Score ${hit.annotationScore}/5`,
        lengthLabel(hit.length, hit.sequenceFlags),
        esc(hit.proteinExistence),
      ].join(' · ');
      lines.push(meta);
      lines.push(
        `**Organism:** ${esc(hit.organism.scientificName)}${hit.organism.commonName ? ` (${esc(hit.organism.commonName)})` : ''} [taxon ${hit.organism.taxonId}]`,
      );
      if (hit.organism.lineage) lines.push(renderLineage(hit.organism.lineage));
      if (hit.geneNames.length) lines.push(`**Genes:** ${esc(hit.geneNames.join(', '))}`);
      // A molecule comes only with a snippet; it leads the text, as on uniprot_get_entry function rows.
      if (hit.functionSnippet)
        lines.push(
          `**Function:** ${moleculeLabel(hit.functionSnippetMolecule)}${esc(hit.functionSnippet)}`,
        );
      if (hit.goTerms?.length) lines.push(renderGo(hit.goTerms));
      if (hit.xrefs) lines.push(...renderXrefs(hit.xrefs));
      lines.push('');
    }
    if (result.inactive?.length) {
      lines.push('### Inactive accessions');
      for (const entry of result.inactive) {
        lines.push(`- **${entry.accession}** — ${inactiveDescription(entry)}`);
      }
      lines.push('');
    }
    if (result.facets?.length) {
      lines.push('### Facets');
      for (const facet of result.facets) {
        lines.push(`**${esc(facet.label)}** (${facet.name})`);
        for (const v of facet.values) lines.push(`- ${esc(v.label)} (${esc(v.value)}): ${v.count}`);
      }
    }
    return [{ type: 'text', text: lines.join('\n').trim() || 'No matching proteins.' }];
  },
});
