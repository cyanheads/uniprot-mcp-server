# uniprot-mcp-server — Design

The protein-as-primary-entity research workflow over [UniProt](https://rest.uniprot.org) — search UniProtKB by what proteins *do* (function, keyword, GO term, gene, organism, family), retrieve full curated (Swiss-Prot) records, map identifiers across supported databases, and pull reference proteomes, taxonomy, and sequences. Keyless, CC BY 4.0.

The surface is **6 tools, 2 data resources, 1 prompt, and 1 published skill** (see [Design Decisions](#design-decisions) #5 for why a local SQL/DataCanvas layer was cut). The UniProt guide is also served as an MCP skill resource.

---

## MCP Surface

### Tools

| Tool | Summary | readOnlyHint | openWorldHint | Key inputs | Output shape |
|---|---|---|---|---|---|
| `uniprot_search_proteins` | Search UniProtKB by free text (`text_search`) or structured Lucene `query`; optional upstream facet counts for breakdowns. Cursor-paginated. The discovery entry point. | `true` | `true` | `text_search` \| `query`, `reviewed`, `organism_id?`, `fields`, `facets`, `size`, `cursor` | `{ results[], inactive?[], totalResults, facets?, cursor?, ignoredFields? }` |
| `uniprot_get_entry` | Curated entries by accession (≤ 500 accepted, first 20 distinct fetched, the rest deferred), with partial success and per-record outline handling. | `true` | `true` | `accessions[]`, `fields`, `sections`, `section_limit?`, `section_offset?`, `residue?` | `{ kind: 'full', succeeded[], failed[], outlinedEntries?[{ accession, bytes }], deferredAccessions?, window?, residue?, ignoredFields?, residueCoverage? } \| { kind: 'outline', sections[{ name, bytes }], notice }` |
| `uniprot_map_ids` | Translate IDs across databases via the async ID-mapping service (run → poll within a bounded budget; one completed page of up to `size` mappings per call, the whole call ending within 50 seconds). `from_db`/`to_db` values from the enum list in the Workflow Analysis section. | `true` | `true` | `from_db`, `to_db`, `ids[]`, `tax_id?` \| `ticket` \| `continuation`, `size?` | `{ status: 'finished', results[{ from, to, entryName?, reviewed?, organism?, gene?, inactive? }], continuation? } \| { status: 'running', ticket }` |
| `uniprot_get_proteome` | A proteome by UPID (`UP000005640`; a reference, non-reference, or excluded proteome) or an organism's reference proteome by taxon ID (`9606`) — exactly one required. Metadata (type, protein, gene, reviewed, unreviewed, and isoform counts, CPD status, BUSCO completeness, genome assembly, last-modified date) plus an optional cursor-paginated protein list (page of up to 500). | `true` | `true` | `upid` \| `taxon_id`, `include_proteins?`, `query?`, `size?`, `cursor?` | `{ proteome, proteins?, cursor? }` |
| `uniprot_get_taxonomy` | Taxonomy record by NCBI taxon ID (integer, e.g. `9606`) or scientific name (e.g. `"Homo sapiens"`): scientific/common name, rank, full lineage, and an optional cursor-paginated page of immediate children (100 per page) with the total. A merged taxon ID returns its successor's record with `taxon.mergedFrom`; a deleted one fails `not_found`. | `true` | `true` | `taxon_id` \| `name`, `include_children?`, `cursor?` | `{ taxon, lineage[], children?, totalChildren?, cursor? }` |
| `uniprot_get_sequence` | Canonical + isoform sequences (FASTA) for an accession, each with its FASTA header and length. A merged accession returns its target's sequences. | `true` | `true` | `accession`, `include_isoforms?` | `{ accession, mergedFrom?, canonical, isoforms?[] }` |

### Resources

| URI Template | Returns | Notes |
|---|---|---|
| `uniprot://entry/{accession}` | Curated UniProtKB entry, default `fields` set (same projection as `uniprot_get_entry` single-accession path, so without `mutagenesis` and `interactions`) | Convenience mirror; tool path is authoritative for tool-only clients |
| `uniprot://taxonomy/{taxonId}` | Taxonomy record (name, rank, lineage); a merged ID returns the successor's record with `mergedFrom`, a deleted one fails `not_found` | Mirrors `uniprot_get_taxonomy` by-ID |

Both are read-only by-ID lookups — the kind that earns a resource (stable URI, injectable context). No `list()`: UniProtKB is far too large to enumerate, and discovery is the search tool's job. Every datum here is reachable via tools, so tool-only clients lose nothing. Both resources' JSON carries `uniprotReleases`, the UniProt release(s) the read came from.

### Prompts

| Name | Description | Args |
|---|---|---|
| `uniprot_protein_dossier` | Guided protein-research workflow: resolve identifier → fetch curated entry → pull disease/variants → surface cross-references for structure (`protein`), citations (`pubmed`), and bioactivity (`chembl`). | `identifier` (gene name, accession, or protein name), `organism?` |

One prompt, mirroring the `ensembl_gene_dossier` pattern in the sibling `ensembl-mcp-server`. It structures the most common multi-tool journey (function → protein → optional cross-server hops) without the agent rediscovering the chain. Skip-able for clients that don't surface prompts; the tools stand alone.

---

## Overview

UniProt is the canonical hub for protein function, sequence, and annotation. `uniprot-mcp-server` exposes its REST collections (`rest.uniprot.org`) as a **protein-first** research surface: the entry point is a function/keyword/organism query across all of UniProtKB, and the unit of work is the curated knowledge record — not a coordinate file. An agent asks "find all reviewed human kinases involved in apoptosis," gets accessions, and pulls full curated records (function, catalytic activity, subcellular location, disease involvement, PTMs, isoforms, GO/keyword annotations, cross-references) for the hits.

The core value is twofold. First, **curation-aware discovery**: UniProtKB splits into reviewed Swiss-Prot (manually curated) and unreviewed TrEMBL (computationally predicted, ~30× larger). An agent drowning in TrEMBL predictions is the common failure mode, so the surface foregrounds the `reviewed` filter and every record carries its annotation score and protein-existence evidence level. Second, **the identifier bridge**: `uniprot_map_ids` wraps UniProt's async ID-mapping service, the single most-reused tool in the fleet — every sibling server's identifier (a gene from `ensembl`, a target from `chembl`, a structure from `protein`) enters UniProt through it.

Upstream is one provider, several REST collections: UniProtKB (search + entry), ID Mapping (async job), Proteomes, Taxonomy. Entries are keyed by **accession** (e.g. `P04637` for p53); proteomes by **UPID** (`UP000005640`); taxa by **NCBI taxon ID** (`9606`). Full entries are large and section-heavy, so the surface leans on `fields` selection, FASTA/JSON `format` switching, cursor pagination for long result sets, and outline-on-overflow for fat single records.

Primary agent workflows: (1) function/keyword search → curated record; (2) arrive from a sibling server's ID → map to UniProt accession → record; (3) "give me the human reference proteome"; (4) trace a protein's disease associations and natural variants. The server composes with `protein` (accession → 3D structure), `ensembl` (gene ↔ protein), `chembl` (target → bioactivity), `pubmed` (citations behind annotations), and `pubchem` (cofactors/ligands).

---

## Requirements

**Functional**

- Search UniProtKB by free text or structured Lucene query (`gene`, `organism_id`, `keyword`, `go`, `reviewed`, `protein_name`, `family`, `length`, `existence`, `accession`), with optional upstream facet counts (`reviewed`, `proteins_with`, `model_organism`, etc.) for breakdowns, cursor-paginated.
- Fetch full curated entries by accession in batch, with `fields` projection and per-record section-outline overflow.
- Map identifiers across databases via the async ID-mapping service (run → poll → results), bounded by a time budget with a resumable ticket on overflow.
- Retrieve a proteome by UPID, or an organism's reference proteome by taxon ID (type, protein and gene counts, CPD status, BUSCO completeness, genome assembly, last-modified date), with an optional cursor-paginated, capped protein list.
- Resolve taxonomy records (lineage + immediate children) by taxon ID or name.
- Resolve canonical + isoform sequences as FASTA, each with its header and length.

**Non-functional / constraints**

- **No auth.** UniProt REST is keyless. No API key config, no JWT/OAuth, no auth scopes (read-only public data over stdio/HTTP).
- **Licensing:** UniProt data is CC BY 4.0 — attribution surfaced in server `instructions` and the README. No PII concerns (public scientific reference data).
- **Rate / fair use:** no published hard quota, but the service expects polite use. Service layer retries transient 5xx/429 with backoff; ID-mapping polling is bounded (see Workflow Analysis).
- **Payload size:** full entries run from a few KB to hundreds of KB (P04637 serializes to 451,018 bytes across both surfaces; the p53 record's FUNCTION comment alone carries 18 PubMed evidence refs); large proteomes are 100K+ proteins. Overflow handling is mandatory, not optional.
- **Freshness:** UniProt releases ~every 8 weeks; the server reads live, so freshness tracks upstream with no local lag. UniProt names the release of every response in `X-UniProt-Release` and `X-UniProt-Release-Date`, and every tool result reports the release(s) its responses came from in `uniprotReleases` (`[{ release, date }]`, `date` as `YYYY-MM-DD`, first-seen order, duplicates collapsed), so a caller can date a finding and tell whether two reads came from one release. Two entries mean a cached response (UniProt serves them for up to 12 hours, `Cache-Control: max-age=43200`) came from the older release. Both resources carry the same key in their JSON. A non-2xx response counts too (a refused identity read, a 303 status check, a retried 503), and no request is added to read the headers. Absent when no response named a release.

**Out of scope (v1)** — UniRef sequence-identity clusters (idea.md lists the collection but no tool); UniParc; proteomics/Peptide-level data; any write/submission path (UniProt is read-only upstream); BLAST/alignment (that's `protein`'s Foldseek territory and a different service).

---

## Data Model

Entities as surfaced by the tools. Field names follow the live UniProt JSON (verified against `rest.uniprot.org`), normalized into flatter agent-facing shapes where the raw nesting adds no signal.

### Identifiers — how an agent obtains each

| Identifier | Format | Pattern | How obtained |
|---|---|---|---|
| **Accession** | UniProtKB primary accession | `[OPQ][0-9][A-Z0-9]{3}[0-9]` or `[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2}`, matched after trimming and uppercasing the input | `uniprot_search_proteins` results; `uniprot_map_ids` `to` field; cross-server (sibling `protein`/`ensembl`/`chembl` xrefs) |
| **UPID** | Proteome identifier | `UP[0-9]{9}` | `uniprot_get_proteome` (by taxon ID resolves the UPID); proteome search |
| **Taxon ID** | NCBI taxonomy integer | `[0-9]+` | `uniprot_get_taxonomy`; `organism.taxonId` on any entry; well-known (9606 = human) |
| **Entry name** | UniProtKB ID (mnemonic) | `[A-Z0-9]+_[A-Z0-9]+` (e.g. `P53_HUMAN`) | entry/search output; **not** an input key — accession is |

> Every accession input parses through `AccessionSchema` (`src/services/uniprot/types.ts`): it trims and uppercases, then enforces the regex as a Zod `.regex()` (→ JSON-Schema `pattern`, which stays uppercase-only), not prose. A lowercase or padded accession is accepted and the handler sees the canonical form; UniProt answers a lowercase one under its uppercase twin, which a by-accession lookup would miss, and a padded one with HTTP 400. A malformed accession is a client-input error caught before the upstream call. Isoform-suffixed accessions (`P04637-2`) may appear in cross-references — strip the `-N` suffix before passing to `uniprot_get_entry` or `uniprot_get_sequence`; the canonical accession (`P04637`) is the lookup key.

### Protein (search and proteome hits)

Both tools project annotations in the UniProtKB page request. A caller grouping hits by GO term or database ID can use `fields: "accession,go,xref_interpro"` without fetching each entry. GO and database IDs are opt-in because a single hit can carry hundreds of them. `go`, `go_id`, `go_c`, `go_p` and `go_f` preserve every returned GO row. Use `aspect` to select a subset. A GO row keeps its ID even when the label or aspect is missing. Each missing value reads `unknown`. Hit projections accept only `xref_` names verified on search. UniProt advertises `xref_pcddb` but rejects it on this endpoint, so it stays in `ignoredFields`. Entry requests still pass cross-reference names through.

```ts
type ProteinHit = {
  accession: string;           // primaryAccession, e.g. "P04637"
  entryName: string;           // uniProtkbId, e.g. "P53_HUMAN"
  proteinName?: string;        // proteinDescription.recommendedName.fullName.value; omitted when the entry has none
  geneNames: string[];         // all categories by default, or the selected categories
  organism: { scientificName: string; commonName?: string; taxonId: number; lineage?: { taxonId: number; scientificName: string; commonName?: string; rank?: string }[] };
  length: number;              // sequence.length
  sequenceFlags?: string[];    // "Fragment" | "Fragments" | "Precursor" — qualifies length; omitted when UniProt flags none
  reviewed: boolean;           // entryType === "UniProtKB reviewed (Swiss-Prot)"
  annotationScore: number;     // 1–5; manual-curation confidence — surfaced for provenance
  proteinExistence: string;    // "1: Evidence at protein level" … "5: Uncertain"
  functionSnippet?: string;    // opening of the first FUNCTION comment: whole sentences within 250 chars (at least the first; one over 400 cut at a word, ends "…"), evidence stripped
  functionSnippetMolecule?: string; // the isoform, chain, or peptide that FUNCTION comment is about ("Glucagon"); omitted when UniProt names none
  goTerms?: GoTerm[];          // GO rows with aspect and any evidence UniProt sends
  xrefs?: Record<string, string[]>; // requested cross-reference IDs grouped by database
};
```

### Entry (full curated record — `uniprot_get_entry`)

Batch call: up to 500 accessions accepted, repeats collapsed, the first 20 distinct fetched and the rest returned in `deferredAccessions` for the next call. Results return `succeeded[]` and `failed[]` in request order. An inactive accession (merged, demerged, deleted) is a `failed[]` row whose `error` names where to go instead. Each resolved record is measured on its own, as a one-accession call would measure it: the UTF-8 bytes of its complete serialized `{structuredContent, content}` envelope. One within 24,000 bytes inlines in `succeeded[]`; a larger one is listed in `outlinedEntries:[{accession,bytes}]` and left out of `succeeded[]`, and the batch still returns `kind: 'full'` with every failure. `kind: 'outline'` is only the lone-accession result: one resolved record over the budget returns `sections:[{name,bytes}]`. Re-call an outlined accession alone to get that outline. Entry and section sizes count UTF-8 serialized bytes; they are navigation hints, while the inline decision includes response structure and complete rendering on both surfaces. Explicit section re-calls bypass overflow and return the selected values in full.

The default record covers every kind of annotation the schema below describes except two on-request sections, `mutagenesis` (`ft_mutagen`) and `interactions` (`cc_interaction`), whose lists run to hundreds of rows on well-studied proteins; a `sections` call naming one fetches it, and with `fields` the caller names the field itself. P04637 serializes to 451,018 bytes across both surfaces, and mid-size records such as P29972 (28,496 bytes) outline where they inlined before the richer default.

**`fields` vs `sections`** — two orthogonal projection parameters:
- `fields` is the upstream UniProt REST `fields` param (e.g. `accession,gene_names,cc_function,ft_variant`) — controls what raw data is fetched from the API. `src/services/uniprot/return-fields.ts` owns the vocabulary: names are case-insensitive, `keywordid` is sent as `keyword`, `rhea` as `cc_catalytic_activity`, and any `xref_<database>` passes through (GO is `goTerms`, never `xrefs`). A name the tool cannot return (`sequence`, `ft_helix`) is not requested, is listed in the `ignoredFields` output, and is named in one notice (`sequence` → `uniprot_get_sequence`; on search, entry-only fields → `uniprot_get_entry`). A malformed `xref_` name or text that is not a field name goes upstream and fails `invalid_fields` with UniProt's message. The five biophysicochemical names (`kinetics`, `ph_dependence`, `temp_dependence`, `redox_potential`, `absorption`) each return the whole BIOPHYSICOCHEMICAL PROPERTIES comment. The identity columns — including `protein_name`, which carries `sequenceFlags` — are always requested, on search and entry alike. Entry requests also always carry the five audit fields (`version`, `sequence_version`, `date_modified`, `date_sequence_modified`, `date_created`), which are accepted in `fields` and return the whole `entryAudit`; search never requests them.
- `gene_names` would override narrower gene selectors upstream. Omit the implicit field when any gene category is selected, retaining it if explicitly requested. For `fields` containing `lineage`, use top-level `lineages` in upstream order. The nested list of names omits hidden ancestors and has no IDs.
- `sections` selects server-side section keys (e.g. `["disease","variants"]`) from one re-fetched entry. Each follow-up call must repeat the original `fields` to preserve that projection. Otherwise UniProt returns the default fields, which can widen the gene list and omit lineage. It requires one accession; multiple accessions fail `sections_single_accession` before requests, and batches can be trimmed with `fields`. Keys resolve case-insensitively (`Function` → `function`); `absentSections` and `window.section` use canonical spelling. Unknown keys fail `unknown_section` with valid keys listed. A known section absent from the record or excluded by `fields` is listed in `absentSections`; other requested sections still return.
- `residue` (an integer ≥ 1, canonical numbering, one accession) cuts the seven position-bearing sections (`sites`, `topology`, `ptms`, `processing`, `variants`, `mutagenesis`, `domains`) to the rows covering that residue, before `section_limit`/`section_offset` and the 24,000-byte check; other sections return as they would otherwise, and a section the cut empties is omitted (it is not in `absentSections`). The rule lives in `src/services/uniprot/residue-coverage.ts`: a disulfide bond or cross-link covers only its two bonded residues (one with an UNKNOWN partner is placed by its known residue, one with no known partner is excluded); any other row covers `start ≤ N ≤ end`, an OUTSIDE or UNSURE bound counting at its value; an isoform-numbered row, or a non-bond row with an UNKNOWN bound, is excluded and counted. The `residueCoverage` enrichment (`{ residue, sections: [{ section, covered, excluded, total }] }`, trailer `**Residue N coverage:** …`) reports the counts, so `excluded` is read before concluding nothing is annotated at the residue. Headings qualify (`7 natural variant(s) covering residue 175`), and every re-call keeps `residue`.

Sectioned. Raw upstream returns `comments[]` discriminated by `commentType` (`FUNCTION`, `CATALYTIC_ACTIVITY`, `COFACTOR`, `SUBCELLULAR_LOCATION`, `DISEASE`, `PTM`, `ALTERNATIVE_PRODUCTS`, …) and `features[]` by feature `type` (`Modified residue`, `Natural variant`, `Domain`, …). Normalized into named sections so `fields` selection and outline-on-overflow operate on stable keys:

```ts
type Entry = {
  accession: string; entryName: string; proteinName?: string;  // proteinName omitted when the entry has none
  genes: string[]; organism: Organism; length: number;  // organism.mnemonic from the entry name (HUMAN)
  sequenceFlags?: string[];            // "Fragment" | "Fragments" | "Precursor" — qualifies length
  reviewed: boolean; annotationScore: number; proteinExistence: string;
  entryAudit?: {                       // the five audit fields; each key omitted when UniProt sends none, dates YYYY-MM-DD
    entryVersion?: number; sequenceVersion?: number;  // sequenceVersion: the version `length` and every feature position refer to
    lastAnnotationUpdateDate?: string; lastSequenceUpdateDate?: string; firstPublicDate?: string;
  };
  alternativeNames?: string[];         // protein_name (alternative full names)
  ecNumbers?: string[];                // protein_name or ec (the recommended name's EC numbers)
  function?: EvidencedText[];          // cc_function — each row carries optional molecule
  catalyticActivity?: Reaction[];      // cc_catalytic_activity (Rhea xrefs) — rows carry evidence, optional molecule, and optional physiologicalDirections: { direction, rheaId?, evidence? }[] in UniProt's order, omitted when none
  cofactors?: Cofactor[];              // cc_cofactor (ChEBI) — rows carry evidence, optional molecule
  biophysicochemical?: Biophysicochemical[]; // kinetics, ph_dependence, temp_dependence, redox_potential, absorption (each returns the whole comment); one object per molecule: molecule?, michaelisConstants?[], maximumVelocities?[], kineticsNote?, phDependence?, temperatureDependence?, redoxPotential?, absorption?, absorptionNote?
  // Every feature-built section below (sites … domains) and disease rows carry evidence?: string[]
  sites?: Site[];                      // ft_act_site, ft_binding, ft_site (ligand + ChEBI)
  subcellularLocation?: Location[];    // cc_subcellular_location — rows: location, topology?, orientation?, evidence?, molecule?
  topology?: Feature[];                // ft_transmem, ft_intramem, ft_topo_dom
  disease?: Disease[];                 // cc_disease (OMIM xref, diseaseAccession DI-xxxxx, note)
  ptms?: Feature[];                    // ft_mod_res, ft_carbohyd, ft_lipid, ft_crosslnk, ft_disulfid
  processing?: Feature[];              // ft_signal, ft_transit, ft_propep, ft_chain, ft_peptide, ft_init_met
  // UniProt marks missing residues with an empty alternativeSequence object. Only these rows carry deletion: true.
  variants?: Variant[];                // ft_variant (dbSNP, ClinVar)
  mutagenesis?: Variant[];             // ft_mutagen (residue change + observed effect) — on request only
  isoforms?: Isoform[];                // cc_alternative_products (isoformId, name?, synonyms?, sequenceStatus?)
  domains?: Feature[];                 // ft_domain, ft_region, ft_repeat, ft_motif, ft_zn_fing, ft_dna_bind, ft_coiled
  comments?: Comment[];                // cc_ptm, cc_pathway, cc_subunit, cc_tissue_specificity, any free-text comment type named in fields, and the notes of SUBCELLULAR LOCATION, COFACTOR, and ALTERNATIVE PRODUCTS comments (type = that comment type); rows carry evidence and optional molecule
  interactions?: Interaction[];        // cc_interaction (IntAct partners, partnerChain/chain) — on request only
  goTerms?: GoTerm[];                  // go (ID, term, aspect and optional evidenceType)
  keywords?: Keyword[];                // keyword (KW-xxxx)
  xrefs?: Record<string, string[]>;    // grouped by database: PDB, Ensembl, RefSeq, ChEMBL, AlphaFoldDB, InterPro, Pfam, HGNC, MIM, GeneID, STRING, ...
  ensemblGenes?: string[];             // distinct gene IDs behind the Ensembl transcript xrefs
};
```

Every feature-built section (`sites`, `topology`, `ptms`, `processing`, `variants`, `mutagenesis`, `domains`) carries a `location` in this shape:

```ts
type FeatureLocation = {
  start?: number;                      // 1-based on the canonical sequence, or on `isoform` when set; omitted only when startModifier is "UNKNOWN"
  end?: number;                        // numbered as start is; omitted only when endModifier is "UNKNOWN"
  startModifier?: string;              // UniProt's qualifier when the start is not exact: "OUTSIDE" | "UNSURE" | "UNKNOWN"
  endModifier?: string;                // likewise for the end
  isoform?: string;                    // isoform accession the positions are numbered on, e.g. "O00139-4"; omitted for the canonical sequence
};
```

The text surface writes a span as `s..e` (`Motif 144` when both bounds match), `OUTSIDE` as `<n` / `>n`, `UNSURE` as `?n`, `UNKNOWN` as a bare `?`, and an isoform-numbered position as `O00139-4:556`.

Each evidenced row — function, catalytic activity, cofactor, subcellular location, comment notes, every feature-built section, and disease — carries `evidence` in UniProt's flat-file form `<evidenceCode>|<source>:<id>` (`ECO:0000269|PubMed:11025664`): the bare code when UniProt names no source, `source:id` when it names no code, and an evidence with neither is dropped. `content[]` closes the row with its evidence, after a site's ligand and part and after a disease's note. `format()` and normalization **must not** fabricate facts from missing upstream data (sparse-payload rule). A required-vs-optional split errs toward optional: most sections are absent on TrEMBL entries. A row's `molecule` is UniProt's qualifier naming the isoform, chain, or peptide the annotation is about; absent, the row is about the protein the entry describes.

### Proteome

```ts
type Proteome = {
  upid: string;                        // id, e.g. "UP000005640"
  proteomeType: string;                // as UniProt words it: "Reference proteome" | "Non Reference proteome" | "Excluded"
  exclusionReasons?: string[];         // excluded proteomes only, e.g. ["genome length too small"]
  organism: { scientificName: string; commonName?: string; taxonId: number; mnemonic?: string };
  proteinCount: number;                // total proteins in the proteome
  geneCount?: number;                  // ≤ proteinCount; omitted where UniProt reports its placeholder 0 (non-reference and excluded proteomes)
  reviewedProteinCount?: number;       // with unreviewedProteinCount sums to proteinCount; the three counts are omitted together when reviewed and unreviewed are both 0
  unreviewedProteinCount?: number;
  isoformProteinCount?: number;        // additional isoform sequences, counted outside proteinCount
  cpdStatus?: string;                  // Complete Proteome Detector: "Standard" | "Close to standard (high value)" | "Close to standard (low value)" | "Outlier (high value)" | "Outlier (low value)" | "Unknown"
  busco?: {                            // proteomeCompletenessReport.buscoReport
    complete: number; completeSingle: number; completeDuplicated: number;
    fragmented: number; missing: number; total: number;
    lineageDb?: string;                // e.g. "primates_odb10"
    score?: number;                    // 0–100 completeness %
  };
  genomeAssembly?: string;             // genomeAssembly.assemblyId, e.g. "GCA_000001405.29"
  modified?: string;                   // when UniProt last modified the proteome, YYYY-MM-DD, e.g. "2026-07-07"; omitted when UniProt sends none
};
```

### Taxon

```ts
type Taxon = {
  taxonId: number; scientificName: string; commonName?: string;  // taxonId names the taxon the record describes: the successor of a merged ID
  mnemonic?: string;                   // "HUMAN"
  rank: string;                        // "species", "genus", ...
  parent?: { taxonId: number; scientificName: string };
  lineage: { taxonId: number; scientificName: string; commonName?: string; rank: string }[];
  children?: { taxonId: number; scientificName: string; rank: string }[]; // one page of 100, via search, not inline
  otherNames?: string[];
  mergedFrom?: number;                 // the requested taxon ID, present only when UniProt merged it into taxonId
};
```

### Sequence (FASTA)

```ts
type SequenceResult = {
  accession: string;
  canonical: { header: string; sequence: string; length: number };  // sp|P04637|P53_HUMAN ... PE=1 SV=4
  isoforms?: { isoformId: string; header: string; sequence: string; length: number }[]; // includeIsoform=true
};
```

---

## Services

One upstream provider → one service.

| Service | Responsibility | Key methods |
|---|---|---|
| `UniProtService` (`src/services/uniprot/uniprot-service.ts`) | The `rest.uniprot.org` REST client. Wraps all four collections; owns base-URL config, retry/backoff, `fields`/`format` handling, cursor pagination (parse `Link: rel="next"` + `x-total-results`), and the async ID-mapping run→poll→results loop. | `search(query, opts, ctx)`, `getEntries(accessions, fields, ctx)`, `mapIds(from, to, ids, taxId, size, ctx)`, `resumeMapping(ticket, size, ctx)`, `resumeMappingPage(continuation, size, ctx)`, `getProteome(idOrTaxon, ctx)`, `getProteomeProteins(upid, opts, ctx)`, `getTaxonById(taxonId, ctx)`, `getTaxonByName(name, ctx)`, `getChildren(taxonId, opts, ctx)`, `getFasta(accession, includeIsoforms, ctx)` |

**Resilience** (`UniProtService`): retry boundary wraps the full fetch+parse pipeline via `withRetry` from `/utils`; backoff 1–2s base (the service is occasionally rate-limited under load); `fetchWithTimeout` classifies non-OK → `ServiceUnavailable`; the response handler detects UniProt's HTML error/maintenance pages and throws transient (not `SerializationError`). No SDK exists for UniProt REST — a thin `fetch` client is the right call (no wrapper earns its keep beyond this service).

**API efficiency**: `getEntries` uses UniProtKB's batch search (`query=accession:(P04637 OR P38398 OR …)`) so N accessions are one round trip, cross-referenced against the requested set to flag any missing; every method passes `fields` to trim payloads (a full record runs from a few KB to hundreds of KB; a 5-field projection is a fraction).

---

## Config

`src/config/server-config.ts` — lazy `parseEnvConfig`, separate from framework config. No secrets (keyless API).

| Env Var | Required | Default | Purpose |
|---|---|---|---|
| `UNIPROT_BASE_URL` | optional | `https://rest.uniprot.org` | Override the REST base (private mirror / testing). |
| `UNIPROT_TIMEOUT_MS` | optional | `30000` | Per-request HTTP timeout in ms, including each ID-mapping status check, the job-details read, and the identity-enriched results read. The ID-mapping inactive-target re-read and the taxon-status read behind an empty taxon-filtered result keep a fixed 2 seconds. |
| `UNIPROT_ID_MAPPING_BUDGET_MS` | optional | `8000` | Milliseconds `uniprot_map_ids` polls a mapping job — a fresh submission and a ticket call alike — before returning a resumable ticket. Keep it below `UNIPROT_TIMEOUT_MS`. The whole call, results read included, ends within a fixed 50 seconds (not configurable). |
| `UNIPROT_DEFAULT_PAGE_SIZE` | optional | `25` | Default `size` for search / proteome protein listing when unset by the caller. |
| `UNIPROT_CLAMP_LIMITS` | optional | `true` | Serve an over-the-cap `size` (search, proteome, ID mapping) at 500 with a notice, accept any `section_limit`, and accept up to 500 `accessions` on `uniprot_get_entry` (first 20 distinct fetched, the rest in `deferredAccessions`). `false` advertises and enforces the strict caps (500, 500, 20) at the schema. Parsed with `z.stringbool()`. |

No API key row: UniProt requires none, and adding a fake one would mislead. (Contrast: sibling servers like `smithsonian`/`census` need keys; this one genuinely does not.)

---

## Implementation Order

Each step independently buildable + testable.

1. **Config + service skeleton** — `server-config.ts` (Zod schema above), `UniProtService` with `search` + `getEntries` + the `fetchWithTimeout`/`withRetry` resilience layer. Delete the echo definitions; wire an empty `createApp()`.
2. **`uniprot_search_proteins`** — the discovery entry point. `text_search`/`query` shortcut split, `reviewed` filter, `fields` projection, cursor pagination, upstream facet pass-through.
3. **`uniprot_get_entry`** — batch fetch, section normalization, per-record inline-byte measurement, singleton section outlines or batch `outlinedEntries`, and explicit section re-calls/windows.
4. **`uniprot_map_ids`** — async run→poll→results bounded by `UNIPROT_ID_MAPPING_BUDGET_MS`; `from_db`/`to_db` enums; resumable ticket on overflow.
5. **`uniprot_get_proteome`** — by UPID or taxon ID; BUSCO/assembly/last-modified metadata inline; optional cursor-paginated, capped protein list.
6. **`uniprot_get_taxonomy`** — by taxon ID or name; lineage inline; children via follow-up search, cursor-paginated.
7. **`uniprot_get_sequence`** — FASTA canonical + isoforms (`includeIsoform=true`); parse headers into `length` + metadata.
8. **Resources** — `uniprot://entry/{accession}`, `uniprot://taxonomy/{taxonId}` (thin wrappers over the service methods built above).
9. **Prompt** — `uniprot_protein_dossier`.
10. **Polish** — `instructions` (attribution, reviewed-first hint, the map_ids cross-server note), README, `server.json` env vars, tests, `devcheck`, `security-pass`.

---

## Workflow Analysis

### 1. Function-first discovery → curated record (the spine)

| # | Tool | Why | Hop |
|---|---|---|---|
| 1 | `uniprot_search_proteins` | `text_search: "kinase apoptosis"` + `reviewed: true` + `organism_id:9606` → ranked accessions | — |
| 2 | `uniprot_get_entry` | batch the top accessions from step 1's `results[].accession` | **input = step 1 output** |
| 3 | `uniprot_get_sequence` *(opt)* | FASTA for a hit if the agent needs sequence | accession from step 1/2 |

The cross-tool hop: `get_entry.accessions[]` comes **only** from `search_proteins.results[].accession` (or a sibling server's xref). The entry tool does not search — its description says so and points to the search tool.

### 2. Arrive from a sibling server's identifier (the bridge — most-reused path)

| # | Tool | Why | Hop |
|---|---|---|---|
| 1 | `uniprot_map_ids` | `from_db: "Gene_Name"` / `"Ensembl"` / `"ChEMBL"`, `to_db: "UniProtKB"`, `ids: ["TP53"]`, `tax_id: 9606` | enters from any sibling ID |
| 2 | `uniprot_get_entry` | the `results[].to` accessions from step 1 | **input = step 1 output** |

Live-verified gotcha that drives the design: `Gene_Name → UniProtKB` for `TP53`+human returns **one canonical Swiss-Prot accession plus dozens of TrEMBL isoform accessions** (`P04637, A0A087WT22, …`). So `to_db` exposes both `UniProtKB-Swiss-Prot` (reviewed accessions only — the usual intent) and `UniProtKB` (which includes TrEMBL), and the description steers agents to the reviewed target unless they want TrEMBL.

**`from_db`/`to_db` enum values** — every database the live `/configure/idmapping/fields` endpoint lists (93 sources, 94 targets; [UniProt ID mapping docs](https://www.uniprot.org/help/id_mapping)), the strings verbatim in `ID_MAPPING_FROM_DBS` / `ID_MAPPING_TO_DBS` in `src/services/uniprot/types.ts` and pinned by `tests/fixtures/idmapping-fields.json`. The table shows a subset:

| Value | Direction | Notes |
|---|---|---|
| `UniProtKB_AC-ID` | from only | Accession or entry name (Swiss-Prot + TrEMBL); UniProt rejects it as a target for every source |
| `UniProtKB` | to only | Swiss-Prot + TrEMBL accessions |
| `UniProtKB-Swiss-Prot` | to only | Reviewed (Swiss-Prot) accessions only — use this to filter to curated entries |
| `Gene_Name` | from/to | Gene symbol (e.g. `TP53`); pair with `tax_id` for an exact organism node, including the intended strain where applicable |
| `GeneID` | from/to | NCBI Gene ID (integer) |
| `Ensembl` | from/to | Ensembl gene stable ID (`ENSG…`) |
| `Ensembl_Protein` | from/to | Ensembl protein stable ID (`ENSP…`) |
| `PDB` | from/to | PDB structure ID (4-char, e.g. `2OCJ`) |
| `RefSeq_Nucleotide` | from/to | RefSeq mRNA accession (`NM_…`) |
| `RefSeq_Protein` | from/to | RefSeq protein accession (`NP_…`) |
| `ChEMBL` | from/to | ChEMBL target ID (`CHEMBL…`) |
| `PomBase` | from/to | PomBase gene systematic ID |
| `WormBase_Protein` | from/to | WormBase protein ID |
| `MGI` | from/to | Mouse Genome Informatics ID, prefix kept (`MGI:98834`) |
| `HGNC` | from/to | HGNC ID, prefix kept (`HGNC:11998`) |
| `FlyBase` | from/to | FlyBase gene ID (`FBgn…`) |
| `Araport` | from/to | Arabidopsis AGI locus (`AT1G01010`) |

The Zod schema exposes each as a union of `z.enum([...])` and `z.literal('')`: an invalid `from_db`/`to_db` value is caught at the edge before the upstream call, and a blank one (a form client's unset field) reads as omitted. The async loop:

| Sub-step | Call | Bound |
|---|---|---|
| a | `POST /idmapping/run` (form: `from`, `to`, `ids`, optional `taxId`) → `{ jobId }` | always |
| b | `GET /idmapping/status/{jobId}` → `{ jobStatus }` or `303`; poll until `FINISHED` without following the finished redirect | until `UNIPROT_ID_MAPPING_BUDGET_MS` |
| c | UniProtKB targets use `GET /idmapping/uniprotkb/results/{jobId}` with identity fields (accession, entry name, reviewed, organism ID and name, primary gene), the requested `size` (default 100, at most 500), and no query filter; other targets use `/idmapping/results/{jobId}`. Return one page, available `x-total-results`, job-wide failed IDs, and a continuation for `rel="next"`. The identity-enriched read is bounded by `UNIPROT_TIMEOUT_MS`; an unavailable one falls back to generic rows with a notice | on `FINISHED` |
| c′ | A ticket or continuation, which carries no target database, reads it from `/idmapping/details/{jobId}`. That read decides which results read runs, so it is bounded by `UNIPROT_TIMEOUT_MS` like the results read; an unavailable one leaves generic rows with a notice naming why (no target named, timed out, failed upstream, or refused). The inactive-target stub lookup that generic pages reporting inactive targets get is best-effort under its own 2-second deadline, and an unavailable one leaves the rows unmarked with a notice. The job-details read also supplies the job's `taxId` (a string, absent when the job has none; only a canonical positive integer counts as a taxon). A finished page with no mappings whose job has a taxon reads that taxon's status once, best-effort under the 2-second deadline and inside the 50-second call budget: a merged taxon names its successor and the `tax_id` to retry, a deleted or unknown one is named, and an unreadable status says so. A budget that runs out during that read ends the call as the held-job `Timeout`; caller cancellation propagates. A job with no taxon gets ID-namespace advice instead of the exact-node advice, and an unreadable job taxon gets both | on resume or generic fallback |
| — | budget exceeded → return `{ status: 'running', ticket: jobId }` so the agent re-calls with the ticket (a ticket call polls for the same budget) to fetch without re-submitting. Once the job is known to exist (this call submitted it, or a check returned a status), a status check failing upstream after its retries (unavailable, rate-limited, timed out, an HTML page) also ends the poll with the ticket and a notice that the check failed; the first check of a caller's ticket, an unknown job, a job `ERROR`, and caller cancellation propagate | on overflow |
| — | every request, retry, and pause of one call shares a fixed 50-second deadline (10 s under the 60 s default of MCP SDK clients): during polling it returns `running` with the ticket; during submission it throws `Timeout` (retry the call); during the results read it throws `Timeout` naming the job, with the `ticket` (or, on a continuation call, the same `continuation`) to re-call with in `data` and the recovery hint; caller cancellation propagates | whole call |

(Mirrors `protein`'s Foldseek poll-within-budget pattern; the `ticket` is the bare `jobId`, resumable because UniProt holds the job server-side.)

### 3. Organism reference proteome

| # | Tool | Why | Hop |
|---|---|---|---|
| 1 | `uniprot_get_taxonomy` *(opt)* | resolve "human" → taxon ID 9606 if the agent has a name, not an ID | name → taxonId |
| 2 | `uniprot_get_proteome` | `taxon_id: 9606` → UPID `UP000005640`, BUSCO 99/`primates_odb10`, `proteinCount` and the reviewed/unreviewed/isoform counts; metadata inline, protein list opt-in | taxonId from step 1 |
| 3 | `uniprot_get_proteome` *(opt)* | `include_proteins: true` + walk `cursor` for the protein set (capped page; narrow upstream with the `query` filter for a subset) | `cursor` from step 2 |

### 4. Disease + variant trace

| # | Tool | Why | Hop |
|---|---|---|---|
| 1 | `uniprot_get_entry` | `accessions: ["P04637"]`, `fields/sections: ["disease","variants"]` → typed `DISEASE` comments (OMIM, `DI-01537`) + `ft_variant` (dbSNP/ClinVar) | accession from search/map |
| 2 | cross-server | OMIM/dbSNP xrefs chain out; PubMed evidence IDs (the id after `PubMed:` in `ECO:…|PubMed:<id>`) → `pubmed`; PDB xref → `protein` | xref IDs from step 1 |

---

## Design Decisions

1. **6 tools, names verbatim from idea.md.** `uniprot_get_sequence` is kept as its own tool (idea.md flags it "optional — fold into get_entry"): sequence-only calls stay cheap (FASTA, not the full JSON record), and FASTA is a different `format`/parser path than the entry JSON. Folding it in would force every sequence fetch through the heavy entry shape.
2. **Plain-text search and structured queries have separate semantics.** `text_search` quotes terms containing `*` or `?` because UniProt expands even backslash-escaped wildcards. Other terms escape Lucene punctuation and quote standalone uppercase Boolean words. UniProt handles tokenization. Only `query` accepts field syntax and operators. The convenience `organism_id` input applies `taxonomy_id` to include descendants; callers select exact-node scope with an explicit `organism_id:` query clause. ID mapping's `tax_id` remains exact-node because filtering mapping results can discard source associations.
3. **`reviewed` is a first-class, prominent param, defaulting to favor Swiss-Prot.** The dominant failure mode is an agent drowning in TrEMBL predictions (live-confirmed: a single gene maps to dozens of TrEMBL accessions). Surfacing `reviewed` + `annotationScore` + `proteinExistence` on every row lets the agent weigh manual vs. predicted annotation (the provenance requirement). `reviewed: false` appends no tier clause, so both tiers come back (a `reviewed:false` clause in UniProtKB means TrEMBL only, which would drop the curated entry); a caller wanting TrEMBL only pins it in `query`. Whenever `organism_id` or `reviewed:true` is appended, the caller's clause is parenthesized first: UniProtKB binds `AND` tighter than `OR`, so an unwrapped top-level `OR` took the filters on its last branch only. Wrapping is unconditional rather than detecting a top-level `OR`, because detection would need a query parser. It is neutral on every measured form but one: a backslash-escaped parenthesis in a text field (`protein_name:p53\)` returns 163 reviewed entries unwrapped and 0 wrapped). The wrapper makes parenthesis balance the tool's concern: a stray `)` in the clause closes it early and UniProt accepts the result (a 200 with the filter on one branch), so an unbalanced clause is rejected as `invalid_query` before the request, its position counted in code points. The check counts parentheses outside quoted phrases and escapes only; quote balance stays with UniProt, whose 400 on an unclosed quote still arrives through the wrapper. A clause ending in an unescaped `\` would escape the wrapper's `)` (`(gene:TP53\) AND reviewed:true` is a 400), so `groupClause` sets a space before the `)`: the backslash then escapes that space, which UniProt reads as nothing, and `(gene:TP53\ ) AND reviewed:true` returns the same 34 entries the unwrapped form did. The proteome `query` filter is grouped the same way. An inactive stub carries no tier and no organism, so either filter would drop it upstream: a clause containing an accession-shaped token is sent as `(<clause>) AND ((<filters>) OR active:false)`, and the `active:false` branch admits the stubs the clause names. A clause naming no accession is sent without it, since a negation or match-all there would admit every stub in UniProtKB; so is one already spending more than 98 of UniProt's 100 OR conditions, counted as UniProt's validator counts them (each OR operand, `||`, and space-separated term, not each `OR` operator).
4. **`get_entry` measures each record on its own before outlining.** The measure is the record's one-accession result across both complete surfaces in UTF-8, so a record outlines in a batch exactly when it would outline called alone. An aggregate cap withheld records that fit alone (a batch of five 12–17 KB records returned none), so N records cost N more calls; outlining one oversized record keeps a heavy document readable, while an aggregate cap only withholds data. The caller sizes a batch with its accession count and `fields`. A record within the budget inlines in `succeeded[]`; one over it is listed in `outlinedEntries` with its `bytes` and re-called alone for its section outline, and the batch stays `kind: 'full'` with every failure. Only a lone accession returns `kind: 'outline'`. Explicit section selection remains caller-controlled, with offset windows for one list section. Search and proteome result sets use upstream cursor pagination.
5. **No DataCanvas / local SQL layer — search + proteome overflow stays cursor-paginated, entries outline.** UniProt's Lucene queries, server-side facets, field projection, and cursor pagination cover discovery and protein-list retrieval without local SQL. Search and proteome calls return upstream pages; `get_entry` handles overflow with `outlinedEntries` for batches and section outlines for singletons. A local SQL layer would require an analytical workflow that UniProt's upstream query API cannot serve.
6. **`map_ids` separates running-job and completed-page resumption.** Polling stays within a budget and returns a `ticket` while the job is running; a ticket call polls for the same budget a submission gets, so a slow job is walked forward by re-calling with the ticket. Once finished, each call retrieves one upstream results page of up to `size` mappings (default 100, about 24 KB with identity and organism names; at most 500) and returns a distinct `continuation` when another page exists, resuming at the next mapping whatever size the previous page had; the service preserves UniProt's `failedIds` instead of inferring failures from normalized result rows. `from_db`/`to_db` are Zod enums (not free strings) so invalid database values fail at validation before any async job is submitted. Each also accepts `''` and reads it as omitted, because a form client sends an unset optional field as an empty string and the enum alone would reject it on a ticket or continuation call. Only submissions trim identifiers and disclose skipped blanks. A list with no usable ID would otherwise start an empty job.
7. **No auth, no API key, no scopes.** UniProt REST is keyless public data; adding auth config would be ceremony for an impossible requirement. Read-only over stdio/HTTP.
8. **Two by-ID resources + one dossier prompt.** Resources mirror the cheapest by-ID lookups (entry, taxon) for injectable-context clients; the prompt structures the function→protein→cross-server journey (the `ensembl_gene_dossier` precedent). All optional — the tool surface is self-sufficient for tool-only clients.
9. **Display identity is `uniprot-mcp-server` everywhere** — `createApp()` `name`/`title`, manifest, docs headers. Never a Title-Cased "UniProt MCP Server".
10. **Inactive accessions are reported, never normalized into records.** UniProt's inactive stubs carry no organism, sequence, or annotation. `parseInactive` and `describeInactive` preserve their reason and replacement pointers. `get_entry` keeps the requested accession in `failed[]`; `get_sequence` follows a single merge target and labels it with `mergedFrom`, while an empty FASTA response gets a best-effort stub lookup. `search_proteins` returns matched stubs in `inactive[]`; the `reviewed` and `organism_id` filters would exclude them upstream, so a clause naming an accession is sent with an `active:false` branch (decision 3), and `totalResults` counts the stubs while facet counts do not. `map_ids` retains each source-to-target row and reads inactive markers directly from enriched UniProtKB results. A generic fallback reporting `obsoleteCount` gets a bounded stub lookup matched by both source and target; failed or mismatched lookups produce an unchecked-target notice. Caller cancellation always propagates. Taxa follow the same rule. UniProt answers a merged taxon ID with a redirect to its successor, so the merge is read off the served record's `taxonId` (the requested ID goes in `mergedFrom`), not off the redirect. A deleted taxon is a service `notFound` with `data.inactiveReason: 'DELETED'`, which tells it from an unknown ID for the status read behind an empty taxon-filtered result; the tool and resource errors carry the deletion message. A stub (a by-ID body carrying `inactiveReason`, or a projected search row that is a `taxonId` alone) never becomes a record or a name candidate, because it names no taxon to match or suggest.
11. **Names resolve only after candidate completeness is established.** Scientific names take priority over common names, mnemonics, and aliases; exact case-insensitive comparisons precede quote/backslash-tolerant comparisons. Candidate pages and record hydration share a 45-second budget. An incomplete scan returns disclosed suggestions from the last page read, with no continuation URL (no tool accepts one; the recovery is a listed taxon ID or a narrower name), instead of treating a provisional match as unique. Candidates exclude stubs (decision 10), and a candidate list is capped at 25 with the total stated and a narrowing hint, so one broad name cannot flood the message. A taxon can have several exact reference proteomes. Choosing the first would let upstream order decide the assembly. Read one page of 25 exact matches and check descendants only on an exact miss. For either set, `x-total-results` establishes the count. Without a numeric total, a complete page establishes it and a next link gives only a lower bound.
12. **Read caps serve up to the cap and disclose the rest, instead of rejecting.** A caller one item over a limit lost the whole call and paid a round trip to learn a limit the server could have served under. `size` on `uniprot_search_proteins`, `uniprot_get_proteome`, and `uniprot_map_ids` above 500, UniProt's page maximum, is sent as 500 with a notice naming both sizes; `section_limit` has no maximum, since omitting it already returns the whole section; `accessions` accepts up to 500 (the largest page the search, proteome, and mapping tools return), collapses repeats, fetches the first 20 distinct, and returns the rest in `deferredAccessions` for the next call, so each distinct accession lands in exactly one of `succeeded[]`, `outlinedEntries`, `failed[]`, or `deferredAccessions`. When none of the fetched 20 resolves but accessions are deferred, the call returns `failed[]` and `deferredAccessions` rather than `all_not_found`, which would drop the re-call the caller still needs. `UNIPROT_CLAMP_LIMITS=false` restores the strict schema maximums (500, 500, 20) and rejection. Each clamp or deferral logs once and increments `uniprot.input.limited`. The switch is read when an input schema validates or is emitted (`activeServerConfig()`, which never parses the environment at import), and the shared helpers live in `src/mcp-server/tools/input-limits.ts`. `uniprot_map_ids` `ids` keeps its 100,000 maximum (UniProt's per-job limit), and the 20-accession fetch cap and 500-row page maximum are unchanged.
13. **`fields` never fetches what the tool cannot render.** Fetched-and-dropped fields cost payload and hid the drop from the caller. `src/services/uniprot/return-fields.ts` holds the one vocabulary: the default projections, the one mandatory set search and entry share (it includes `protein_name`, which carries `sequenceFlags`, so a search with a custom `fields` still returns `proteinName` and the flags), the entry-only audit set the entry request adds to it (`version`, `sequence_version`, `date_modified`, `date_sequence_modified`, `date_created`: `entryAudit` dates a record and names the sequence version its positions refer to, and costs five short values, which search rows scanned in bulk would not earn), the names each tool renders, and the aliases. A requested name outside it is left out of the upstream request, listed in `ignoredFields`, and named in one notice with the supported fields and where to get each (`sequence` → `uniprot_get_sequence`; on search, entry fields → `uniprot_get_entry`). The default entry projection requests every type the output schema describes, except opt-in `lineage`, `mutagenesis` and `interactions`. Text that is not a field name still goes upstream and fails with UniProt's message, so UniProt stays the judge of what it accepts.

---

## Error Contract

Per-tool typed contracts (`errors: [{ reason, code, when, recovery }]`) for the domain failures an agent should plan around. Baseline codes (`ServiceUnavailable`, `Timeout`, `InternalError`) bubble freely and aren't declared.

| Tool | reason | code | when |
|---|---|---|---|
| `uniprot_search_proteins` | `missing_query` | `ValidationError` | Neither `text_search` nor `query` provided. Recovery: provide one. |
| `uniprot_search_proteins` | `conflicting_query` | `ValidationError` | Both `text_search` and `query` provided. Recovery: pass only one. |
| `uniprot_search_proteins` | `invalid_query` | `InvalidParams` | The structured `query` has unbalanced parentheses, `text_search` consists only of wildcards and whitespace, or UniProtKB rejected `query`, `text_search`, `fields`, or `facets`. Use `query` for wildcard searches. Otherwise fix the field name, facet, or syntax named in the message. |
| `uniprot_search_proteins` | `invalid_cursor` | `InvalidParams` | Malformed, legacy, cross-tool, or cross-query tokens fail before requests. An upstream cursor rejection (HTTP 500) retains its existing classification; 502/503/429 and timeouts remain upstream errors. Recovery: re-call with the same query and filters but no cursor. |
| `uniprot_get_entry` | `all_not_found` | `NotFound` | No fetched accession resolved to an active entry — each was unknown or inactive (total failure) and none was deferred; the message carries each inactive accession's reason and pointer. With `deferredAccessions` non-empty the call returns `failed[]` and the deferral instead. Partial failures (some found, some not) surface in `failed[]` in the success result, not as an error. Recovery: retry with a replacement the message names, or verify via `uniprot_search_proteins` or `uniprot_map_ids`. |
| `uniprot_get_entry` | `invalid_fields` | `InvalidParams` | UniProtKB answered 400 to the `fields` value (a malformed `xref_` name, or text that is not a field name); the message relays UniProt's text naming the rejected field. A field name the tool cannot return is not an error: it comes back in `ignoredFields`. Recovery: correct or remove it, or omit `fields`. |
| `uniprot_get_entry` | `sections_single_accession` | `ValidationError` | `sections` was passed with more than one accession; rejected before any upstream request. Recovery: trim a batch with `fields`, or re-call one accession at a time with `sections`. |
| `uniprot_get_entry` | `unknown_section` | `InvalidParams` | `sections` named a key the tool never emits; rejected before any upstream request, the message listing every valid key (`data.unmatched`, `data.available`). A valid key the record lacks is not this error — it lands in `absentSections`. Recovery: pass keys from the outline response or the listed valid keys. |
| `uniprot_get_entry` | `invalid_section_window` | `ValidationError` | `section_limit` or `section_offset` was set without `sections` naming exactly one list section — none, several, or a non-list section (`organism`, `xrefs`, a scalar identity key); rejected before any upstream request, the message listing the list sections. Recovery: re-call with one list section (e.g. `["variants"]`), or drop the window inputs. |
| `uniprot_get_entry` | `residue_single_accession` | `ValidationError` | `residue` was passed with more than one submitted accession (a repeat counts); rejected before any upstream request. When `sections` is also passed with several accessions, `sections_single_accession` is raised first. Recovery: re-call one accession at a time with `residue`, or drop it for the batch. |
| `uniprot_get_entry` | `residue_out_of_range` | `ValidationError` | `residue` is past the end of the canonical sequence; raised once the accession resolves (an unknown or inactive one still fails `all_not_found`), the message naming the length and the valid range. Recovery: pass a residue from 1 to that length. |
| `uniprot_map_ids` | `missing_inputs` | `ValidationError` | No complete `from_db`/`to_db`/`ids` submission, resume `ticket`, or completed-page `continuation` was provided. Recovery: supply the triple with at least one nonblank ID to start a job, or a ticket or continuation to resume; `size` may accompany any of them. |
| `uniprot_map_ids` | `conflicting_inputs` | `ValidationError` | Submission inputs, a running-job ticket, or a completed-page continuation were combined. `size` is the one input every mode accepts. Recovery: provide exactly one mode. |
| `uniprot_map_ids` | `unsupported_db_pair` | `ValidationError` | UniProt explicitly rejects the submitted `from_db`/`to_db` combination. Other submission validation errors retain their own message. Recovery: the two-step route — map to UniProtKB first, then map the accessions from `UniProtKB_AC-ID` to the target; the `to_db` description names the sources each target accepts. |
| `uniprot_map_ids` | `mapping_failed` | `ValidationError` | UniProt reports terminal `ERROR` in a status response, including HTTP 400 or 500. Safe `errors[].message` values reach both surfaces; a message carrying HTML is replaced by a fixed one naming the job and UniProt's error code (`the ID-mapping service failed internally on job <jobId> (error code <n>)`). The run and status error bodies are read whole up to 64 KiB, enough for a proxy's HTML page; a larger body arrives cut, fails to parse, and is classified by its HTTP status. Limit failures suggest fewer IDs, an exact `tax_id`, or Swiss-Prot; other failures suggest checking inputs and splitting the batch or retrying a single ID later because UniProt can reuse a failed job for an identical submission. |
| `uniprot_map_ids` | `invalid_ticket` | `NotFound` | The resume ticket is not a UniProt job ID (letters, digits, `-`, `_`; checked before any request), or is unknown or expired server-side (UniProt holds jobs only temporarily). Recovery: re-submit the original `from_db`/`to_db`/`ids`. |
| `uniprot_map_ids` | `invalid_continuation` | `NotFound` | The completed-page continuation's `jobId` is invalid (checked before requests), the page is unknown or expired, or its request returned HTTP 400. The 400 receives a fixed safe message; generic 500/502/503/429, timeouts, network failures, and cancellation keep their upstream classification. Recovery: restart the mapping job and consume returned continuations before they expire. |
| `uniprot_get_proteome` | `missing_identifier` | `ValidationError` | Neither `upid` nor `taxon_id` provided. Recovery: supply one; resolve a name first with `uniprot_get_taxonomy`. |
| `uniprot_get_proteome` | `conflicting_identifier` | `ValidationError` | Both `upid` and `taxon_id` provided. Recovery: pass only one. |
| `uniprot_get_proteome` | `not_found` | `NotFound` | No proteome has the UPID (`No proteome found for UPID <UPID>.`), or the taxon has no reference proteome (`No reference proteome found for taxon <N>.`). For a taxon ID the message adds one best-effort status sentence (≤ 2 s): merged (naming the successor to retry with), deleted, or unknown to UniProt taxonomy, or that the status could not be checked. Recovery: for a merged, deleted, or unknown taxon, the status sentence itself (a merged one names `taxon_id <successor>`); otherwise check the UPID, and for a taxon ID with no reference proteome re-call with a parent taxon ID from its `uniprot_get_taxonomy` lineage to list the reference proteomes of related organisms. |
| `uniprot_get_proteome` | `ambiguous_proteome` | `InvalidParams` | Multiple exact reference proteomes match, or there are no exact matches and several descendants qualify. The message and `error.data.candidates` (`upid`, `taxonId`, `scientificName`, plus `proteinCount`, `genomeAssembly` and `modified` when supplied) list up to 25 in UniProt’s order. `error.data.totalCandidates` is present when known. Choose a `upid`. Only an incomplete descendant list suggests narrowing `taxon_id` with `uniprot_get_taxonomy` and `include_children`. |
| `uniprot_get_proteome` | `invalid_query` | `InvalidParams` | The `query` filter has unbalanced parentheses (checked before any request, by the same rule as `uniprot_search_proteins` — the filter is sent as `proteome:<upid> AND (<query>)`), or UniProtKB rejected the protein query or `fields` and the message relays UniProt's text. Recovery: fix the named field or syntax. Omit `query` for an unfiltered page or `fields` for the default columns. |
| `uniprot_get_proteome` | `invalid_cursor` | `InvalidParams` | Malformed, legacy, cross-tool, cross-UPID, or cross-query tokens fail before the protein request; UPID resolution may precede validation. Upstream cursor rejections retain the search service's classification. Recovery: re-call with the same proteome, query, and `include_proteins` but no cursor. |
| `uniprot_get_taxonomy` | `missing_identifier` | `ValidationError` | Neither `taxon_id` nor `name` provided. Recovery: supply one. |
| `uniprot_get_taxonomy` | `conflicting_identifier` | `ValidationError` | Both `taxon_id` and `name` provided. Recovery: pass only one. |
| `uniprot_get_taxonomy` | `not_found` | `NotFound` | Unknown taxon ID (`No taxonomy record for taxon ID <N>.`), a deleted taxon (`Taxon <N> was deleted from UniProt taxonomy.`), or a name with no active candidate. A merged ID is not a failure: it returns the successor's record with `mergedFrom`. Recovery: check spelling or NCBI taxon ID. |
| `uniprot_get_taxonomy` | `ambiguous_name` | `InvalidParams` | Several taxa share the best exact name match; the message lists up to 25 and states the total when there are more. Recovery: choose an explicit candidate taxon ID, or narrow the name when the list was cut. |
| `uniprot_get_taxonomy` | `no_exact_match` | `NotFound` | Candidate names only partially match; the message lists up to 25 and states the total when there are more. Recovery: use the full name or a candidate taxon ID, or narrow the name when the list was cut. |
| `uniprot_get_taxonomy` | `incomplete_candidates` | `Timeout` | The shared 45-second name-resolution deadline expires before candidate scanning finishes; the message lists up to 25 candidates from the last page read, explicitly incomplete. Recovery: use a candidate taxon ID the message lists, or retry with a narrower name. There is no continuation URL. |
| `uniprot_get_taxonomy` | `invalid_cursor` | `InvalidParams` | The children `cursor` was issued for another taxon or is malformed (checked before the children request: the emitted cursor is `<taxonId>.<UniProt cursor>`, split at the first `.`, because UniProt answers another taxon's cursor with a page from the middle of this one's list), or UniProt answered HTTP 500 to it. Recovery: re-call with the same taxon and `include_children` but no cursor. |
| `uniprot_get_sequence` | `not_found` | `NotFound` | The accession has no sequence in UniProtKB — unknown, demerged, or deleted; an inactive accession's message names its replacements or UniParc ID. A merged accession is not a failure: its target's sequences return with `mergedFrom`. Recovery: retry with a replacement the message names, or verify via `uniprot_search_proteins` or `uniprot_map_ids`. |

The `uniprot://entry/{accession}` and `uniprot://taxonomy/{taxonId}` resources each carry their own `not_found` (`NotFound`) contract, mirroring the by-ID tool path; an inactive accession's `not_found` on the entry resource carries the same text `uniprot_get_entry` puts in `failed[]`. The taxonomy resource's `not_found` is an unknown ID or a deleted taxon (`Taxon <N> was deleted from UniProt taxonomy.`); a merged ID returns the successor's record with `mergedFrom`, as the tool does. The taxonomy resource's `taxonId` pattern bounds its digits but not its magnitude. An id past 2^53 cannot be held exactly as a number (it would print as `1e+26` or round onto another taxon), so the resource answers it `not_found`, naming the id as written, without a request. UniProt itself reads ids up to the 64-bit range and answers one past that with a 400 rather than a 404; `getTaxonById` treats both as no record for that id. The tool's integer schema stops at 2^53.

Upstream errors pass through one choke point, `sanitizeUpstreamError()` in `UniProtService`, so the framework's HTTP error `data` (status text, raw body, request URL) never reaches a client. A 400 is UniProt rejecting a caller-supplied value: the service re-throws it as `InvalidParams` with the message `UniProt rejected the request: <messages[] joined by "; ">` (at most 5 messages, each cut to 300 characters and at the framework's head+tail capture splice, a message the splice leaves empty dropped; a non-JSON body, or one with no message left, gets the fixed `UniProt rejected the request as invalid.`) and no `data`. The service attaches no `reason`; each tool translates `InvalidParams` from the call carrying its caller text into its own contract reason, as it does `NotFound`. UniProt answers a cursor it cannot continue from with a 500, so a 500 to a request that carried a cursor (and was not cancelled) is re-thrown as `InvalidParams` with `data.reason: 'invalid_cursor'`; the search, proteome, and taxonomy tools check that (`isCursorRejection`) before mapping the remaining `InvalidParams` to their query reason. Every other status (429, 5xx), timeouts, and network failures keep a generic `<operation> failed upstream (<code>).` message, since restarting from the first page would not fix an outage. The framework's retry still runs first, so a refused cursor costs its retries (about 7 s) before it is reported.

Empty taxon-filtered searches and mappings and missing reference proteomes use one taxonomy read with a two-second deadline. A recognized outage or timeout leaves the status unchecked. Caller cancellation, malformed JSON and normalization errors propagate. Parser diagnostics stay out of the client response.

For a rejected UniProtKB search field, search and proteome can suggest names from `/configure/uniprotkb/search-fields` in the recovery hint. Both tools keep the sanitized rejection and the caller’s query. Suggestions use a bounded, shared lookup and cache successful reads. A failed lookup leaves the usual recovery intact. `date_created` selects first publication in UniProtKB, `date_modified` the latest entry update and `date_sequence_modified` the latest sequence change.

Malformed accession / UPID / taxon ID are caught by Zod `.regex()` at the schema edge before any upstream call (not a contract reason): tools reject them as `InvalidParams` (`-32602`, reason `invalid_arguments`), resources as `ValidationError` (`-32007`). Each pattern carries a custom message naming the format, an example, and where to get a valid ID (the accession one is `ACCESSION_MESSAGE`, beside `ACCESSION_REGEX` in `types.ts`, and both reach every accession input through `AccessionSchema`, which trims and uppercases first); the advertised JSON Schema still carries `pattern` only. `map_ids`'s "running" status is a **success result variant** (`{status:'running', ticket}`), not a thrown error — the agent treats it as a poll-again signal; only a malformed, unknown, or expired ticket throws (`invalid_ticket`). `get_entry` partial failures (some accessions not found) are also **success result variants** — they surface in `failed[]` alongside the `succeeded[]` entries, not as thrown errors; the `all_not_found` contract reason fires only when the entire batch resolves to nothing.

## Output Design Notes

- **Overflow:** initial entry calls measure each record's one-accession result, across both surfaces, against 24,000 UTF-8 bytes. A lone accession outlines its sections; in a batch, each oversized record lands in `outlinedEntries` while the rest inline, and failures are retained. A selected list section pages with caller-chosen `section_limit` (at least 1; no maximum unless `UNIPROT_CLAMP_LIMITS=false`) and `section_offset`, reporting `totalCount`, `nextOffset`, and truncation guidance. With `residue`, the cut to covering rows comes first, so the window, `totalCount`, `nextOffset`, outline sizes, and the budget check all count covering rows; a re-call keeps `residue`. Other result lists use upstream cursor pagination.
- **`format()` completeness:** every returned entry list item, cross-reference database and ID, and taxonomy alternative name reaches the text surface in order. Renderer-only clipping is absent. Explicit windows control the returned data itself; both surfaces carry that same selection.
- **`content[]` rendering rule — upstream text reads back as written:** UniProt and caller strings are free text, and a bare `*`, `_`, `|`, `<`, `[`, or entity-shaped run in one would render as Markdown syntax, so `content[]` would stop matching `structuredContent`. Each upstream string goes through `escapeMarkdownInline` per value, a joined list as one value; the labels, list markers, and fences the tool writes itself stay live Markdown. `uniprot_get_entry`, whose rows put separators straight after a value, also escapes a trailing entity-shaped `&` that an authored `;` follows, since the `;` would complete the reference. Identifiers are written as-is: accessions, `VAR_` / `PRO_` / `VSP_` feature IDs, `RHEA:`, `CHEBI:`, `GO:`, `KW-`, `DI-`, OMIM and UniParc IDs, taxon IDs, and evidence strings. Cross-reference IDs, Ensembl genes, taxonomy `otherNames`, and the values an agent copies into its next call (a `uniprot_map_ids` ticket and continuation, the filter of a proteome's no-match notice) are code spans. A protein name with a line break renders as `# <accession>` plus a `**Name:**` line, because a heading ends at the break. The search, proteome, taxonomy, and map_ids notices are escaped when rendered, through each of those tools' `enrichmentTrailer.notice.render` (`quoteNotice` in `protein-format.ts`: escaped, every line block-quoted), and stay raw in `structuredContent`; the entry tool's notices name only accessions, counts, and field and section names; `uniprot_map_ids` table cells are escaped, `|` included. `uniprot_get_sequence` needs none of it, its sequence being a fenced FASTA block. `tests/markdown-read-back.ts` parses rendered text with CommonMark and asserts each value reads back unchanged. Why: a client that reads only `content[]` would otherwise see emphasis, links, or table breaks that UniProt never sent.
- **Provenance is data, not decoration:** `annotationScore`, `proteinExistence`, and per-row evidence (each ECO code with its source, `ECO:0000269|PubMed:…`) ship in both surfaces so the agent can weigh curation quality; `entryAudit` and `uniprotReleases` date what was read. Normalization preserves uncertainty — absent upstream fields stay absent, never fabricated.
- **Agent-facing context via `enrichment`:** `totalResults` (from `x-total-results`), the parsed query echo, the data source, any "more results — paginate with cursor" / "outlined" notice, and `uniprotReleases` go through `ctx.enrich(...)` so they reach both `structuredContent` and `content[]`. The service layer enriches the releases for all six tools as it reads each response; the trailer line is `**UniProt release:** 2026_04 (2026-11-04)`.
- **Cursor pagination:** search and proteome wrap the upstream cursor in a versioned opaque token bound by SHA-256 to tool identity and the exact assembled query. Search includes organism/reviewed filters; proteome includes the resolved UPID and optional query, permitting identifier aliases that resolve identically. A whitespace-only proteome filter counts as absent. Nonblank filters retain their exact padding so existing cursors continue to work. Projection, facets, and page size do not change membership and may vary. Changed queries/tools, malformed tokens, and legacy raw cursors reject before paging with `invalid_cursor` and restart guidance; no logical Lucene canonicalization is attempted. Taxonomy keeps its taxon-ID prefix, and mapping keeps its completed-job `continuation` distinct from a running-job `ticket`.

---

## Known Limitations

- **ID mapping is asynchronous and occasionally slow.** Small jobs finish in seconds (TP53 mapped in ~3s in testing), but large batches can exceed the inline budget → poll with the returned ticket. Completed results are also paginated, in pages of up to `size` mappings per call (default 100, at most 500) → follow each returned continuation to the terminal page. The whole call, results read included, ends within 50 seconds; a slow submission fails `Timeout` and is retried, a slow results read fails `Timeout` naming the ticket or continuation to re-call with, and a slow poll returns the ticket.
- **Large gene→protein mappings are TrEMBL-heavy.** One gene can map to dozens of unreviewed accessions. The `reviewed` filter and the `UniProtKB-Swiss-Prot` (reviewed only) vs `UniProtKB` `to_db` distinction mitigate, but the agent must still choose curation level.
- **Cursor-only deep pagination.** UniProtKB has no offset paging — only opaque `rel="next"` cursors. Random access to page N is impossible; the agent walks forward or narrows the query.
- **Taxonomy children aren't inline.** The taxon record carries `parent` + `lineage` but not children — `include_children` costs a second search call (`parent:{taxonId}`), one page of 100 per call. Large genera run to many pages (*Streptomyces*, 1883, has over 1,100 children), so the total comes back on every page and the rest are walked with `cursor`.
- **Explicit section calls may exceed the inline budget.** List sections can be windowed with `section_limit`/`section_offset`; non-list sections such as `xrefs` return whole, including every ID on both surfaces. The selected section and window are the caller's chosen size and never outline again.
- **No UniRef / UniParc / proteomics.** idea.md lists the UniRef collection but ships no tool in v1 (see Deferred).
- **Fair-use, not a hard SLA.** No published quota; heavy parallel use can draw 429s. Handled by retry/backoff, but a sustained burst can still degrade.

---

## v1 Scope vs. Deferred

**v1 (ships):**

- 6 tools (`uniprot_search_proteins`, `uniprot_get_entry`, `uniprot_map_ids`, `uniprot_get_proteome`, `uniprot_get_taxonomy`, `uniprot_get_sequence`).
- 2 by-ID resources (`uniprot://entry/{accession}`, `uniprot://taxonomy/{taxonId}`).
- 1 prompt (`uniprot_protein_dossier`).
- `UniProtService` over all four REST collections with retry/backoff, batch fetch, `fields`/`format`, cursor pagination, async ID-mapping loop.
- Overflow: outline-on-overflow plus offset windows inside one list section (entry), cursor pagination + truncation disclosure (search hits, proteome proteins).
- Server `instructions` (CC BY attribution, reviewed-first hint, the cross-server map_ids note).

**Deferred (post-v1, if demand warrants):**

- **UniRef tools** — `/uniref/search`, `/uniref/{id}` (50/90/100% identity clusters). Listed as a collection in idea.md but no tool sketched; a distinct workflow (sequence-similarity grouping) better added once the core surface is proven.
- **UniParc** — archive/sequence-version history.
- **Feature-viewer / proteins-API coordinate mapping** — `protein`'s 3D-structure territory; cross-link rather than duplicate.
- **Bulk stream downloads** — UniProt's `/stream` endpoint for whole-query exports; cursor-paginated search covers the iterate-the-result-set need without a streaming download path.
- **Per-entry PDB/AlphaFold structure fetch** — intentionally *not* here; that's `protein-mcp-server`'s `protein_get_structure`. This server emits the accession + PDB xref and the agent hops servers (the earned-overlap boundary from idea.md).
