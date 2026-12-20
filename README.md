<div align="center">
  <h1>@cyanheads/uniprot-mcp-server</h1>
  <p><b>Search UniProtKB by protein function, fetch curated records, map IDs across databases, and pull reference proteomes, taxonomy, and sequences via MCP. STDIO or Streamable HTTP.</b>
  <div>6 Tools • 2 Data Resources • 1 Prompt • 1 Skill</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.5.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/uniprot-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/uniprot-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/uniprot-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.0.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/uniprot-mcp-server/releases/latest/download/uniprot-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22uniprot-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Funiprot-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://uniprot.caseyjhand.com/mcp](https://uniprot.caseyjhand.com/mcp)

</div>

---

## Overview

Protein research over UniProtKB. Search by function or gene, fetch curated records, map identifiers from Ensembl, ChEMBL, RefSeq, PDB, and more, and pull reference proteomes, taxonomy, and sequences.

### Tools

| Tool | Description |
|:---|:---|
| `uniprot_search_proteins` | Search UniProtKB by plain text or a Lucene field query, with the reviewed (Swiss-Prot) filter foregrounded and optional server-side facet counts. Cursor-paginated. The discovery entry point. |
| `uniprot_get_entry` | Fetch full curated entries by accession in one batch (up to 20 distinct per call, the rest deferred) — names, function, catalytic activity, biophysicochemical properties, sites, topology, disease, PTMs and processing, variants, isoforms, comments, GO terms, cross-references. Partial-success output; each record too large to inline is listed in `outlinedEntries` and returns a section outline when re-called alone, and a lone accession can be cut to the rows covering one `residue`. |
| `uniprot_map_ids` | Translate identifiers across every database UniProt's async ID-mapping service covers (93 sources, 94 targets) — gene names, model-organism IDs (MGI, FlyBase, HGNC), Ensembl, RefSeq, ChEMBL, PDB, GeneID, UniParc and UniRef ↔ UniProtKB accessions. Polls within a budget; running jobs return a ticket and completed pages (up to `size` mappings) return a continuation. |
| `uniprot_get_proteome` | Fetch a proteome by UPID, or an organism's reference proteome by NCBI taxon ID — type, protein, gene, reviewed, unreviewed, and isoform counts, CPD status, BUSCO completeness, genome assembly, and last-modified date inline, plus an opt-in page of the proteins (up to 500). |
| `uniprot_get_taxonomy` | Resolve a taxonomy record by NCBI taxon ID or organism name — exact name matching, rank, parent, full lineage, and optionally the immediate children, cursor-paginated. A merged taxon ID returns its successor with `mergedFrom`; a deleted one fails `not_found`. |
| `uniprot_get_sequence` | Fetch the canonical amino-acid sequence (FASTA) for an accession, with length and parsed header — and optionally the isoform sequences. The cheap sequence-only path. |

### Resources

| Resource | Description |
|:---|:---|
| `uniprot://entry/{accession}` | A curated UniProtKB entry by accession — the resource mirror of `uniprot_get_entry` for a single accession. |
| `uniprot://taxonomy/{taxonId}` | A taxonomy record by NCBI taxon ID — name, rank, parent, full lineage; a merged ID returns its successor with `mergedFrom`, a deleted one fails `not_found`. The mirror of `uniprot_get_taxonomy` by ID. |

All resource data is also reachable via tools — tool-only clients lose nothing. UniProtKB is far too large to enumerate, so there is no resource `list()`; discovery is `uniprot_search_proteins`'s job.

### Prompts

| Prompt | Description |
|:---|:---|
| `uniprot_protein_dossier` | Guided protein-research workflow — resolve an identifier, fetch the curated entry, pull disease and variants, and surface cross-references for structure, citations, and bioactivity. |

### Agent skill

The [UniProt guide](skills/uniprot-guide/SKILL.md) covers protein identity, species versus strain scope, mapping completeness, and evidence-backed interpretation. It ships with plugin, npm, MCPB, and Docker installations and is available over MCP at `skill://uniprot-guide/SKILL.md`.

## Capability reference

### `uniprot_search_proteins` <sub>tool</sub>

- `text_search` for plain language **or** `query` for Lucene field syntax (`gene`, `organism_id`, `taxonomy_id`, `keyword`, `go`, `reviewed`, `protein_name`, `family`, `length`, `existence`, `accession`) — exactly one. Plain text treats punctuation and uppercase Boolean words as text. UniProt tokenizes terms containing `*` or `?` without expanding wildcards. Wildcard-only text fails `invalid_query`. Use `query` for wildcard searches. Structured queries reject unbalanced parentheses. Optional `facets` return count breakdowns (e.g. `reviewed`, `model_organism`)
- Use `date_created:[2002-01-01 TO 2005-12-31]` in `query` for the date an entry first appeared in UniProtKB. `date_modified` tracks the last entry update and `date_sequence_modified` the last sequence change. When UniProt rejects a search field, `invalid_query` can suggest matching field names. The tool leaves your query unchanged.
- The `organism_id` input restricts the whole query to that taxon and its descendants, except that an inactive accession the query names still comes back in `inactive[]`. For exact-node scope, use `organism_id:<id>` inside `query` instead. An empty `organism_id` search says why when the taxon is the cause: UniProt taxonomy merged it (the notice names the `organism_id` to retry), deleted it, or has no record of it, or the status could not be checked (one best-effort taxonomy read, at most 2 seconds). An empty structured query with an `organism_id:` clause adds that `organism_id:` matches the exact node only while `taxonomy_id:` includes strains and subspecies
- `reviewed` defaults to `true` (Swiss-Prot only); `false` searches both tiers (put `reviewed:false` in `query` for TrEMBL only). Every hit carries `reviewed`, `annotationScore`, and `proteinExistence`
- `size` is served up to 500, UniProt's page maximum: a larger value returns 500 rows with a notice (`UNIPROT_CLAMP_LIMITS=false` rejects it at the schema instead)
- Each hit's `functionSnippet` is whole sentences within 250 characters (at least the first; one over 400 is cut at a word and ends with `…`), evidence tags stripped; the full annotation is `uniprot_get_entry` `function`. `functionSnippetMolecule` names the isoform, chain, or peptide the snippet is about when UniProt names one. `sequenceFlags` marks a `Fragment` or `Precursor` sequence, so `length` is not read as the whole protein.
- `fields` selects columns without dropping identity or provenance. Names are case-insensitive. Request `cc_function` for the snippet.
- On search hits, proteome protein rows and entries, `gene_names` (default) returns all names. Select one or more of `gene_primary`, `gene_synonym`, `gene_oln` (ordered locus) and `gene_orf` to narrow `geneNames` (`genes` on entries). Explicit `gene_names` includes all categories even alongside a narrower selector.
- Add `lineage` to `fields` for `organism.lineage` on the same three tools. Each ancestor includes its taxon ID and scientific name, plus common name and rank when available. The list includes hidden nodes and is omitted by default.
- For annotations on each hit, try `fields: "accession,go,xref_interpro"`. The GO fields (`go`, `go_id`, `go_c`, `go_p`, `go_f`) return all `goTerms` UniProt sends. Filter by `aspect` locally. Supported `xref_<database>` fields such as `xref_pdb` and `xref_mane-select` add IDs grouped by database under `xrefs`. Unsupported names such as `ec` and `xref_go` appear in `ignoredFields` and a notice. Malformed field text can fail `invalid_query`.
- Forward-only cursor pagination; returns `totalResults` and the effective query. Cursors bind to this tool and the exact assembled query, including organism/reviewed filters. Changing `size`, `fields`, or `facets` keeps continuation valid; a changed query, malformed token, or legacy raw cursor fails `invalid_cursor`: restart without it
- Inactive accessions (merged, demerged, or deleted) go in `inactive[]` with the reason and replacements, not in `results[]`. Under the `reviewed` or `organism_id` filter, `inactive[]` holds the accessions `query` or `text_search` names, unless the query already spends more than 98 of UniProt's 100 OR conditions; with `reviewed: false` and no `organism_id`, every inactive accession the query matches comes back. `totalResults` counts them, but they fall in no facet bucket, so facet counts can sum below it

---

### `uniprot_get_entry` <sub>tool</sub>

- Accepts up to 500 accessions per call, from `uniprot_search_proteins` or `uniprot_map_ids` (strip any `-N` isoform suffix); case and surrounding whitespace are ignored. Repeats collapse, the first 20 distinct are fetched, and the rest come back in `deferredAccessions` to pass as `accessions` on the next call (`UNIPROT_CLAMP_LIMITS=false` restores the strict 20-accession schema maximum)
- Sectioned record: names (`alternativeNames`, `ecNumbers`), function, catalytic activity, cofactors, `biophysicochemical` (enzyme kinetics, pH and temperature dependence, redox potential, absorption), `sites` (active, binding, and other sites, with ligand and ChEBI ids), subcellular location, `topology` (transmembrane, intramembrane, and topological domains), disease (with `note`), PTMs, `processing` (signal, transit, propeptide, chain, peptide, initiator Met), natural variants, isoforms, domains, `comments` (PTM, pathway, subunit, tissue specificity, the notes of subcellular location, cofactor, and alternative products comments, and any free-text comment type named in `fields`), GO terms (with `evidenceType`), keywords, cross-references, and `ensemblGenes`. `organism.mnemonic` is populated from the entry name (e.g. `HUMAN`)
- `entryAudit` follows `proteinExistence` with `entryVersion`, `sequenceVersion` (the sequence version `length` and every feature position refer to), `lastAnnotationUpdateDate`, `lastSequenceUpdateDate`, and `firstPublicDate`, each omitted when UniProt sends none; `content[]` renders it as the `**Version:** …` line after the genes
- A row of `function`, `catalyticActivity`, `cofactors`, `subcellularLocation`, `disease`, a feature section (`sites`, `topology`, `ptms`, `processing`, `variants`, `mutagenesis`, `domains`), or a `comments` note carries its own `evidence`: each string is `<evidenceCode>|<source>:<id>`, the bare code when UniProt names no source (`ECO:0000269|PubMed:11025664`, `ECO:0000250|UniProtKB:P05708`). In `content[]` the evidence closes the row, after a site's ligand and part and after a disease's note. A `function`, `catalyticActivity`, `cofactors`, `subcellularLocation`, or `comments` row UniProt scopes to an isoform, chain, or peptide also carries a `molecule` — a row with `molecule` is about that product, not the canonical protein. A `biophysicochemical` object carries its comment's `molecule` the same way. A `catalyticActivity` row carries `physiologicalDirections` (`direction`, directional `rheaId`, `evidence`) when UniProt records which way the reaction runs in the cell. A location row carries `topology` and `orientation`; an isoform row carries `synonyms`. `sequenceFlags` (`Fragment`, `Fragments`, `Precursor`) qualifies `length`
- A feature `location` (`sites`, `topology`, `ptms`, `processing`, `variants`, `mutagenesis`, `domains`) carries `startModifier` / `endModifier` when UniProt marks a bound `OUTSIDE`, `UNSURE`, or `UNKNOWN` (an `UNKNOWN` bound is omitted), and `isoform` when the positions are numbered on an isoform (`O00139-4`) instead of the canonical sequence. The text surface writes spans as `s..e`, `<n` / `>n` for `OUTSIDE`, `?n` for `UNSURE`, a bare `?` for `UNKNOWN`, and an isoform-numbered position as `O00139-4:556`
- In `variants` and `mutagenesis`, `deletion: true` and the text marker `Missing` identify a missing residue or span. An absent change annotation alone does not imply a deletion.
- `residue` (one accession, 1-based on the canonical sequence) cuts the seven position-bearing sections to the rows covering that residue before `section_limit` and the 24,000-byte check; a disulfide bond or cross-link covers only its two bonded residues. A section the cut empties is omitted. `residueCoverage` gives each section's `covered`, `excluded`, and `total` rows: an excluded row (numbered on an isoform, a non-bond row with an `UNKNOWN` bound, or a bond with no known partner) has no canonical position, so read it before concluding nothing is annotated at the residue. Keep `residue` on every re-call; a residue past the canonical length fails `residue_out_of_range`, and more than one accession fails `residue_single_accession`
- `mutagenesis` and `interactions` (IntAct partners, with `partnerChain` and `chain`) are left out of the default record because they run to hundreds of rows on well-studied proteins; they come back only when `sections` names them (or `fields` includes `ft_mutagen` / `cc_interaction`)
- `fields` replaces the default projection with UniProtKB return-field names (case-insensitive; `keywordid` is sent as `keyword`, `rhea` as `cc_catalytic_activity`; any `xref_<database>` fills `xrefs`; GO terms are `goTerms`, from `go`; `kinetics`, `ph_dependence`, `temp_dependence`, `redox_potential`, and `absorption` each return the whole `biophysicochemical` comment). Identity and provenance fields are always kept, and the five audit fields are always requested on an entry call (`version`, `sequence_version`, `date_modified`, `date_sequence_modified`, and `date_created` are accepted in `fields` and return the whole `entryAudit`). A field the tool cannot return (e.g. `sequence`, which is `uniprot_get_sequence`) is not requested, is listed in `ignoredFields`, and is named in a notice. A malformed `xref_` name or text that is not a field name fails `invalid_fields` with UniProt's message
- Select gene categories or request `lineage` as on search hits. For example, `fields: "accession,gene_primary,lineage"` returns primary gene names and available ancestry.
- Resolved entries come back in `succeeded[]`, unknown or inactive ones in `failed[]`, so one bad accession doesn't abort the batch. An inactive accession's error names the merge target, the demerge products, or the UniParc ID
- Each record is measured on its own, as a one-accession call would measure it: one within 24,000 UTF-8 bytes across `content[]` and `structuredContent` inlines in `succeeded[]`, and a larger one is listed in `outlinedEntries` (with its `bytes`) in request order. A batch returns `kind: "full"`; `kind: "outline"` is only the section outline of a single accession. Re-call each outlined accession alone, then use `sections: [...]` for the parts you need. Repeat the same `fields` on each call, including when paging, to keep the selected gene names, lineage and annotations. Explicit sections render every returned item, including all cross-reference IDs; every list section pages with `section_limit` and `section_offset` (`section_limit` has no maximum, `UNIPROT_CLAMP_LIMITS=false` caps it at 500), reporting `totalCount` and `nextOffset`

---

### `uniprot_map_ids` <sub>tool</sub>

- Supply at least one nonblank `ids` value to start a job. The tool trims each ID, skips blanks and reports their count on submission. An all-blank list fails `missing_inputs` before submission.
- `from_db` / `to_db` are validated enums covering every UniProt ID-mapping database (93 sources, 94 targets): `Gene_Name`, `Ensembl`, `RefSeq_Protein`, `ChEMBL`, `PDB`, `GeneID`, model-organism IDs such as `MGI`, `FlyBase`, and `HGNC`, UniParc and UniRef targets, and more. `UniProtKB_AC-ID` is a source only; `UniProtKB` and `UniProtKB-Swiss-Prot` are targets only. An unknown database fails before any request, and an empty string reads as omitted. MGI and HGNC IDs keep their prefix (`MGI:98834`, `HGNC:11998`)
- Every source maps to `UniProtKB-Swiss-Prot` (reviewed accessions only) or `UniProtKB` (includes TrEMBL). Any other target takes only UniProtKB accessions or entry names, except UniParc (also from `UniParc`, `EMBL-GenBank-DDBJ`, `GI_number`, `RefSeq_Protein`) and each UniRef level (also from its own cluster IDs); a pair UniProt rejects fails `unsupported_db_pair`. `tax_id` narrows any source and restricts submission to an exact node, excluding descendants; use the intended strain's taxon ID when needed
- Submits the job and polls within a time budget (`UNIPROT_ID_MAPPING_BUDGET_MS`, for a ticket call as well). A job still running returns `status: "running"` with a ticket; pass that ticket, without submission inputs, to poll it for another budget. A finished call returns `status: "finished"` with one page of up to `size` mappings (default 100; above 500, UniProt's page maximum, returns 500 with a notice, and `UNIPROT_CLAMP_LIMITS=false` rejects it at the schema), and `continuation` (pass it without submission inputs) fetches the next; no `continuation` means the last page. `size` may accompany a submission, a ticket, or a continuation. The whole call, results read included, ends within 50 seconds: a deadline while polling returns `running` with the ticket, and one during submission or the results read fails `Timeout`
- `mappedCount` counts the current page; `totalMappings` is UniProt's job-wide total when available. `unmappedIds` is UniProt's job-wide failed-ID metadata, repeated on completed pages rather than inferred from the displayed rows
- A finished page with no mappings names a `tax_id` that UniProt taxonomy merged (with the `tax_id` to retry), deleted, or has no record of, or says the status could not be checked: one best-effort taxonomy read (at most 2 seconds) on a submission, ticket, or continuation page, the taxon of a ticket or continuation read from the job details. With no `tax_id` the notice advises checking the ID namespace instead of the exact-node scope; a job taxon that cannot be read says so and gives both
- UniProtKB targets include available entry name, reviewed status, organism (taxon ID and scientific name), and primary gene, rendered as one `From | To | Entry | Reviewed | Organism | Gene` table. Inactive targets carry their reason and replacements. Metadata or enrichment outages fall back to generic identifier rows with a notice; jobs above UniProt's 100,000-mapping enrichment limit remain pageable
- Terminal job failures use `mapping_failed` with UniProt's safe error message (an HTML error body becomes a fixed message naming the job) and recovery guidance. UniProt may reuse a failed job for the same submission. Check the identifiers and databases, then split a batch or retry a single ID later. Run and status error bodies are read whole up to 64 KiB; a larger body is classified by its HTTP status. Only an explicitly unsupported database combination at submission uses `unsupported_db_pair`
- A rejected completed-page continuation (HTTP 400), unknown page, or expired job fails `invalid_continuation` with restart guidance. Upstream outages retain their upstream error classification

---

### `uniprot_get_proteome` <sub>tool</sub>

- Provide exactly one of `upid` (e.g. `UP000005640`; it can name a reference, non-reference, or excluded proteome) or `taxon_id` (the organism's reference proteome); both or neither fails validation. A UPID or taxon with no proteome fails `not_found`; for a taxon ID the message adds whether UniProt taxonomy merged it (the recovery then names the `taxon_id` to retry), deleted it, or has no record of it, or that the status could not be checked. Resolve an organism name to a taxon ID first with `uniprot_get_taxonomy`.
- A taxon must resolve to one reference proteome. The tool checks descendants only when there is no exact match. `ambiguous_proteome` lists up to 25 matches in the message and `error.data.candidates` (`upid`, `taxonId`, `scientificName`, plus `proteinCount`, `genomeAssembly` and `modified` when available), with `error.data.totalCandidates` when known. Retry with a specific `upid`. For descendant matches you can also narrow `taxon_id` using `uniprot_get_taxonomy` with `include_children`.
- Returns proteome type as UniProt words it (`Reference proteome`, `Non Reference proteome`, `Excluded`; `exclusionReasons` on an excluded one), total `proteinCount`, `cpdStatus` (Complete Proteome Detector), BUSCO completeness (score, complete/fragmented/missing counts, lineage dataset), genome assembly accession, and `modified` (the date UniProt last modified the proteome, `YYYY-MM-DD`). A reference proteome also carries `geneCount`, `reviewedProteinCount` and `unreviewedProteinCount` (which sum to `proteinCount`), and `isoformProteinCount` (counted outside `proteinCount`); UniProt reports a placeholder 0 for these on other proteomes, so they are omitted there rather than read as zero
- Proteins are opt-in via `include_proteins` and come back as a page with a forward cursor; `size` above 500, UniProt's page maximum, returns 500 with a notice (`UNIPROT_CLAMP_LIMITS=false` rejects it at the schema). Each row's `functionSnippet` is whole sentences within 250 characters, evidence tags stripped, with `functionSnippetMolecule` when the snippet is about an isoform, chain, or peptide, and `sequenceFlags` qualifying `length`. Narrow with `query` (UniProtKB Lucene syntax, including dates). Empty and whitespace-only filters are omitted. Keep nonblank filters exactly as sent, including padding, when paging. Select `fields` as in `uniprot_search_proteins`, including gene categories, lineage, GO and cross-references. Metadata-only calls ignore both parameters. Cursors bind to the resolved UPID, exact query, and tool; a taxon ID and UPID resolving to the same proteome may share a cursor, and `size` and `fields` may change. Changed membership or a legacy raw cursor fails `invalid_cursor`: restart without it

---

### `uniprot_get_taxonomy` <sub>tool</sub>

- Provide exactly one of `taxon_id` (NCBI numeric ID) or `name` (organism name); both or neither fails validation. Gives the taxon ID that `uniprot_search_proteins` (`organism_id`) and `uniprot_get_proteome` (`taxon_id`) expect
- Name matching prefers exact case-insensitive scientific names, then common names, mnemonics, and aliases. Quote/backslash-tolerant matching follows exact matching. Ties or partial matches return candidate taxon IDs instead of selecting the first hit; a candidate list is capped at 25 with the total stated and a narrowing hint when it is longer. Inactive taxa never become candidates
- Name resolution shares a 45-second budget across candidate pages and the selected record lookup. If candidate scanning cannot finish, `incomplete_candidates` gives partial suggestions from the last page read; use a listed taxon ID or narrow the name
- Returns scientific and common name, mnemonic, rank, parent, and the full lineage (root → near ancestor). A merged taxon ID returns the successor's record, with the requested ID in `taxon.mergedFrom` and a `**Merged from:**` line in `content[]`; a deleted ID fails `not_found` ("Taxon 3 was deleted from UniProt taxonomy.")
- `include_children` adds the immediate child taxa, 100 per page with the total count and a `cursor` for the next page. A cursor sent with a different taxon fails `invalid_cursor`; the cursor binds to the resolved (successor) taxon, so a merged ID's cursor is accepted when re-sent with that merged ID

---

### `uniprot_get_sequence` <sub>tool</sub>

- Returns the canonical sequence with its length and parsed FASTA header; `include_isoforms` adds the isoform sequences. Accessions come from `uniprot_search_proteins` or `uniprot_map_ids` (strip any `-N` isoform suffix); case and surrounding whitespace are ignored
- A merged accession returns its merge target's sequences, with the requested accession in `mergedFrom`; a demerged or deleted one fails `not_found` naming its replacements or UniParc ID

---

### `uniprot://entry/{accession}` <sub>resource</sub>

- Same record as `uniprot_get_entry` for a single accession, addressed by URI. An inactive accession (merged, demerged, or deleted) fails `not_found`
- The default record (including `biophysicochemical`), without the on-request `mutagenesis` and `interactions` sections. A very large entry (P04637 is about 451 KB across both output surfaces) returns an identity summary (accession, entry name, protein name, genes, organism, length, sequence flags, reviewed status, annotation score, protein existence, entry audit) plus a section outline; fetch specific sections with `uniprot_get_entry` (`sections: [...]`), since the URI takes no sections parameter
- The JSON carries `uniprotReleases`, the UniProt release(s) the read came from

---

### `uniprot://taxonomy/{taxonId}` <sub>resource</sub>

- Addressed by NCBI taxon ID, e.g. `uniprot://taxonomy/9606` for human
- Returns scientific and common name, mnemonic, rank, parent, and full lineage — same shape as `uniprot_get_taxonomy` without `include_children`. A merged ID returns the successor's record with `mergedFrom`; a deleted ID fails `not_found`
- The JSON carries `uniprotReleases`, as on the entry resource
- Tool-only clients reach the same data via `uniprot_get_taxonomy`

---

### `uniprot_protein_dossier` <sub>prompt</sub>

- Arguments: `identifier` required (gene name, accession, or protein name); `organism` optional to disambiguate
- Five-step workflow embedded in the generated message: resolve identifier → fetch entry → summarize function/localization/provenance → pull disease & variants → surface cross-references for structure (PDB), bioactivity (ChEMBL), and citations (PubMed)
- Returns a single user-role message carrying the full instructions — no separate assistant framing message

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

UniProt-specific:

- Keyless — UniProt REST requires no API key; works against any `rest.uniprot.org`-compatible base (override `UNIPROT_BASE_URL` for a private mirror)
- Batch entry fetch — up to 20 distinct accessions per round trip, any beyond that handed back to pass on the next call, and any missing ones flagged
- Async ID mapping with a bounded poll, a resumable ticket for running jobs, and paginated results

Agent-friendly output:

- Provenance is data, not decoration — `reviewed`, `annotationScore`, `proteinExistence`, and per-field evidence (each ECO code with its source, e.g. `ECO:0000269|PubMed:…`) ship on every record so the agent can weigh manual vs. predicted annotation
- Release provenance — every tool result and both resources name the UniProt release(s) their responses came from in `uniprotReleases` (`[{ release, date }]`), rendered as the trailer `**UniProt release:** 2026_04 (2026-11-04)`; two entries mean a cached response came from the older release
- Graceful partial failure — `uniprot_get_entry` returns per-accession `succeeded[]` / `failed[]` rows instead of aborting the batch
- Explicit output shapes — `uniprot_get_entry` returns `kind: "full" | "outline"` (an outline only for one oversized accession; oversized batch members land in `outlinedEntries`), and `uniprot_map_ids` returns either a `ticket` or a `continuation`
- Sparsity preserved — absent upstream fields stay absent, never fabricated (most curated sections are legitimately missing on TrEMBL entries)

## Getting started

### Public Hosted Instance

A public instance is available at `https://uniprot.caseyjhand.com/mcp` — no installation required. Point any MCP client at it via Streamable HTTP:

```json
{
  "mcpServers": {
    "uniprot-mcp-server": {
      "type": "streamable-http",
      "url": "https://uniprot.caseyjhand.com/mcp"
    }
  }
}
```

### Self-Hosted / Local

Add the following to your MCP client configuration file. UniProt REST is keyless — no API key required.

```json
{
  "mcpServers": {
    "uniprot-mcp-server": {
      "type": "stdio",
      "command": "bunx",
      "args": ["@cyanheads/uniprot-mcp-server@latest"],
      "env": {
        "MCP_TRANSPORT_TYPE": "stdio",
        "MCP_LOG_LEVEL": "info"
      }
    }
  }
}
```

Or with npx (no Bun required):

```json
{
  "mcpServers": {
    "uniprot-mcp-server": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@cyanheads/uniprot-mcp-server@latest"],
      "env": {
        "MCP_TRANSPORT_TYPE": "stdio",
        "MCP_LOG_LEVEL": "info"
      }
    }
  }
}
```

Or with Docker:

```json
{
  "mcpServers": {
    "uniprot-mcp-server": {
      "type": "stdio",
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/uniprot-mcp-server:latest"]
    }
  }
}
```

For Streamable HTTP, set the transport and start the server:

```sh
MCP_TRANSPORT_TYPE=http MCP_HTTP_PORT=3010 bun run start:http
# Server listens at http://localhost:3010/mcp
```

### Prerequisites

- [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).
- No API key — UniProt REST is keyless and open. Data is [UniProt](https://www.uniprot.org), CC BY 4.0.

### Installation

1. **Clone the repository:**

```sh
git clone https://github.com/cyanheads/uniprot-mcp-server.git
```

2. **Navigate into the directory:**

```sh
cd uniprot-mcp-server
```

3. **Install dependencies:**

```sh
bun install
```

## Configuration

All configuration is validated at startup via Zod schemas in `src/config/server-config.ts`. UniProt REST is keyless, so every server-specific variable below is an optional override.

| Variable | Description | Default |
|:---|:---|:---|
| `UNIPROT_BASE_URL` | UniProt REST base URL. Override for a private mirror or testing. | `https://rest.uniprot.org` |
| `UNIPROT_TIMEOUT_MS` | Per-request HTTP timeout in ms. | `30000` |
| `UNIPROT_ID_MAPPING_BUDGET_MS` | Milliseconds `uniprot_map_ids` polls a mapping job — a fresh submission and a ticket call alike — before returning a resumable ticket. Keep it below `UNIPROT_TIMEOUT_MS`. The whole call, results read included, ends within 50 seconds. | `8000` |
| `UNIPROT_DEFAULT_PAGE_SIZE` | Default page size for search and proteome protein listing when the caller leaves it unset. | `25` |
| `UNIPROT_CLAMP_LIMITS` | Serve an over-the-cap `size` (search, proteome, ID mapping) at 500 with a notice, accept any `section_limit`, and accept up to 500 `accessions` on `uniprot_get_entry` (first 20 distinct fetched, the rest deferred). `false` restores the strict schema maximums (500, 500, 20) and rejects anything above them. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | Port for HTTP server. | `3010` |
| `MCP_AUTH_MODE` | Auth mode: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_SESSION_MODE` | HTTP session mode: `auto`, `stateful`, or `stateless`. The server is stateless by default. | `stateless` |
| `MCP_LOG_LEVEL` | Log level (RFC 5424). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log each failed tool call's arguments and result, redacted by key name and capped at `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` (default `16384`). A secret inside a free-form value is not redacted. | `false` |
| `STORAGE_PROVIDER_TYPE` | Storage backend. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry) (spans, metrics, completion logs). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

- **Build and run:**

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:stdio
  # or
  bun run start:http
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck        # Lint, format, typecheck, security
  bun run test            # Vitest test suite
  bun run test:coverage   # Test suite with coverage, enforcing the framework thresholds
  bun run lint:mcp        # Validate MCP definitions against spec
  ```

### Docker

```sh
docker build -t uniprot-mcp-server .
docker run --rm -e MCP_TRANSPORT_TYPE=stdio ghcr.io/cyanheads/uniprot-mcp-server:latest
```

The Dockerfile defaults to HTTP transport, stateless session mode, and logs to `/var/log/uniprot-mcp-server`. OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point — registers tools/resources/prompts and inits the UniProt service. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`). Six tools over UniProtKB, ID mapping, proteomes, taxonomy, and sequences. |
| `src/mcp-server/resources` | Resource definitions (`*.resource.ts`). Entry and taxonomy by-ID mirrors. |
| `src/mcp-server/prompts` | Prompt definitions (`*.prompt.ts`). The protein-dossier workflow prompt. |
| `src/services/uniprot` | The `rest.uniprot.org` REST client — search, batch entries, ID mapping, proteomes, taxonomy, FASTA — plus normalized domain types. |
| `skills/` | Published UniProt guide and query reference for agents calling the tools. |
| `tests/` | Unit and integration tests mirroring `src/`. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) (and the byte-identical [`AGENTS.md`](./AGENTS.md)) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for request-scoped logging, `ctx.state` for tenant-scoped storage
- Register new tools and resources in the `createApp()` arrays
- Wrap the UniProt API: validate raw → normalize to domain type → return the output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

Apache-2.0 — see [LICENSE](LICENSE) for details.
