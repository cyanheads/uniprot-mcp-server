# Query syntax and taxonomic scope

Use `query` for field restrictions, Boolean logic and wildcards. In `text_search`, UniProt tokenizes `p53*` as text. Use `query: "p53*"` for prefix matching.

## Choose the biological search set

| UniProtKB expression | Meaning |
| --- | --- |
| `gene_exact:TP53 AND organism_id:9606 AND reviewed:true` | Exact gene-name search within the human node and reviewed entries. Inspect the returned identity before selecting a protein. |
| `(gene_exact:gyrA OR gene_exact:recA) AND taxonomy_id:562 AND reviewed:true` | Either gene in E. coli, including descendant strains and subspecies. |
| `(gene_exact:gyrA OR gene_exact:recA) AND organism_id:562 AND reviewed:true` | The same genes assigned to the exact E. coli node; excludes entries assigned only to descendant nodes. |

`organism_id` and `taxonomy_id` above are UniProtKB query field names. The search tool's `organism_id` input includes descendants; ID mapping's `tax_id` restricts submission to the exact node. For a strain-specific mapping, use that strain's taxon ID. Do not combine an exact-node query restriction with a descendant query when the intended scope is the whole species: the intersection excludes the strains again.

Parenthesize alternatives before adding constraints. `(gene_exact:gyrA OR gene_exact:recA) AND taxonomy_id:562` restricts both alternatives to E. coli. Preserve the same effective query while paging; changing the biological scope starts a new search.

## Choose the date you mean

Use `date_created:[2002-01-01 TO 2005-12-31]` for entries that first appeared in that interval. Substitute `date_modified` for the most recent entry update or `date_sequence_modified` for the most recent sequence change. A suggested field in `invalid_query` is a spelling or vocabulary match. Check its meaning before retrying.

## Keep query fields separate from returned fields

The query controls which records match. The return-field projection controls which data UniProt sends for those records. These vocabularies differ: the exact-gene query uses `gene_exact`, while a primary-gene return field is `gene_primary`. Choosing a small projection does not narrow the result set.

For all three tools below, select `gene_primary`, `gene_synonym`, `gene_oln` or `gene_orf` to restrict gene names. Leave out `gene_names` when narrowing because it requests all categories. Add `lineage` to group proteins by ancestor taxon ID without a lookup per organism. `organism.lineage` includes hidden nodes, so choose a rank by name instead of counting levels.

Each tool returns only the fields it can render, and says so when a request names others:

| Tool | `fields` | A name it cannot return |
| --- | --- | --- |
| `uniprot_search_proteins` and `uniprot_get_proteome` with `include_proteins` | Keep identity and provenance. Request `cc_function` for a snippet, `go` for GO terms and `xref_interpro` for InterPro IDs. | Listed in `ignoredFields`. Use entry for entry-only fields and check unsupported database names against UniProt. |
| `uniprot_get_entry` | Replaces the default record, which already carries features, comments, and cross-references for every entry section except `mutagenesis` (`ft_mutagen`) and `interactions` (`cc_interaction`). Any `xref_<database>` adds that database to `xrefs`. | Left out of the request and listed in `ignoredFields` (`sequence` belongs to `uniprot_get_sequence`). |

For GO counts across a result set, request `fields: "accession,go,xref_interpro"` once per page. Count `goTerms` by ID and `aspect` and read InterPro IDs from `xrefs`. UniProt can send all three aspects for any of `go_id`, `go_c`, `go_f` and `go_p`. Filter the returned rows before counting. Keep `unknown` aspects separate. Changing `fields` keeps a cursor valid but does not add the new columns to earlier pages.

Return-field names are case-insensitive. Text that is not a field name, or a malformed `xref_` name, is rejected with UniProt's message.

When a query is rejected, fix the field or syntax named in the error rather than moving the expression into the plain-text input. Consult the current [UniProt query-field reference](https://www.uniprot.org/help/query-fields) for fields beyond these examples.
