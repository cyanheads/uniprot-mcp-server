---
name: uniprot-guide
description: Resolve protein identity and organism scope with uniprot_* tools before interpreting annotations, mapping identifier sets, or comparing proteomes. Use for ambiguous gene names, species versus strain searches, evidence-backed protein dossiers, and claims that a protein or annotation is absent.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.4"
---

## Scope

Use UniProt for protein identity, functional annotations, sequence, cross-database identifiers, and reference-proteome context. The service is keyless. It does not provide sequence alignment, structure analysis, or a general UniParc retrieval tool. A cross-reference supplies an identifier for a downstream lookup; it does not supply that database's record.

## Identifiers

| Identifier | Origin and use |
| --- | --- |
| UniProtKB accession, such as `P04637` | Search results, UniProtKB-target mapping rows, or proteome proteins; identifies the entry to investigate. |
| NCBI taxon ID | `uniprot_get_taxonomy` or a protein's organism record; retain its name and rank when choosing the search scope. A merged ID resolves to its successor, and `taxon.mergedFrom` names the ID you sent: use the successor's `taxonId` downstream. A deleted ID fails `not_found`. |
| Proteome UPID | `uniprot_get_proteome`; fixes the particular proteome for enumeration and comparison. |
| Isoform ID | An entry's isoforms or `uniprot_get_sequence`; keep it attached to isoform-specific conclusions rather than substituting the parent accession. A feature's `location.isoform` names the isoform its positions are numbered on; read those positions on that isoform, not the canonical sequence. |
| PubMed or database cross-reference | Entry annotation evidence or `xrefs`; preserve the database namespace when handing the identifier onward. In an evidence string the PubMed ID is the part after `PubMed:`. MGI and HGNC IDs keep their prefix (`MGI:98834`, `HGNC:11998`). |

## Gates

1. **Establish identity before writing a dossier.** Check the returned gene, organism, and reviewed status against the intended protein. A top-ranked name match or one-to-many identifier mapping is a candidate set, not permission to choose its first row. If candidates remain biologically distinct, narrow the query or ask which organism, strain, or protein the user means.
2. **Establish taxonomic scope before interpreting an empty result.** Inspect the resolved name and rank. Exact organism nodes and their descendants are different search sets: species-level requests can need entries assigned to strains or subspecies. A reference proteome is a particular protein set, not every UniProt entry assigned to a species. Use the query reference to make the intended scope explicit. UniProtKB files entries under a taxon's current ID only, so an empty `uniprot_search_proteins` result for an `organism_id`, a finished `uniprot_map_ids` page with no mappings for a `tax_id`, and a `uniprot_get_proteome` `not_found` for a `taxon_id` name the taxon when UniProt taxonomy merged it, deleted it, or has no record of it: follow a named successor rather than broadening. An empty structured query with an `organism_id:` clause also says that `organism_id:` matches the exact node while `taxonomy_id:` includes strains and subspecies.
3. **Check coverage before claiming absence.** A reviewed-only search can miss unreviewed entries; a filtered proteome list can exclude the protein; a page can omit later matches. State the scope actually searched. A missing annotation means it was not returned or annotated in the retrieved record, not that the biological property is absent. The same holds for what a call set aside: `deferredAccessions` were not fetched, `outlinedEntries` were not inlined, `ignoredFields` were not requested, and the entry's `mutagenesis` and `interactions` sections are returned only when named. Fetch each before concluding a record lacks that data. For one residue, `uniprot_get_entry` with `residue` and a single accession keeps only the feature rows covering that canonical position; read `residueCoverage.excluded` before concluding nothing is annotated there, since a row numbered on an isoform, or with an unknown bound, has no canonical position and is counted rather than matched. A location's `startModifier` / `endModifier` mark an `OUTSIDE`, `UNSURE`, or `UNKNOWN` bound, so a position with a modifier is not an exact residue. A sequence flagged `Fragment` or `Fragments` is incomplete: its `length` counts only the residues UniProt holds.
4. **Read evidence before making functional claims.** A search or proteome `functionSnippet` is the opening sentences of the first function annotation with evidence references stripped. Fetch the entry annotations and retain their attached evidence for a cited summary: function, catalytic activity, cofactor, location, feature, site, variant, and disease rows each carry `evidence` as `<evidenceCode>|<source>:<id>`. ECO:0000250 (by similarity) and ECO:0000255 (sequence analysis) mark an inference, not an experiment on this protein; ECO:0000269 is experimental. A row with `molecule` (on function, catalytic activity, cofactor, subcellular location, and comment rows, on a `biophysicochemical` object, and as `functionSnippetMolecule` on a hit) describes that isoform, chain, or peptide, not the canonical protein; carry the molecule into any claim about the protein, and do not read an isoform's cofactor, location, or kinetics as the protein's. Distinguish reviewed status, annotation score, and protein-existence evidence instead of treating any one as proof of every functional claim.
5. **Finish the mapping set before reconciling it.** Preserve source-to-target pairs and all candidate targets. A finished mapping job can still have further result pages (100 mappings by default, up to 500 with `size`); one page's mapping count is not a count of successfully mapped input IDs. A `running` result is not a failure: re-call with its `ticket` to keep polling the same job. After `mapping_failed`, check the identifiers and databases. An identical submission can return the same failed job. Split a batch or retry a single ID later. Report unresolved inputs and any remaining pages before calling the translation complete.

## Core chain

Resolve organism identity when needed, then discover or map protein candidates. Validate the candidates against the requested biological identity before fetching the entry sections that support the answer. An entry call fetches up to 20 distinct accessions: pass `deferredAccessions` as `accessions` on the next call, and re-call each `outlinedEntries` accession alone, then with `sections` for the parts the answer needs. Retrieve sequence only when the task needs it, and keep canonical and isoform identities distinct. Follow cross-references when the answer needs information held by another database. Every result's `uniprotReleases` names the UniProt release (and date) its responses came from: cite it with a finding, and treat two releases in one result, or different releases across calls, as reads of different snapshots.

## Workflows

**Protein dossier.** For “human TP53 function and disease links,” resolve or verify the human taxon, identify the matching protein, and inspect its entry annotations. Keep the function's evidence with the function claim and the disease association with its disease identifier. Do not turn a natural-variant listing into a clinical interpretation without evidence that supports that interpretation.

**Species or proteome comparison.** Decide whether the comparison covers all taxonomic descendants or one selected reference proteome. When `ambiguous_proteome` lists several UPIDs on the same taxon, look up each candidate by `upid` and compare `genomeAssembly` before choosing. Narrowing the taxon helps only with descendant matches. Retain each chosen UPID and its organism identity so both sides use comparable scope. Distinguish the proteome's total protein count from the number matching a filter and the number returned on one page. A UPID can name a reference, non-reference, or excluded proteome (`exclusionReasons` says why); gene, reviewed, unreviewed, and isoform counts exist for reference proteomes only, so an omitted count is not a zero, and `isoformProteinCount` sits outside `proteinCount`. `cpdStatus` says where `proteinCount` falls among closely related proteomes, `Unknown` when too few exist to score. `modified` is when UniProt last changed the proteome; compare it, with `uniprotReleases`, before treating two proteome reads as one snapshot.

**External-ID translation.** Retain the source namespace, organism constraint, and requested target database with the mapping. When several active UniProtKB targets remain, inspect their identities before selecting entries for a downstream analysis. An unmapped source under those constraints is an unsuccessful translation, not evidence that its gene or protein does not exist.

## References

- [Query syntax and taxonomic scope](references/query-syntax.md)
