/**
 * @fileoverview uniprot_get_entry — fetch full curated UniProtKB entries by
 *   accession in batch: up to 500 accepted, repeats collapsed, the first 20
 *   distinct fetched and the rest returned in deferredAccessions. Returns
 *   partial-success output (succeeded[] + failed[]) so the agent knows which
 *   accessions resolved. Each record is measured on its own, as a one-accession
 *   call would measure it: one within 24,000 UTF-8 bytes inlines, a larger one is
 *   listed in outlinedEntries (a lone accession returns its section outline). The
 *   agent re-calls one accession with sections:[...] to pull only the sections it
 *   needs, paging a list section still too large on its own with
 *   section_limit/section_offset. A lone accession can be cut to one residue
 *   (residue): its position-bearing sections keep only the rows covering it,
 *   before the window and the budget apply. Entries do not search — accessions
 *   come from uniprot_search_proteins or uniprot_map_ids.
 * @module mcp-server/tools/definitions/uniprot-get-entry
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline, markdown, selectSections } from '@cyanheads/mcp-ts-core/utils';
import { clamping, countInput, recordDeferral } from '@/mcp-server/tools/input-limits.js';
import { lengthLabel, moleculeLabel } from '@/mcp-server/tools/protein-format.js';
import {
  renderUniProtReleases,
  UniProtReleasesSchema,
} from '@/mcp-server/tools/release-enrichment.js';
import {
  coverResidue,
  POSITION_SECTIONS,
  type PositionedRow,
} from '@/services/uniprot/residue-coverage.js';
import { entryFieldRequest, ignoredFieldsNotice } from '@/services/uniprot/return-fields.js';
import type { Entry, InactiveEntry } from '@/services/uniprot/types.js';
import {
  AccessionSchema,
  describeInactive,
  ENTRY_IDENTITY_KEYS,
} from '@/services/uniprot/types.js';
import { getUniProtService } from '@/services/uniprot/uniprot-service.js';

const EvidencedTextSchema = z
  .object({
    value: z.string().describe('The annotated text.'),
    evidence: z
      .array(
        z
          .string()
          .describe(
            'One evidence in UniProt\'s flat-file form <evidenceCode>|<source>:<id>, e.g. "ECO:0000269|PubMed:11025664"; the bare code when UniProt names no source. Common codes: ECO:0000269 experimental, ECO:0000250 by similarity, ECO:0000255 sequence analysis, ECO:0000305 curator inference, ECO:0000256 automatic annotation.',
          ),
      )
      .optional()
      .describe('The evidence UniProt attaches, in its order. Omitted when none are attached.'),
  })
  .describe('An annotation with its source evidence preserved.');

/** UniProt's `molecule` qualifier, one wording on every row and comment that carries it. */
const MoleculeSchema = z
  .string()
  .optional()
  .describe(
    'The isoform, chain, or peptide this annotation is about, as UniProt names it, e.g. "Isoform 2" or "Spinorphin". Omitted when UniProt names none, so the annotation is about the protein the entry describes.',
  );

/** A feature's position, the one shape every feature-built section carries (`FeatureLocation`). */
const LocationSchema = z.object({
  start: z
    .number()
    .optional()
    .describe(
      'Start residue, 1-based on the canonical sequence, or on the isoform named in isoform when set. Omitted only when startModifier is "UNKNOWN".',
    ),
  end: z
    .number()
    .optional()
    .describe('End residue, numbered as start is. Omitted only when endModifier is "UNKNOWN".'),
  startModifier: z
    .string()
    .optional()
    .describe(
      'UniProt\'s qualifier on the start position when it is not exact: "OUTSIDE" (the feature begins before the sequence shown, at a fragment end or mid-sequence on a multi-fragment entry), "UNSURE" (approximate), or "UNKNOWN" (no position; start is omitted). Omitted when exact.',
    ),
  endModifier: z
    .string()
    .optional()
    .describe(
      'UniProt\'s qualifier on the end position when it is not exact: "OUTSIDE" (the feature runs past the sequence shown), "UNSURE" (approximate), or "UNKNOWN" (no position; end is omitted). Omitted when exact.',
    ),
  isoform: z
    .string()
    .optional()
    .describe(
      'The isoform accession the positions are numbered on, e.g. "O00139-4". Omitted when they are numbered on the canonical sequence.',
    ),
});

const FeatureSchema = z
  .object({
    type: z.string().describe('Feature type, e.g. "Modified residue" or "Domain".'),
    description: z
      .string()
      .optional()
      .describe('Free-text description of the feature. Omitted when absent.'),
    location: LocationSchema.describe('Residue range of the feature.'),
    featureId: z
      .string()
      .optional()
      .describe('Stable feature identifier, e.g. "VAR_066493". Omitted when none.'),
    evidence: EvidencedTextSchema.shape.evidence,
  })
  .describe('A sequence feature.');

const SiteSchema = FeatureSchema.extend({
  ligand: z
    .object({
      name: z.string().describe('Ligand name, e.g. "Ca(2+)" or "heme b".'),
      chebiId: z
        .string()
        .optional()
        .describe(
          'ChEBI identifier, e.g. "CHEBI:29108". Omitted when ChEBI does not cover the ligand.',
        ),
      label: z
        .string()
        .optional()
        .describe(
          'Tells apart copies of one ligand bound at different sites, e.g. "1". Omitted when none.',
        ),
      note: z
        .string()
        .optional()
        .describe('Curator note on the ligand, e.g. "catalytic". Omitted when none.'),
    })
    .optional()
    .describe('The ligand a binding site binds. Omitted on active sites and other sites.'),
  ligandPart: z
    .object({
      name: z.string().describe('Name of the ligand part, e.g. "Fe".'),
      chebiId: z.string().optional().describe('ChEBI identifier of the part. Omitted when none.'),
    })
    .optional()
    .describe(
      'The part of the ligand the residue binds, e.g. the Fe of heme b. Omitted when none.',
    ),
}).describe('An active site, a binding site with its ligand, or another functional site.');

/** A residue change — the shape of a natural variant and of a mutagenesis experiment. */
const VariantSchema = z.object({
  description: z.string().optional().describe('Variant description. Omitted when none.'),
  location: LocationSchema.describe('Residue range of the variant.'),
  original: z.string().optional().describe('Original residue(s). Omitted when not a substitution.'),
  variation: z
    .string()
    .optional()
    .describe(
      'Variant residue(s); several substitutions tested at one position are comma-separated, e.g. "A,P". Omitted when not a substitution.',
    ),
  featureId: z
    .string()
    .optional()
    .describe('Variant identifier, e.g. "VAR_066493". Omitted when none.'),
  evidence: EvidencedTextSchema.shape.evidence,
});

const CommentSchema = z
  .object({
    type: z
      .string()
      .describe(
        'UniProt comment type, e.g. "PTM", "PATHWAY", "SUBUNIT"; "SUBCELLULAR LOCATION", "COFACTOR", or "ALTERNATIVE PRODUCTS" for the note of that comment; or "DISEASE" for a disease note that names no disease.',
      ),
    value: z.string().describe('The comment text.'),
    evidence: EvidencedTextSchema.shape.evidence,
    molecule: MoleculeSchema,
  })
  .describe('A free-text annotation.');

const InteractionSchema = z
  .object({
    partner: z
      .string()
      .describe('Partner UniProtKB accession — an isoform accession when IntAct names one.'),
    partnerChain: z
      .string()
      .optional()
      .describe(
        'The partner chain when IntAct names one product of a polyprotein, e.g. "PRO_0000037536". Omitted otherwise.',
      ),
    gene: z.string().optional().describe('Partner gene name. Omitted when none.'),
    experiments: z.number().describe('Number of IntAct experiments supporting the interaction.'),
    organismDiffer: z
      .boolean()
      .optional()
      .describe('True when the partner comes from another organism. Omitted otherwise.'),
    isoform: z
      .string()
      .optional()
      .describe(
        'This entry\'s isoform accession when the interaction is recorded for one, e.g. "P04637-7". Omitted otherwise.',
      ),
    chain: z
      .string()
      .optional()
      .describe(
        'This entry\'s chain when the interaction is recorded for one product of a polyprotein, e.g. "PRO_0000037540". Omitted otherwise.',
      ),
  })
  .describe('A binary interaction partner (IntAct).');

/** One BIOPHYSICOCHEMICAL PROPERTIES comment (`Biophysicochemical`). */
const BiophysicochemicalSchema = z
  .object({
    molecule: MoleculeSchema,
    michaelisConstants: z
      .array(
        z
          .object({
            constant: z.number().describe('The Michaelis constant, in unit.'),
            unit: z.string().describe('Concentration unit of constant, e.g. "mM" or "uM".'),
            substrate: z
              .string()
              .describe('Substrate the constant was measured with, e.g. "CO(2)".'),
            evidence: EvidencedTextSchema.shape.evidence,
          })
          .describe('A Michaelis constant (KM) for one substrate.'),
      )
      .optional()
      .describe('Michaelis constants (KM). Omitted when none.'),
    maximumVelocities: z
      .array(
        z
          .object({
            velocity: z.number().describe('The maximum velocity, in unit.'),
            unit: z.string().describe('Rate unit of velocity, e.g. "umol/min/mg".'),
            enzyme: z
              .string()
              .describe(
                'UniProt\'s text after the unit, naming what was measured, e.g. "enzyme with malonyl-CoA as substrate".',
              ),
            evidence: EvidencedTextSchema.shape.evidence,
          })
          .describe('A maximum velocity (Vmax).'),
      )
      .optional()
      .describe('Maximum velocities (Vmax). Omitted when none.'),
    kineticsNote: z
      .array(EvidencedTextSchema)
      .optional()
      .describe(
        'Note on the kinetic parameters, often kcat values, e.g. "kcat is 1.7 sec(-1) for lyase activity …". Omitted when none.',
      ),
    phDependence: z
      .array(EvidencedTextSchema)
      .optional()
      .describe('pH dependence, e.g. "Optimum pH is 6-8.". Omitted when none.'),
    temperatureDependence: z
      .array(EvidencedTextSchema)
      .optional()
      .describe(
        'Temperature dependence, e.g. "Optimum temperature is 55 degrees Celsius.". Omitted when none.',
      ),
    redoxPotential: z
      .array(EvidencedTextSchema)
      .optional()
      .describe('Redox potential, e.g. "E(0) is -157 mV.". Omitted when none.'),
    absorption: z
      .object({
        maxNm: z
          .number()
          .optional()
          .describe('Absorption maximum in nanometers. Omitted when UniProt gives none.'),
        approximate: z
          .literal(true)
          .optional()
          .describe('True when UniProt marks maxNm approximate. Omitted otherwise.'),
        evidence: EvidencedTextSchema.shape.evidence,
      })
      .optional()
      .describe('Light absorption; its note is absorptionNote. Omitted when none.'),
    absorptionNote: z
      .array(EvidencedTextSchema)
      .optional()
      .describe('Note on the absorption, e.g. "Emission maxima at 702 nm.". Omitted when none.'),
  })
  .describe(
    'One BIOPHYSICOCHEMICAL PROPERTIES comment; UniProt writes one per molecule (the protein, an isoform, or a chain).',
  );

const EntrySchema = z
  .object({
    accession: z.string().describe('UniProtKB primary accession.'),
    entryName: z.string().describe('UniProtKB mnemonic ID, e.g. "P53_HUMAN".'),
    proteinName: z
      .string()
      .optional()
      .describe('Recommended full protein name. Omitted when none.'),
    alternativeNames: z
      .array(z.string().describe('An alternative full protein name.'))
      .optional()
      .describe('Alternative full protein names. Absent when none.'),
    genes: z
      .array(z.string().describe('A gene name, synonym, ordered-locus name, or ORF name.'))
      .describe(
        'Every name of each gene in UniProt order: gene name, synonyms, ordered-locus names (e.g. "b3296", "JW3258"), and ORF names (e.g. "J0580").',
      ),
    organism: z
      .object({
        scientificName: z.string().describe('Organism scientific name.'),
        commonName: z.string().optional().describe('Organism common name. Omitted when none.'),
        taxonId: z.number().describe('NCBI taxonomy ID.'),
        mnemonic: z
          .string()
          .optional()
          .describe('Organism mnemonic, e.g. "HUMAN". Omitted when none.'),
      })
      .describe('Source organism.'),
    length: z.number().describe('Canonical sequence length in residues.'),
    sequenceFlags: z
      .array(z.string().describe('One flag, as UniProt words it.'))
      .optional()
      .describe(
        'UniProt\'s sequence flags: "Fragment" or "Fragments" (several non-adjacent pieces) when the sequence is incomplete, so length counts only the residues UniProt holds, not the whole protein; "Precursor" when the sequence is processed into a shorter mature form (signal, propeptide, transit peptide, or initiator methionine cleaved). Omitted when UniProt flags none.',
      ),
    reviewed: z.boolean().describe('True for reviewed Swiss-Prot, false for unreviewed TrEMBL.'),
    annotationScore: z.number().describe('Annotation confidence on a 1–5 scale.'),
    proteinExistence: z.string().describe('Protein-existence evidence level.'),
    entryAudit: z
      .object({
        entryVersion: z
          .number()
          .optional()
          .describe('Entry version, raised by each release that changes the entry.'),
        sequenceVersion: z
          .number()
          .optional()
          .describe(
            'Version of the canonical sequence that length and every feature position refer to.',
          ),
        lastAnnotationUpdateDate: z
          .string()
          .optional()
          .describe('Last update of the entry, YYYY-MM-DD.'),
        lastSequenceUpdateDate: z
          .string()
          .optional()
          .describe('Last change to the canonical sequence, YYYY-MM-DD.'),
        firstPublicDate: z
          .string()
          .optional()
          .describe('First public release of the entry, YYYY-MM-DD.'),
      })
      .optional()
      .describe(
        'Entry and sequence versions with their dates, returned whatever fields names. A key UniProt omits is omitted.',
      ),
    ecNumbers: z
      .array(z.string().describe('An Enzyme Commission number, e.g. "3.4.21.4".'))
      .optional()
      .describe('EC numbers of the recommended name. Absent when none.'),
    function: z
      .array(
        EvidencedTextSchema.extend({ molecule: MoleculeSchema }).describe(
          'One FUNCTION text with its source evidence.',
        ),
      )
      .optional()
      .describe('FUNCTION annotations, one row per text. Absent on most TrEMBL entries.'),
    catalyticActivity: z
      .array(
        z
          .object({
            name: z.string().describe('Reaction equation, e.g. "ATP + L-tyrosyl-[protein] = ...".'),
            ecNumber: z
              .string()
              .optional()
              .describe('Enzyme Commission number. Omitted when none.'),
            rheaId: z
              .string()
              .optional()
              .describe('Rhea reaction ID, e.g. "RHEA:10596". Omitted when none.'),
            evidence: EvidencedTextSchema.shape.evidence,
            molecule: MoleculeSchema,
            physiologicalDirections: z
              .array(
                z
                  .object({
                    direction: z
                      .string()
                      .describe('UniProt\'s direction, e.g. "left-to-right" or "right-to-left".'),
                    rheaId: z
                      .string()
                      .optional()
                      .describe('Directional Rhea ID, e.g. "RHEA:22741". Omitted when none.'),
                    evidence: EvidencedTextSchema.shape.evidence,
                  })
                  .describe('One direction the reaction runs in the cell.'),
              )
              .optional()
              .describe(
                "The reaction's physiological directions, in UniProt's order. Omitted when UniProt records none.",
              ),
          })
          .describe('A catalyzed reaction.'),
      )
      .optional()
      .describe('Catalytic-activity reactions (Rhea-cross-referenced). Absent when not an enzyme.'),
    cofactors: z
      .array(
        z
          .object({
            name: z.string().describe('Cofactor name, e.g. "Zn(2+)".'),
            chebiId: z.string().optional().describe('ChEBI identifier. Omitted when none.'),
            evidence: EvidencedTextSchema.shape.evidence,
            molecule: MoleculeSchema,
          })
          .describe('A required cofactor.'),
      )
      .optional()
      .describe(
        'Cofactors. A COFACTOR comment\'s note, e.g. "Binds 1 zinc ion per subunit.", is in comments under type COFACTOR with the same molecule. Absent when none are annotated.',
      ),
    biophysicochemical: z
      .array(BiophysicochemicalSchema)
      .optional()
      .describe(
        'Biophysicochemical properties: enzyme kinetics (KM, Vmax, kcat notes), pH and temperature dependence, redox potential, and absorption, one object per comment, each value with its own evidence. The fields kinetics, ph_dependence, temp_dependence, redox_potential, and absorption each return the whole comment. Absent when none are annotated.',
      ),
    sites: z
      .array(SiteSchema)
      .optional()
      .describe(
        'Active sites, binding sites with the ligand they bind, and other functional sites. Absent when none.',
      ),
    subcellularLocation: z
      .array(
        z
          .object({
            location: z.string().describe('Subcellular location, e.g. "Nucleus".'),
            topology: z
              .string()
              .optional()
              .describe('Membrane topology. Omitted when not applicable.'),
            orientation: z
              .string()
              .optional()
              .describe(
                'Which side of the membrane the protein faces, e.g. "Cytoplasmic side". Omitted when not recorded.',
              ),
            evidence: EvidencedTextSchema.shape.evidence.describe(
              'The evidence UniProt attaches to the location itself, in its order, not its topology or orientation. Omitted when none are attached.',
            ),
            molecule: MoleculeSchema,
          })
          .describe('A subcellular location.'),
      )
      .optional()
      .describe(
        "Subcellular locations, one row per location. A SUBCELLULAR LOCATION comment's note is in comments under type SUBCELLULAR LOCATION with the same molecule. Absent when none are annotated.",
      ),
    topology: z
      .array(FeatureSchema)
      .optional()
      .describe(
        'Membrane topology: topological domains, transmembrane and intramembrane segments. Absent when none.',
      ),
    disease: z
      .array(
        z
          .object({
            name: z.string().describe('Disease name.'),
            diseaseId: z
              .string()
              .optional()
              .describe('UniProt disease accession, e.g. "DI-01537". Omitted when none.'),
            acronym: z.string().optional().describe('Disease acronym. Omitted when none.'),
            description: z.string().optional().describe('Disease description. Omitted when none.'),
            omimId: z.string().optional().describe('OMIM identifier. Omitted when none.'),
            note: z
              .string()
              .optional()
              .describe(
                'How the gene is involved, e.g. "The disease is caused by variants affecting the gene represented in this entry". Omitted when none.',
              ),
            evidence: EvidencedTextSchema.shape.evidence,
          })
          .describe('A disease association.'),
      )
      .optional()
      .describe('Disease involvements (DISEASE comments). Absent when none.'),
    ptms: z
      .array(FeatureSchema)
      .optional()
      .describe(
        'Post-translational modification features (modified residues, glycosylation, etc.). Absent when none.',
      ),
    processing: z
      .array(FeatureSchema)
      .optional()
      .describe(
        'Molecule processing: signal peptide, transit peptide, propeptides, chains, peptides, and initiator methionine. Absent when none.',
      ),
    variants: z
      .array(VariantSchema.describe('A natural variant.'))
      .optional()
      .describe('Natural variants (dbSNP/ClinVar-linked). Absent when none.'),
    mutagenesis: z
      .array(VariantSchema.describe('A mutagenesis experiment: the residue change and its effect.'))
      .optional()
      .describe(
        'Site-directed mutagenesis: each residue change with its observed effect as the description. Absent when none.',
      ),
    isoforms: z
      .array(
        z
          .object({
            isoformId: z.string().describe('Isoform accession, e.g. "P04637-2".'),
            name: z.string().optional().describe('Isoform name. Omitted when none.'),
            synonyms: z
              .array(z.string().describe('Another name of the isoform, e.g. "p53alpha".'))
              .optional()
              .describe('Other names of the isoform. Omitted when none.'),
            sequenceStatus: z
              .string()
              .optional()
              .describe('Sequence status, e.g. "Displayed" or "Described". Omitted when none.'),
          })
          .describe('An alternatively-spliced isoform.'),
      )
      .optional()
      .describe(
        'Isoforms (ALTERNATIVE PRODUCTS). The comment\'s note, e.g. "Additional isoforms seem to exist.", is in comments under type ALTERNATIVE PRODUCTS. Absent when only one product.',
      ),
    domains: z
      .array(FeatureSchema)
      .optional()
      .describe('Domain and region features. Absent when none.'),
    comments: z
      .array(CommentSchema)
      .optional()
      .describe(
        'Free-text annotations by type (PTM, PATHWAY, SUBUNIT, TISSUE SPECIFICITY, and the other free-text types); the notes of SUBCELLULAR LOCATION, COFACTOR, and ALTERNATIVE PRODUCTS comments, under that type; and any DISEASE note that names no disease. Absent when none.',
      ),
    interactions: z
      .array(InteractionSchema)
      .optional()
      .describe('Binary interaction partners (IntAct). Absent when none.'),
    goTerms: z
      .array(
        z
          .object({
            id: z.string().describe('GO identifier, e.g. "GO:0006915".'),
            term: z.string().describe('GO term label, e.g. "apoptotic process".'),
            aspect: z.string().describe('GO aspect: P (process), F (function), or C (component).'),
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
      .describe('GO annotations. Absent when none.'),
    keywords: z
      .array(
        z
          .object({
            id: z.string().describe('Keyword identifier, e.g. "KW-0053".'),
            name: z.string().describe('Keyword name, e.g. "Apoptosis".'),
            category: z.string().optional().describe('Keyword category. Omitted when none.'),
          })
          .describe('A UniProt keyword.'),
      )
      .optional()
      .describe('UniProt keywords. Absent when none.'),
    xrefs: z
      .record(
        z.string(),
        z.array(z.string().describe('A cross-reference identifier in that database.')),
      )
      .optional()
      .describe(
        'Cross-reference IDs keyed by database name as UniProt spells it. The default record carries PDB, Ensembl, RefSeq, ChEMBL, AlphaFoldDB, InterPro, Pfam, HGNC, MIM, GeneID, and STRING; fields with an xref_ name (e.g. xref_reactome) adds that database. GO terms are in goTerms, never here. Chain a PDB id into protein-mcp-server, a ChEMBL id into chembl. Absent when none.',
      ),
    ensemblGenes: z
      .array(z.string().describe('An Ensembl gene ID, e.g. "ENSG00000141510.20".'))
      .optional()
      .describe(
        'Distinct Ensembl gene IDs behind the transcript IDs in xrefs.Ensembl. Absent when none.',
      ),
  })
  .describe('A full curated UniProtKB entry.');

/** Every section key the tool emits — the keys `sections` may name. */
const SECTION_KEYS = Object.keys(EntrySchema.shape);

/**
 * Canonical section key by lowercased key. The keys are distinct ignoring case, so
 * `Function` or `GOTERMS` maps to exactly one key (`function`, `goTerms`).
 */
const SECTION_KEY_BY_LOWERCASE = new Map(SECTION_KEYS.map((k) => [k.toLowerCase(), k]));

/** List-valued sections — the ones section_limit/section_offset can window. */
const LIST_SECTION_KEYS = Object.entries(EntrySchema.shape)
  .filter(
    ([, field]) => (field instanceof z.ZodOptional ? field.unwrap() : field) instanceof z.ZodArray,
  )
  .map(([key]) => key);

/** Maximum UTF-8 bytes of one record's one-accession result, including both client surfaces. */
const INLINE_BUDGET_BYTES = 24_000;

/** The most distinct accessions one call fetches; the rest return in deferredAccessions. */
const FETCH_CAP = 20;

/** The most accessions one call accepts: the largest page the search, proteome, and mapping tools return. */
const ACCESSION_CEILING = 500;

/** The accessions maximum in force: the ceiling while clamping, else the fetch cap. */
const accessionMaximum = () => (clamping() ? ACCESSION_CEILING : FETCH_CAP);

/**
 * UTF-8 bytes of a record's one-accession result across both surfaces, after the
 * output-schema parse the framework applies, rendered through format(). The one
 * measure the inline budget compares, for a lone accession and for each record
 * of a batch alike. A residue call's record is measured with the `residue` it returns.
 */
function recordBytes(record: Entry, residue?: number): number {
  const result = {
    kind: 'full' as const,
    succeeded: [EntrySchema.parse(record)],
    failed: [],
    ...(residue === undefined ? {} : { residue }),
  };
  return Buffer.byteLength(
    JSON.stringify({ structuredContent: result, content: formatEntryResult(result) }),
    'utf8',
  );
}

const ResidueCoverageSchema = z.object({
  residue: z.number().describe('The residue the sections were cut to, as passed.'),
  sections: z
    .array(
      z
        .object({
          section: z.string().describe('A position-bearing section key, e.g. "variants".'),
          covered: z
            .number()
            .describe('Rows covering the residue — the rows the record keeps for this section.'),
          excluded: z
            .number()
            .describe(
              'Rows the rule cannot place on the canonical sequence — numbered on an isoform, a non-bond row with an UNKNOWN bound, or a bond with no known partner. Never kept, so read this before concluding nothing is annotated at the residue.',
            ),
          total: z.number().describe("The section's rows before the filter."),
        })
        .describe("One section's coverage counts."),
    )
    .describe(
      'One row per position-bearing section filtered, in record order. Empty when the record (or the sections named) carries none.',
    ),
});

type ResidueCoverage = z.infer<typeof ResidueCoverageSchema>;

/**
 * The record with each position-bearing section cut to its rows covering
 * `residue` — only the sections `named` lists, when set — and a section left with
 * no covering row dropped; plus each filtered section's counts, in record order.
 */
function cutToResidue(
  entry: Entry,
  residue: number,
  named: readonly string[] | undefined,
): { entry: Entry; coverage: ResidueCoverage['sections'] } {
  const cut: Record<string, unknown> = { ...entry };
  const coverage: ResidueCoverage['sections'] = [];
  for (const section of POSITION_SECTIONS) {
    const rows: readonly PositionedRow[] | undefined = entry[section];
    if (!rows || (named && !named.includes(section))) continue;
    const { rows: covering, ...counts } = coverResidue(rows, residue);
    coverage.push({ section, ...counts });
    if (covering.length > 0) cut[section] = covering;
    else delete cut[section];
  }
  return { entry: cut as unknown as Entry, coverage };
}

/** True for a section `residue` cuts. */
const isPositionSection = (section: string): boolean =>
  (POSITION_SECTIONS as readonly string[]).includes(section);

export const getEntry = tool('uniprot_get_entry', {
  title: 'uniprot-mcp-server: get entry',
  description:
    'Fetch full curated UniProtKB entries by accession in one batch of up to 20 distinct accessions; repeats collapse, and any further accessions return in deferredAccessions to pass as accessions on the next call. Each entry carries alternative names, function, EC numbers and catalytic activity, cofactors, biophysicochemical properties (enzyme kinetics, pH and temperature dependence, redox potential, absorption), active and binding sites with their ligands, subcellular location and membrane topology, disease involvement, PTMs, molecule processing (signal, propeptides, chains), natural variants, isoforms, domains, free-text comments (PTM, pathway, subunit, tissue specificity), GO terms with their evidence, keywords, cross-references, and Ensembl gene IDs; mutagenesis and IntAct interaction partners come back when sections or fields name them. Partial failures do not abort the batch — resolved entries land in succeeded[] and unknown or inactive (merged, demerged, deleted) accessions in failed[], where an inactive accession names its replacement or UniParc ID. Pass fields to trim the upstream projection; a field this tool cannot return (e.g. sequence) is not requested and is listed in ignoredFields with a notice. Each record is measured on its own across both output surfaces: one within 24,000 UTF-8 bytes returns in succeeded[]; a larger one is listed in outlinedEntries with its size instead. Re-call an outlined accession alone, e.g. accessions:["P04637"], for its section outline (kind: "outline", sections with byte sizes), then add sections:["disease","variants"] to select sections. sections takes exactly one accession; trim a batch with fields instead. All returned list items and cross-reference IDs render in full. A large list section pages with section_limit/section_offset on a re-call naming that one section. To see what is annotated at one residue, pass residue with one accession, e.g. accessions:["P04637"], residue:175, sections:["variants","domains"]: each position-bearing section keeps only its rows covering that canonical position, and residueCoverage counts the covered, excluded, and total rows per section. This tool does not search: accessions come from uniprot_search_proteins.results[].accession or uniprot_map_ids. Strip any isoform suffix (P04637-2 to P04637) before calling.',
  annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  input: z.object({
    accessions: z
      .array(
        AccessionSchema.describe(
          'A UniProtKB primary accession, e.g. "P04637". Canonical form only — strip any "-N" isoform suffix.',
        ),
      )
      .min(1)
      .check((payload) => {
        const maximum = accessionMaximum();
        if (payload.value.length > maximum) {
          payload.issues.push({
            code: 'too_big',
            origin: 'array',
            maximum,
            inclusive: true,
            input: payload.value,
          });
        }
      })
      .meta({
        get maxItems() {
          return accessionMaximum();
        },
        get description() {
          return clamping()
            ? `Accessions to fetch (1–${ACCESSION_CEILING}). Repeats collapse to their first occurrence; the first ${FETCH_CAP} distinct are fetched and the rest return in deferredAccessions, in order, for the next call. From uniprot_search_proteins or uniprot_map_ids.`
            : `Accessions to fetch (1–${FETCH_CAP}). From uniprot_search_proteins or uniprot_map_ids.`;
        },
      }),
    fields: z
      .string()
      .optional()
      .describe(
        'Comma-separated UniProtKB return-field names to fetch in place of the default record, e.g. "accession,cc_function,ft_variant,xref_pdb" — trims a batch. Omit for the default record. The identity fields always come back. Names are case-insensitive; keywordid is sent as keyword and rhea as cc_catalytic_activity. Any xref_ field (e.g. xref_reactome) fills xrefs. A field this tool does not return (e.g. sequence, which uniprot_get_sequence returns, or ft_helix) is not requested from UniProt and comes back in ignoredFields with a notice listing the supported fields. An xref_ database UniProt does not know, or text that is not a field name, fails invalid_fields with UniProt\'s message.',
      ),
    sections: z
      .array(
        z
          .string()
          .describe(
            'A section key of the entry record, e.g. "disease", "variants", "mutagenesis", "interactions". Case-insensitive.',
          ),
      )
      .optional()
      .describe(
        'Section keys to return for one accession, e.g. ["disease","variants"]: the record is cut to these plus its identity fields. Re-call an accession with it after a kind: "outline" response, or name the on-request sections mutagenesis and interactions, which the default record leaves out — without fields, naming one fetches it; with fields, include ft_mutagen or cc_interaction there. Requires exactly one accession: a batch with sections is rejected, so trim a batch with fields. A requested section the record lacks is named in absentSections, not an error.',
      ),
    section_limit: countInput(
      500,
      (clamped) =>
        `Window size for one list section on a sections re-call: return at most this many items of it (${clamped ? 'at least 1; a value past the remaining items returns them all' : '1–500'}). Requires sections naming exactly one list section, e.g. ["variants"] (or ptms, domains, goTerms). Omit together with section_offset to return the whole section.`,
    ).optional(),
    section_offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "Zero-based index of the first item in the windowed section. Defaults to 0. Pass the previous response's nextOffset to page forward, keeping residue when it was set. Same requirements as section_limit; set without section_limit, returns every item from this index on.",
      ),
    residue: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        "A residue position, 1-based on the canonical sequence, e.g. 175. Keeps only the rows covering it in each position-bearing section — sites, topology, ptms, processing, variants, mutagenesis, domains — in UniProt order: a disulfide bond or cross-link covers its two bonded residues; any other row covers start through end, an OUTSIDE or UNSURE bound counting at its value. A row numbered on an isoform, a non-bond row with an UNKNOWN bound, or a bond with no known partner never matches and is counted as excluded. A section with no covering row is left out; residueCoverage gives each section's covered, excluded, and total rows. Other sections return as usual; with sections, only the named ones are filtered and returned. Filtering comes before section_limit/section_offset and the 24,000-byte check, so windows, totalCount, nextOffset, and outline sizes count covering rows — keep residue on every re-call. Requires exactly one accession; a residue past the entry's length fails.",
      ),
  }),
  output: z.object({
    kind: z
      .enum(['full', 'outline'])
      .describe(
        'Result kind. "full": read succeeded[], failed[], and any outlinedEntries and deferredAccessions — every call with more than one distinct accession or any failure. "outline": a lone accession whose record alone (cut to the rows covering residue, when set) exceeded 24,000 UTF-8 bytes; read sections and re-call it with sections:[...].',
      ),
    succeeded: z
      .array(EntrySchema)
      .optional()
      .describe(
        'Entries that resolved and fit the 24,000-byte per-record budget, in request order. Present when kind is "full"; empty when none did.',
      ),
    failed: z
      .array(
        z
          .object({
            accession: z.string().describe('The requested accession that did not resolve.'),
            error: z
              .string()
              .describe(
                'Why it failed and how to recover. For an inactive accession: the merge target to retry with, the demerge products to choose among, or the UniParc ID that keeps a deleted sequence.',
              ),
          })
          .describe('A per-accession failure.'),
      )
      .optional()
      .describe(
        'Accessions that did not resolve to an active entry — unknown to UniProtKB, or inactive (merged, demerged, or deleted) — in request order.',
      ),
    sections: z
      .array(
        z
          .object({
            name: z
              .string()
              .describe('Section identifier — pass a subset in sections:[...] to retrieve it.'),
            bytes: z
              .number()
              .describe(
                'Serialized byte size of the section — of its rows covering residue, when set.',
              ),
          })
          .describe('An outlined section with its serialized size.'),
      )
      .optional()
      .describe(
        'Section outline for a lone accession whose record alone exceeds the 24,000-byte budget. A batch lists such records in outlinedEntries instead.',
      ),
    outlinedEntries: z
      .array(
        z
          .object({
            accession: z
              .string()
              .describe('Accession to re-call alone with accessions:[accession].'),
            bytes: z
              .number()
              .describe(
                'UTF-8 bytes of this record returned alone, across both output surfaces — the measure the 24,000-byte budget compares.',
              ),
          })
          .describe('A resolved entry too large to inline, and its size.'),
      )
      .optional()
      .describe(
        'Resolved entries whose one-accession result alone exceeds 24,000 UTF-8 bytes, in request order — not inlined. Re-call each alone for its section outline. Absent when every resolved record fits.',
      ),
    deferredAccessions: z
      .array(z.string().describe('A submitted accession this call did not fetch.'))
      .optional()
      .describe(
        `Distinct accessions past the first ${FETCH_CAP}, in submission order — not fetched. Pass them as accessions on the next call, which fetches their first ${FETCH_CAP} and defers the rest again. Absent when nothing was deferred.`,
      ),
    window: z
      .object({
        section: z.string().describe('The section key section_limit/section_offset windowed.'),
        offset: z.number().describe('Index of the first returned item within the full section.'),
      })
      .optional()
      .describe(
        "The window applied to succeeded[0]'s one requested section. Present only when section_limit or section_offset was set; totalCount and nextOffset place it in the full section — with residue, in the section's rows covering it.",
      ),
    residue: z
      .number()
      .optional()
      .describe(
        'The residue the position-bearing sections were cut to, 1-based on the canonical sequence — the residue input. Present only when residue was set; residueCoverage gives each section its covered, excluded, and total rows.',
      ),
  }),
  enrichment: {
    notice: z
      .string()
      .optional()
      .describe(
        'Re-call guidance. On a single-record outline: re-call that accession with sections:[...] (and the same residue, when set) to pull specific sections. When outlinedEntries is present: re-call each listed accession alone. When deferredAccessions is present: pass them as accessions on the next call. On a section window: the section_offset that pages the rest, or why the window came back empty. When ignoredFields is present: the ignored fields, where to get them, and the fields this tool returns.',
      ),
    totalCount: z
      .number()
      .optional()
      .describe(
        'Items in the windowed section before section_limit/section_offset applied — with residue, its rows covering that residue. Present on every windowed call; 0 when the record lacks the section or, with residue, no row covers it.',
      ),
    truncated: z
      .boolean()
      .optional()
      .describe('True when items remain past the returned window. Absent on the final window.'),
    shown: z.number().optional().describe('Items in the returned window. Present when truncated.'),
    cap: z.number().optional().describe('The section_limit applied. Present when truncated.'),
    nextOffset: z
      .number()
      .optional()
      .describe(
        'section_offset for the next window (same section_limit, and the same residue when set). Present while items remain.',
      ),
    absentSections: z
      .array(z.string().describe('A requested section key the record does not carry.'))
      .optional()
      .describe(
        'Requested section keys this record does not carry — UniProt holds no annotation of that kind for it, or fields excluded it. Not an error: the other requested sections are returned. Present only on a sections re-call that named one.',
      ),
    ignoredFields: z
      .array(
        z.string().describe('A requested field name, lowercased, that this tool does not return.'),
      )
      .optional()
      .describe(
        'Names in fields this tool does not return, in request order — left out of the UniProt request, so the call answered without them. Absent when every name was returned.',
      ),
    residueCoverage: ResidueCoverageSchema.optional().describe(
      'How the residue input cut the record: for each position-bearing section the record carried (only the named ones, with sections), the rows covering the residue, the rows that could not be placed on the canonical sequence, and the rows before the filter. A section listed with covered 0 is left out of the record. Present only when residue was set, on full and outline results.',
    ),
    uniprotReleases: UniProtReleasesSchema,
  },
  enrichmentTrailer: {
    nextOffset: { label: 'Next section_offset' },
    absentSections: {
      render: (keys: string[]) =>
        `**Absent sections:** ${keys.join(', ')} — not in this response: UniProt holds no data of that kind for this record, or fields left ${keys.length === 1 ? 'it' : 'them'} out.`,
    },
    // Ignored names are field-shaped (return-fields FIELD_NAME), so they render without escaping.
    ignoredFields: { render: (names: string[]) => `**Ignored fields:** ${names.join(', ')}` },
    // Section keys are POSITION_SECTIONS members and the rest are counts, so nothing needs escaping.
    residueCoverage: {
      render: ({ residue, sections }: ResidueCoverage) =>
        `**Residue ${residue} coverage:** ${
          sections.length
            ? sections
                .map(
                  (s) =>
                    `${s.section} ${s.covered} of ${s.total} rows${s.excluded ? `, ${s.excluded} excluded (no canonical position)` : ''}`,
                )
                .join('; ')
            : 'no position-bearing section was filtered'
        }`,
    },
    uniprotReleases: { render: renderUniProtReleases },
  },
  errors: [
    {
      reason: 'sections_single_accession',
      code: JsonRpcErrorCode.ValidationError,
      when: 'sections was passed with more than one submitted accession (a repeat counts) — rejected before any request. sections re-calls a single outlined record.',
      recovery:
        'Trim a batch with fields instead, or re-call one accession at a time with sections.',
    },
    {
      reason: 'unknown_section',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'sections named a key this tool never emits — rejected before any request. The message lists every valid key.',
      recovery:
        'Pass section keys from the outline response, or pick from the valid keys the message lists.',
    },
    {
      reason: 'invalid_section_window',
      code: JsonRpcErrorCode.ValidationError,
      when: 'section_limit or section_offset was set without sections naming exactly one list section — no sections, several, or a non-list section such as organism or xrefs. Rejected before any request.',
      recovery:
        'Re-call with sections naming one list section (e.g. ["variants"]), or drop section_limit and section_offset.',
    },
    {
      reason: 'all_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'None of the fetched accessions resolved to an active entry — each was unknown to UniProtKB or inactive (merged, demerged, or deleted) — and none was deferred. The message names each inactive accession and its replacement.',
      recovery:
        'Retry with a replacement accession the message names, or verify the accessions via uniprot_search_proteins or uniprot_map_ids.',
    },
    {
      reason: 'invalid_fields',
      code: JsonRpcErrorCode.InvalidParams,
      when: 'UniProtKB rejected the fields value — the message relays UniProt naming the rejected field.',
      recovery:
        'Correct or remove the field named in the message, or omit fields for the default curated set.',
    },
    {
      reason: 'residue_single_accession',
      code: JsonRpcErrorCode.ValidationError,
      when: 'residue was passed with more than one submitted accession (a repeat counts) — rejected before any request. residue cuts one record.',
      recovery: 'Re-call one accession at a time with residue, or drop residue for the batch.',
    },
    {
      reason: 'residue_out_of_range',
      code: JsonRpcErrorCode.ValidationError,
      when: "residue is past the end of the entry's canonical sequence. Raised once the accession resolves; the message names the canonical length.",
      recovery:
        'Pass a residue from 1 to the length the message names, numbered on the canonical sequence.',
    },
  ],

  async handler(input, ctx) {
    // ctx.enrich.notice is last-wins, so every notice the call raises is collected here and sent once.
    const notices: string[] = [];
    const sendNotices = () => {
      if (notices.length) ctx.enrich.notice(notices.join(' '));
    };
    // Keys resolve case-insensitively to their canonical spelling; an unknown key stays as sent.
    const sections = input.sections?.map((s) => SECTION_KEY_BY_LOWERCASE.get(s.toLowerCase()) ?? s);
    if (sections?.length) {
      if (input.accessions.length > 1) {
        throw ctx.fail(
          'sections_single_accession',
          `sections re-calls one outlined record, but ${input.accessions.length} accessions were passed. Trim a batch with fields (e.g. "accession,cc_function,cc_disease"), or re-call one accession at a time with sections.`,
          { accessions: input.accessions.length },
        );
      }
      const unmatched = [...new Set(sections.filter((s) => !SECTION_KEYS.includes(s)))];
      if (unmatched.length > 0) {
        throw ctx.fail(
          'unknown_section',
          `Unknown section${unmatched.length === 1 ? '' : 's'}: ${unmatched.join(', ')}. Available sections: ${SECTION_KEYS.join(', ')}.`,
          { unmatched, available: SECTION_KEYS },
        );
      }
    }

    const windowed = input.section_limit !== undefined || input.section_offset !== undefined;
    if (windowed) {
      const named = [...new Set(sections ?? [])];
      const listHint = `List sections: ${LIST_SECTION_KEYS.join(', ')}.`;
      if (named.length !== 1) {
        throw ctx.fail(
          'invalid_section_window',
          `section_limit and section_offset window exactly one section, but sections ${sections === undefined ? 'was not passed' : `names ${named.length}`}. Re-call with sections naming one list section, e.g. sections:["variants"]. ${listHint}`,
        );
      }
      if (!LIST_SECTION_KEYS.includes(named[0] as string)) {
        throw ctx.fail(
          'invalid_section_window',
          `${named[0]} is not a list section, so section_limit and section_offset cannot window it — drop them to fetch it whole. ${listHint}`,
        );
      }
    }

    if (input.residue !== undefined && input.accessions.length > 1) {
      throw ctx.fail(
        'residue_single_accession',
        `residue cuts one record, but ${input.accessions.length} accessions were passed. Re-call one accession at a time with residue.`,
        { accessions: input.accessions.length },
      );
    }

    // Repeats collapse to their first occurrence (AccessionSchema trims and uppercases, so the string is
    // canonical). The first FETCH_CAP distinct are fetched; the rest are handed back in order.
    const distinct = [...new Set(input.accessions)];
    const fetchAccessions = distinct.slice(0, FETCH_CAP);
    const deferredAccessions = distinct.slice(FETCH_CAP);
    if (deferredAccessions.length > 0) {
      recordDeferral(
        {
          distinct: distinct.length,
          fetched: fetchAccessions.length,
          deferred: deferredAccessions.length,
        },
        ctx,
      );
      notices.push(
        `${deferredAccessions.length} accession(s) past the first ${FETCH_CAP} distinct were not fetched — re-call with deferredAccessions as accessions (keeping any fields) for the next batch.`,
      );
    }
    // A requested field the record cannot carry is not fetched; the call answers without it and says so.
    const { fields: upstreamFields, ignored } = entryFieldRequest(input.fields, sections);
    if (ignored.length > 0) {
      ctx.enrich({ ignoredFields: ignored });
      notices.push(ignoredFieldsNotice(ignored, 'entry'));
    }
    const service = getUniProtService();
    let batch: { entries: Entry[]; inactive: InactiveEntry[] };
    try {
      batch = await service.getEntries(fetchAccessions, upstreamFields, ctx);
    } catch (err) {
      // The service relays UniProt's 400 as InvalidParams carrying UniProt's own message;
      // the only caller text this request carries is fields (accessions are regex-checked).
      if (err instanceof McpError && err.code === JsonRpcErrorCode.InvalidParams) {
        throw ctx.fail('invalid_fields', err.message, undefined, { cause: err });
      }
      throw err;
    }

    const byAccession = new Map(batch.entries.map((e) => [e.accession, e]));
    const inactiveByAccession = new Map(batch.inactive.map((i) => [i.accession, i]));
    const succeeded: Entry[] = [];
    const failed: { accession: string; error: string }[] = [];
    const inactiveReasons: string[] = [];
    for (const acc of fetchAccessions) {
      const entry = byAccession.get(acc);
      const inactive = inactiveByAccession.get(acc);
      if (entry) {
        succeeded.push(entry);
      } else if (inactive) {
        const error = describeInactive(inactive);
        failed.push({ accession: acc, error });
        inactiveReasons.push(error);
      } else {
        failed.push({
          accession: acc,
          error: `Accession ${acc} not found in UniProtKB. Verify via uniprot_search_proteins or uniprot_map_ids.`,
        });
      }
    }

    // With accessions deferred, a throw would drop the re-call the caller still needs.
    if (succeeded.length === 0 && deferredAccessions.length === 0) {
      throw ctx.fail(
        'all_not_found',
        [
          `None of the ${fetchAccessions.length} accession(s) resolved in UniProtKB.`,
          ...inactiveReasons,
        ].join(' '),
        { accessions: fetchAccessions },
      );
    }

    // A lone accession with no failure: a sections re-call, or the record whole — or, when it alone
    // exceeds the budget, its section outline so the agent re-calls with sections:[...].
    const resolved = failed.length === 0 && succeeded.length === 1 ? succeeded[0] : undefined;
    if (resolved) {
      // A residue call names one accession (checked above), so it always lands here. The cut runs
      // first: the projection, the window, and the budget below see only the covering rows.
      let entry = resolved;
      if (input.residue !== undefined) {
        if (input.residue > resolved.length) {
          throw ctx.fail(
            'residue_out_of_range',
            `residue ${input.residue} is past the end of ${resolved.accession}: its canonical sequence has ${resolved.length} residues. Pass a residue from 1 to ${resolved.length}.`,
            { residue: input.residue, length: resolved.length },
          );
        }
        const cut = cutToResidue(resolved, input.residue, sections?.length ? sections : undefined);
        entry = cut.entry;
        ctx.enrich({ residueCoverage: { residue: input.residue, sections: cut.coverage } });
      }
      const residueOut = input.residue === undefined ? {} : { residue: input.residue };

      if (sections?.length) {
        // Keys were checked against SECTION_KEYS above; one the fetched record lacks is absent. A
        // section the residue cut emptied is not absent — residueCoverage lists it with covered 0.
        const fetched = resolved as unknown as Record<string, unknown>;
        const record = entry as unknown as Record<string, unknown>;
        const absent = [...new Set(sections.filter((s) => !(s in fetched)))];
        const projected = selectSections(
          record,
          sections.filter((s) => s in record),
          { alwaysKeep: ENTRY_IDENTITY_KEYS },
        );
        if (absent.length > 0) ctx.enrich({ absentSections: absent });
        if (!windowed) {
          sendNotices();
          return {
            kind: 'full' as const,
            succeeded: [projected as unknown as Entry],
            failed,
            ...residueOut,
          };
        }

        // Validated above: sections names exactly one list section.
        const section = sections[0] as string;
        // A residue-cut section pages its covering rows, so the guidance names them and keeps residue.
        const covering =
          input.residue !== undefined && isPositionSection(section)
            ? ` covering residue ${input.residue}`
            : '';
        const offset = input.section_offset ?? 0;
        const items = (projected[section] as unknown[] | undefined) ?? [];
        const end =
          input.section_limit === undefined
            ? items.length
            : Math.min(offset + input.section_limit, items.length);
        if (section in projected) projected[section] = items.slice(offset, end);
        ctx.enrich.total(items.length);
        if (input.section_limit !== undefined && end < items.length) {
          ctx.enrich.truncated({
            shown: end - offset,
            cap: input.section_limit,
            guidance: `${items.length - end} of ${items.length} items in ${section}${covering} remain. Re-call with section_offset:${end} (same section_limit${covering ? ' and residue' : ''}) for the next window.`,
          });
          ctx.enrich({ nextOffset: end });
        } else if (items.length > 0 && offset >= items.length) {
          notices.push(
            `section_offset ${offset} is past the end of ${section}, which holds ${items.length} item(s)${covering} — page with section_offset below ${items.length}${covering ? ', keeping residue' : ''}.`,
          );
        }
        sendNotices();
        return {
          kind: 'full' as const,
          succeeded: [projected as unknown as Entry],
          failed,
          window: { section, offset },
          ...residueOut,
        };
      }

      const sizeBytes = recordBytes(entry, input.residue);
      if (sizeBytes > INLINE_BUDGET_BYTES) {
        ctx.log.info('Entry exceeded the inline budget — returning its section outline', {
          sizeBytes,
        });
        const outlinedSections = Object.entries(entry)
          .map(([name, value]) => ({
            name,
            bytes: Buffer.byteLength(JSON.stringify(value), 'utf8'),
          }))
          .sort((a, b) => b.bytes - a.bytes);
        notices.push(
          `Re-call with accessions:["${entry.accession}"]${input.residue === undefined ? '' : `, residue:${input.residue},`} and sections:[...] to retrieve selected sections; use section_limit and section_offset for one list section.`,
        );
        sendNotices();
        return { kind: 'outline' as const, sections: outlinedSections, ...residueOut };
      }
      sendNotices();
      return { kind: 'full' as const, succeeded: [entry], failed, ...residueOut };
    }

    // Every other call is a full result: a record inlines when its one-accession result fits the
    // budget, else it is listed — the same measure, so a listed accession outlines when called alone.
    const inline: Entry[] = [];
    const outlinedEntries: { accession: string; bytes: number }[] = [];
    for (const record of succeeded) {
      const bytes = recordBytes(record);
      if (bytes > INLINE_BUDGET_BYTES) outlinedEntries.push({ accession: record.accession, bytes });
      else inline.push(record);
    }
    ctx.log.info('Entry batch returned', {
      inlined: inline.length,
      outlined: outlinedEntries.length,
      failed: failed.length,
      deferred: deferredAccessions.length,
    });
    if (outlinedEntries.length > 0) {
      notices.push(
        `${outlinedEntries.length} record(s) exceed ${INLINE_BUDGET_BYTES.toLocaleString('en-US')} bytes alone and are listed in outlinedEntries, not inlined — re-call each alone for its section outline: ${outlinedEntries.map((e) => `accessions:["${e.accession}"]`).join(', ')}.`,
      );
    }
    sendNotices();
    return {
      kind: 'full' as const,
      succeeded: inline,
      failed,
      ...(outlinedEntries.length > 0 ? { outlinedEntries } : {}),
      ...(deferredAccessions.length > 0 ? { deferredAccessions } : {}),
    };
  },

  format: formatEntryResult,
});

/**
 * Render every value returned by an entry call, including caller-selected section windows. Each
 * upstream string goes through `inlineText`, one value at a time, so it reads back as UniProt sent
 * it; identifiers and counts are written as they are.
 */
function formatEntryResult(result: {
  kind: 'full' | 'outline';
  succeeded?: z.infer<typeof EntrySchema>[];
  failed?: { accession: string; error: string }[];
  sections?: { name: string; bytes: number }[];
  outlinedEntries?: { accession: string; bytes: number }[];
  deferredAccessions?: string[];
  window?: { section: string; offset: number };
  residue?: number;
}): { type: 'text'; text: string }[] {
  const lines = [`**Result kind:** ${result.kind}`];
  // Qualifies each position-bearing section's heading when the residue input cut it.
  const covering = result.residue === undefined ? '' : ` covering residue ${result.residue}`;

  if (result.sections?.length) {
    // Outline arm: a single oversized record returned as a section listing.
    lines.push('Record too large — re-call with sections:[...] to pull only what you need.');
    if (covering) lines.push(`Position-bearing section sizes count only the rows${covering}.`);
    for (const s of result.sections) lines.push(`- **${s.name}** — ${s.bytes} bytes`);
  }
  if (result.outlinedEntries?.length)
    lines.push(
      `**Outlined entries** — over ${INLINE_BUDGET_BYTES.toLocaleString('en-US')} bytes alone, not inlined:`,
    );
  for (const e of result.outlinedEntries ?? [])
    lines.push(
      `- **${e.accession}** — ${e.bytes} bytes; re-call with accessions:["${e.accession}"].`,
    );
  // Accessions are ACCESSION_REGEX-checked (uppercase letters and digits), so the list needs no escaping.
  if (result.deferredAccessions?.length)
    lines.push(
      `**Deferred accessions** — ${result.deferredAccessions.length} not fetched, past the first ${FETCH_CAP} distinct; re-call with accessions:${JSON.stringify(result.deferredAccessions)}`,
    );
  const inWindow = (section: string) =>
    result.window?.section === section ? ' in this window' : '';
  for (const e of result.succeeded ?? []) {
    const name = e.proteinName ?? e.entryName;
    // A heading ends at a line break, so a multi-line name takes its own line under the accession.
    if (/[\n\r]/.test(name)) lines.push(`# ${e.accession}`, `**Name:** ${inlineText(name)}`);
    else lines.push(`# ${inlineText(name)} (${e.accession})`);
    lines.push(`**Entry:** ${inlineText(e.entryName)}`);
    lines.push(
      [
        e.reviewed ? 'Reviewed (Swiss-Prot)' : 'Unreviewed (TrEMBL)',
        `Score ${e.annotationScore}/5`,
        lengthLabel(e.length, e.sequenceFlags),
        inlineText(e.proteinExistence),
      ].join(' · '),
    );
    const { scientificName, commonName, mnemonic, taxonId } = e.organism;
    lines.push(
      `**Organism:** ${inlineText(scientificName)}${commonName ? ` (${inlineText(commonName)})` : ''}${mnemonic ? ` "${inlineText(mnemonic)}"` : ''} [taxon ${taxonId}]`,
    );
    if (e.genes.length) lines.push(`**Genes:** ${e.genes.map(inlineText).join(', ')}`);
    const version = versionParts(e.entryAudit);
    if (version.length) lines.push(`**Version:** ${version.join(' · ')}`);
    if (result.window) {
      const { section, offset } = result.window;
      const count = (e[section as keyof Entry] as unknown[] | undefined)?.length ?? 0;
      lines.push(
        count > 0
          ? `**Window:** \`${section}\` items ${offset + 1}–${offset + count} (section_offset ${offset})`
          : `**Window:** \`${section}\` — no items at section_offset ${offset}`,
      );
    }
    if (e.alternativeNames?.length)
      lines.push(`**Alternative names:** ${e.alternativeNames.map(inlineText).join('; ')}`);
    if (e.function?.length) {
      lines.push('**Function:**');
      for (const f of e.function)
        lines.push(
          `- ${moleculeLabel(f.molecule)}${inlineText(f.value)}${evidenceMark(f.evidence)}`,
        );
    }
    if (e.ecNumbers?.length)
      lines.push(`**EC numbers:** ${e.ecNumbers.map(inlineText).join(', ')}`);
    if (e.catalyticActivity?.length) {
      lines.push('**Catalytic activity:**');
      for (const r of e.catalyticActivity) {
        // One clause per physiological direction, each with the parts UniProt gives.
        const directions = (r.physiologicalDirections ?? [])
          .map(
            (d) =>
              `; physiological direction ${inlineText(d.direction)}${d.rheaId ? ` (${d.rheaId})` : ''}${evidenceMark(d.evidence)}`,
          )
          .join('');
        lines.push(
          `- ${moleculeLabel(r.molecule)}${inlineText(r.name)}${r.rheaId ? ` (${r.rheaId})` : ''}${r.ecNumber ? ` [EC ${inlineText(r.ecNumber)}]` : ''}${evidenceMark(r.evidence)}${directions}`,
        );
      }
    }
    if (e.cofactors?.length) {
      lines.push('**Cofactors:**');
      for (const c of e.cofactors)
        lines.push(
          `- ${moleculeLabel(c.molecule)}${inlineText(c.name)}${c.chebiId ? ` (${c.chebiId})` : ''}${evidenceMark(c.evidence)}`,
        );
    }
    if (e.biophysicochemical?.length) {
      lines.push('**Biophysicochemical properties:**');
      for (const b of e.biophysicochemical) lines.push(...biophysicochemicalLines(b));
    }
    if (e.sites?.length) {
      lines.push(`**Sites:** ${e.sites.length}${covering}${inWindow('sites')}`);
      for (const s of e.sites) {
        const ligand = s.ligand
          ? ` — ${inlineText(s.ligand.name)}${s.ligand.chebiId ? ` (${s.ligand.chebiId})` : ''}${s.ligand.label ? ` label ${inlineText(s.ligand.label)}` : ''}${s.ligand.note ? `, ${inlineText(s.ligand.note)}` : ''}`
          : '';
        const part = s.ligandPart
          ? `; part ${inlineText(s.ligandPart.name)}${s.ligandPart.chebiId ? ` (${s.ligandPart.chebiId})` : ''}`
          : '';
        lines.push(featureLine(s, '', `${ligand}${part}`));
      }
    }
    if (e.subcellularLocation?.length) {
      lines.push('**Subcellular location:**');
      for (const l of e.subcellularLocation) {
        const membrane = [l.topology, l.orientation]
          .flatMap((part) => (part ? [inlineText(part)] : []))
          .join('; ');
        lines.push(
          `- ${moleculeLabel(l.molecule)}${inlineText(l.location)}${membrane ? ` (${membrane})` : ''}${evidenceMark(l.evidence)}`,
        );
      }
    }
    if (e.topology?.length) {
      lines.push(`**Topology:**${covering}`);
      for (const f of e.topology) lines.push(featureLine(f));
    }
    if (e.disease?.length) {
      lines.push('**Disease:**');
      for (const d of e.disease)
        lines.push(
          `- ${inlineText(d.name)}${d.acronym ? ` (${inlineText(d.acronym)})` : ''}${d.omimId ? ` [OMIM:${d.omimId}]` : ''}${d.diseaseId ? ` [${d.diseaseId}]` : ''}${d.description ? `: ${inlineText(d.description)}` : ''}${d.note ? ` — ${inlineText(d.note)}` : ''}${evidenceMark(d.evidence)}`,
        );
    }
    if (e.variants?.length) {
      lines.push(
        `**Variants:** ${e.variants.length} natural variant(s)${covering}${inWindow('variants')}`,
      );
      for (const v of e.variants) lines.push(residueChangeLine(v));
    }
    if (e.mutagenesis?.length) {
      lines.push(`**Mutagenesis:** ${e.mutagenesis.length}${covering}${inWindow('mutagenesis')}`);
      for (const m of e.mutagenesis) lines.push(residueChangeLine(m));
    }
    if (e.ptms?.length) {
      lines.push(`**PTMs:** ${e.ptms.length}${covering}${inWindow('ptms')}`);
      for (const p of e.ptms) lines.push(featureLine(p, '@'));
    }
    if (e.processing?.length) {
      lines.push(`**Processing:**${covering}`);
      for (const f of e.processing) lines.push(featureLine(f));
    }
    if (e.domains?.length) {
      lines.push(`**Domains/regions:**${covering}`);
      for (const d of e.domains) lines.push(featureLine(d));
    }
    if (e.isoforms?.length)
      lines.push(
        `**Isoforms:** ${e.isoforms
          .map((i) => {
            const names = [
              i.name ? inlineText(i.name) : '',
              i.synonyms?.length ? `synonyms ${i.synonyms.map(inlineText).join(', ')}` : '',
            ]
              .filter(Boolean)
              .join('; ');
            return `${i.isoformId}${names ? ` (${names})` : ''}${i.sequenceStatus ? ` [${inlineText(i.sequenceStatus)}]` : ''}`;
          })
          .join(', ')}`,
      );
    if (e.comments?.length) {
      lines.push('**Comments:**');
      for (const c of e.comments)
        lines.push(
          `- ${inlineText(c.type)}${c.molecule ? ` (${inlineText(c.molecule)})` : ''}: ${inlineText(c.value)}${evidenceMark(c.evidence)}`,
        );
    }
    if (e.interactions?.length) {
      lines.push(
        `**Interactions:** ${e.interactions.length} partner(s)${inWindow('interactions')}`,
      );
      for (const i of e.interactions)
        lines.push(
          `- ${i.partner}${i.partnerChain ? ` [${i.partnerChain}]` : ''}${i.gene ? ` (${inlineText(i.gene)})` : ''}: ${i.experiments} experiment(s)${i.organismDiffer ? '; partner from another organism' : ''}${i.isoform ? `; for this entry's isoform ${i.isoform}` : ''}${i.chain ? `; for this entry's chain ${i.chain}` : ''}`,
        );
    }
    if (e.goTerms?.length)
      lines.push(
        `**GO:** ${e.goTerms.map((g) => `${g.id} [${inlineText(g.aspect)}] ${inlineText(g.term)}${g.evidenceType ? ` (${inlineText(g.evidenceType)})` : ''}`).join('; ')}`,
      );
    if (e.keywords?.length)
      lines.push(
        `**Keywords:** ${e.keywords.map((k) => `${inlineText(k.name)} (${k.id})${k.category ? ` — ${inlineText(k.category)}` : ''}`).join(', ')}`,
      );
    if (e.xrefs && Object.keys(e.xrefs).length) {
      lines.push('**Cross-references:**');
      for (const [db, ids] of Object.entries(e.xrefs))
        lines.push(
          `- ${markdown().inlineCode(db).build()}: ${ids.map((id) => markdown().inlineCode(id).build()).join(', ')}`,
        );
    }
    if (e.ensemblGenes?.length)
      lines.push(
        `**Ensembl genes:** ${e.ensemblGenes.map((id) => markdown().inlineCode(id).build()).join(', ')}`,
      );
    lines.push('');
  }
  if (result.failed?.length) {
    lines.push('### Not found');
    for (const f of result.failed) lines.push(`- **${f.accession}** — ${inlineText(f.error)}`);
  }
  return [{ type: 'text', text: lines.join('\n').trim() }];
}

/**
 * The entry audit's parts in reading order — "entry 316", "sequence 4", "annotation updated
 * 2026-11-04", "sequence updated 2009-11-24", "first public 1987-08-13" — each only when UniProt
 * sent it; empty when it sent none.
 */
function versionParts(audit: z.infer<typeof EntrySchema>['entryAudit']): string[] {
  return [
    audit?.entryVersion === undefined ? '' : `entry ${audit.entryVersion}`,
    audit?.sequenceVersion === undefined ? '' : `sequence ${audit.sequenceVersion}`,
    audit?.lastAnnotationUpdateDate
      ? `annotation updated ${inlineText(audit.lastAnnotationUpdateDate)}`
      : '',
    audit?.lastSequenceUpdateDate
      ? `sequence updated ${inlineText(audit.lastSequenceUpdateDate)}`
      : '',
    audit?.firstPublicDate ? `first public ${inlineText(audit.firstPublicDate)}` : '',
  ].filter(Boolean);
}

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
function inlineText(value: string): string {
  return escapeMarkdownInline(value).replace(TRAILING_REFERENCE, '\\&');
}

/**
 * A row's evidence as a trailing " (ECO:0000269|PubMed:1, ECO:0000250)", each string as
 * UniProt's notation gives it, or nothing when the row has none.
 */
function evidenceMark(evidence: string[] | undefined): string {
  return evidence?.length ? ` (${evidence.join(', ')})` : '';
}

/**
 * One biophysicochemical object as rows in UniProt's wording ("KM=9.3 mM for CO(2)",
 * "Abs(max)=280 nm"), each labelled with the object's molecule and closed by its own evidence.
 * UniProt writes one comment per molecule, so the label tells the objects apart.
 */
function biophysicochemicalLines(b: z.infer<typeof BiophysicochemicalSchema>): string[] {
  const rows: string[] = [];
  const row = (text: string, evidence: string[] | undefined) =>
    rows.push(`- ${moleculeLabel(b.molecule)}${text}${evidenceMark(evidence)}`);
  for (const k of b.michaelisConstants ?? [])
    row(`KM=${k.constant} ${inlineText(k.unit)} for ${inlineText(k.substrate)}`, k.evidence);
  for (const v of b.maximumVelocities ?? [])
    row(`Vmax=${v.velocity} ${inlineText(v.unit)} ${inlineText(v.enzyme)}`, v.evidence);
  for (const t of b.kineticsNote ?? []) row(`Kinetics note: ${inlineText(t.value)}`, t.evidence);
  for (const t of b.phDependence ?? []) row(`pH dependence: ${inlineText(t.value)}`, t.evidence);
  for (const t of b.temperatureDependence ?? [])
    row(`Temperature dependence: ${inlineText(t.value)}`, t.evidence);
  for (const t of b.redoxPotential ?? [])
    row(`Redox potential: ${inlineText(t.value)}`, t.evidence);
  if (b.absorption) {
    const { maxNm, approximate, evidence } = b.absorption;
    const max = `Abs(max)=${maxNm} nm${approximate ? ' (approximate)' : ''}`;
    row(maxNm === undefined ? 'Absorption' : `Absorption: ${max}`, evidence);
  }
  for (const t of b.absorptionNote ?? [])
    row(`Absorption note: ${inlineText(t.value)}`, t.evidence);
  return rows;
}

/**
 * A feature row: its type and span ("- Site 194", "- Transmembrane 646..668"), then its
 * id, description, and `detail` (a site's ligand and ligand part, already escaped), closed by
 * its evidence. PTM rows pass `marker` "@" ("- Disulfide bond @31..96").
 */
function featureLine(f: z.infer<typeof FeatureSchema>, marker = '', detail = ''): string {
  return `- ${inlineText(f.type)} ${marker}${locationSpan(f.location)}${f.featureId ? ` [${f.featureId}]` : ''}${f.description ? `: ${inlineText(f.description)}` : ''}${detail}${evidenceMark(f.evidence)}`;
}

/** A residue change — a natural variant or a mutagenesis row — with its cross-references, closed by its evidence. */
function residueChangeLine(v: z.infer<typeof VariantSchema>): string {
  return `- ${locationSpan(v.location)}${v.original && v.variation ? ` ${inlineText(v.original)}→${inlineText(v.variation)}` : ''}${v.featureId ? ` [${v.featureId}]` : ''}${v.description ? `: ${inlineText(v.description)}` : ''}${evidenceMark(v.evidence)}`;
}

/** The location modifiers UniProt's notation marks on the bound itself. */
const MARKED_MODIFIERS: ReadonlySet<string> = new Set(['OUTSIDE', 'UNSURE', 'UNKNOWN']);

/**
 * A feature location in UniProt's flat-file notation — the one span text every
 * feature-built section renders. Each bound is its 1-based residue (`start`,
 * `end`): `<n` / `>n` when its modifier is OUTSIDE (the feature begins before, or
 * runs past, the sequence shown), `?n` when UNSURE (approximate), bare `?` when
 * UNKNOWN (no position). The bounds join with `..`, and a span whose two bounds
 * read the same renders once (`144`, not `144..144`). `isoform` prefixes the span
 * when the positions are numbered on that isoform (`O00139-4:556`). A modifier
 * outside those three reads `?n` and is named after the span, so `content[]`
 * carries every value `structuredContent` does.
 */
function locationSpan(location: z.infer<typeof LocationSchema>): string {
  const { start, end, startModifier, endModifier, isoform } = location;
  const from = boundToken(start, startModifier, '<');
  const to = boundToken(end, endModifier, '>');
  const span = `${isoform ? `${isoform}:` : ''}${from === to ? from : `${from}..${to}`}`;
  const unmarked = [
    startModifier && !MARKED_MODIFIERS.has(startModifier)
      ? `start modifier ${inlineText(startModifier)}`
      : '',
    endModifier && !MARKED_MODIFIERS.has(endModifier)
      ? `end modifier ${inlineText(endModifier)}`
      : '',
  ].filter(Boolean);
  return unmarked.length ? `${span} (${unmarked.join(', ')})` : span;
}

/** One bound in UniProt's notation; `outside` is the marker an OUTSIDE bound takes on this side. */
function boundToken(
  position: number | undefined,
  modifier: string | undefined,
  outside: '<' | '>',
): string {
  if (position === undefined) return '?';
  if (modifier === undefined) return `${position}`;
  return `${modifier === 'OUTSIDE' ? outside : '?'}${position}`;
}
