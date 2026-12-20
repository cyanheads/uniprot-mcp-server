/**
 * @fileoverview Tests for the uniprot://entry/{accession} resource — the happy
 *   path, param validation (malformed accession rejected at the edge), and the
 *   not_found contract: an accession absent from the batch result must surface as
 *   ctx.fail("not_found") (data.reason === 'not_found' + the accession in data),
 *   not a silent miss.
 * @module tests/resources/uniprot-entry.resource.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entry } from '@/services/uniprot/types.js';
import { ACCESSION_MESSAGE } from '@/services/uniprot/types.js';
import biophysicochemicalRows from '../fixtures/biophysicochemical.json' with { type: 'json' };
import entryAuditRows from '../fixtures/entry-audit.json' with { type: 'json' };
import evidenceForms from '../fixtures/evidence-forms.json' with { type: 'json' };
import featureEvidence from '../fixtures/feature-evidence.json' with { type: 'json' };
import p00533Mutagenesis from '../fixtures/p00533-mutagenesis.json' with { type: 'json' };
import p00533Sections from '../fixtures/p00533-sections.json' with { type: 'json' };
import p04637Sections from '../fixtures/p04637-sections.json' with { type: 'json' };
import p07477Default from '../fixtures/p07477-default.json' with { type: 'json' };
import directionRows from '../fixtures/physiological-directions.json' with { type: 'json' };
import qualifiedComments from '../fixtures/qualified-comments.json' with { type: 'json' };
import {
  activeRawEntry,
  expectMcpError,
  featureLocationRow,
  INACTIVE_MESSAGES,
  INACTIVE_STUBS,
  rejectUnmockedFetch,
  requestedUrls,
  required,
  routeUpstream,
  upstreamResponse,
} from '../helpers.js';
import { released } from '../release-headers.js';

const getEntriesMock = vi.fn();

vi.mock('@/services/uniprot/uniprot-service.js', () => ({
  getUniProtService: () => ({ getEntries: getEntriesMock }),
}));

const { entryResource } = await import(
  '@/mcp-server/resources/definitions/uniprot-entry.resource.js'
);

const p53: Entry = {
  accession: 'P04637',
  entryName: 'P53_HUMAN',
  proteinName: 'Cellular tumor antigen p53',
  genes: ['TP53'],
  organism: {
    scientificName: 'Homo sapiens',
    commonName: 'Human',
    taxonId: 9606,
    mnemonic: 'HUMAN',
  },
  length: 393,
  reviewed: true,
  annotationScore: 5,
  proteinExistence: '1: Evidence at protein level',
  function: [{ value: 'Acts as a tumor suppressor.' }],
};

/** The real service, for tests that drive an upstream response through its normalizer. */
const { UniProtService } = await vi.importActual<
  typeof import('@/services/uniprot/uniprot-service.js')
>('@/services/uniprot/uniprot-service.js');
const realService = new UniProtService({} as never, {} as never);

/** A service batch result holding only active entries. */
function batch(...entries: Entry[]) {
  return { entries, inactive: [] };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(rejectUnmockedFetch));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const paramsSchema = required(entryResource.params, 'entryResource.params');

describe('entryResource', () => {
  it('rejects a malformed accession at the param edge', () => {
    expect(() => paramsSchema.parse({ accession: 'lowercase' })).toThrow();
  });

  it('names the accession format and where to find one, not the compiled pattern', () => {
    const parsed = paramsSchema.safeParse({ accession: 'not-valid' });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => i.message)).toEqual([ACCESSION_MESSAGE]);
    expect(parsed.error?.message).not.toContain('must match pattern');
  });

  it('returns the full curated entry for an accession within the outline budget', async () => {
    getEntriesMock.mockResolvedValue(batch(p53));
    const ctx = createMockContext({ errors: entryResource.errors });
    const params = paramsSchema.parse({ accession: 'P04637' });

    const result = (await entryResource.handler(params, ctx)) as Record<string, unknown>;
    expect(getEntriesMock).toHaveBeenCalledWith(['P04637'], undefined, ctx);
    expect(result.accession).toBe('P04637');
    expect(result.entryName).toBe('P53_HUMAN');
    // A small entry is returned whole — no outline, full curated sections intact.
    expect(result.kind).toBeUndefined();
    expect(result.function).toEqual([{ value: 'Acts as a tumor suppressor.' }]);
  });

  it('outlines an annotation-heavy entry instead of injecting the full record', async () => {
    // P04637 serializes to ~420 KB live (both surfaces); a record over the outline budget must come
    // back as a bounded identity summary + section outline, not the whole payload.
    const heavyEntry: Entry = {
      ...p53,
      sequenceFlags: ['Fragment'],
      variants: Array.from({ length: 3000 }, (_, i) => ({
        description: `Natural variant number ${i} associated with a phenotype of interest`,
        location: { start: i + 1, end: i + 1 },
        original: 'A',
        variation: 'V',
        featureId: `VAR_${String(i).padStart(6, '0')}`,
      })),
    };
    getEntriesMock.mockResolvedValue(batch(heavyEntry));
    const ctx = createMockContext({ errors: entryResource.errors });
    const params = paramsSchema.parse({ accession: 'P04637' });

    const result = (await entryResource.handler(params, ctx)) as Record<string, unknown>;
    expect(result.kind).toBe('outline');
    // Identity summary is preserved so the outline names the protein it describes: every identity key.
    expect(result).toMatchObject({
      accession: 'P04637',
      entryName: 'P53_HUMAN',
      proteinName: 'Cellular tumor antigen p53',
      genes: ['TP53'],
      organism: {
        scientificName: 'Homo sapiens',
        commonName: 'Human',
        taxonId: 9606,
        mnemonic: 'HUMAN',
      },
      length: 393,
      sequenceFlags: ['Fragment'],
      reviewed: true,
      annotationScore: 5,
      proteinExistence: '1: Evidence at protein level',
    });
    // Section outline carries names + serialized byte sizes; the heavy section is listed.
    const sections = result.sections as Array<{ name: string; bytes: number }>;
    const variantsSection = sections.find((s) => s.name === 'variants');
    expect(variantsSection).toBeDefined();
    expect(variantsSection!.bytes).toBeGreaterThan(1000);
    // The full high-cardinality section is NOT inlined into the outline.
    expect(result.variants).toBeUndefined();
    // Re-call guidance routes to the tool, since the resource URI has no sections arg.
    expect(result.notice).toContain('uniprot_get_entry');
    expect(result.notice).toContain('sections');
  });

  it('throws ctx.fail("not_found") when the accession is absent from the batch result', async () => {
    // Well-formed accession, but UniProtKB returns no matching entry.
    getEntriesMock.mockResolvedValue(batch());
    const ctx = createMockContext({ errors: entryResource.errors });
    const params = paramsSchema.parse({ accession: 'Q99999' });

    const err = await expectMcpError(entryResource.handler(params, ctx));
    expect(err.code).toBe(JsonRpcErrorCode.NotFound);
    // The declared recovery hint is filled in by the framework's resource
    // handler, not by this throw site.
    expect(err.data).toMatchObject({ reason: 'not_found', accession: 'Q99999' });
  });

  it.each([
    ['merged', INACTIVE_STUBS.merged, INACTIVE_MESSAGES.merged],
    ['demerged', INACTIVE_STUBS.demerged, INACTIVE_MESSAGES.demerged],
    ['deleted', INACTIVE_STUBS.deleted, INACTIVE_MESSAGES.deleted],
  ])(
    'throws not_found naming the pointer for a %s accession instead of a hollow body',
    async (_type, stub, message) => {
      // Real service over a stubbed fetch answering the batch search with the inactive stub.
      const fetchStub = routeUpstream((url) =>
        url.pathname === '/uniprotkb/search'
          ? upstreamResponse(200, { results: [stub] })
          : undefined,
      );
      vi.stubGlobal('fetch', fetchStub);
      getEntriesMock.mockImplementation(realService.getEntries.bind(realService));
      const ctx = createMockContext({ errors: entryResource.errors });
      const params = paramsSchema.parse({ accession: stub.primaryAccession });

      const err = await expectMcpError(entryResource.handler(params, ctx));
      expect(err.code).toBe(JsonRpcErrorCode.NotFound);
      expect(err.message).toBe(message);
      expect(err.data).toMatchObject({ reason: 'not_found', accession: stub.primaryAccession });
      expect(fetchStub).toHaveBeenCalledTimes(1);
    },
  );

  it('throws not_found when the result holds only a different accession', async () => {
    // A mismatched record must not be returned for the requested accession.
    getEntriesMock.mockResolvedValue(batch(p53));
    const ctx = createMockContext({ errors: entryResource.errors });
    const params = paramsSchema.parse({ accession: 'P38398' });

    await expect(entryResource.handler(params, ctx)).rejects.toMatchObject({
      data: { reason: 'not_found', accession: 'P38398' },
    });
  });
});

describe('entryResource #35 sections (real service over captured rows)', () => {
  const p07477 = required(p07477Default.results[0], 'the P07477 fixture row');
  const p04637 = required(p04637Sections.results[0], 'the P04637 fixture row');
  const p00533 = required(p00533Sections.results[0], 'the P00533 fixture row');
  const mutagenesis = required(p00533Mutagenesis.results[0], 'the P00533 mutagenesis row').features;

  /** The sections #35 adds, every one a list. */
  const NEW_KEYS = [
    'alternativeNames',
    'ecNumbers',
    'sites',
    'topology',
    'processing',
    'mutagenesis',
    'comments',
    'interactions',
    'ensemblGenes',
  ];

  /** Answer the batch search with this raw row and read the resource through the real service. */
  async function read(row: object, accession: string) {
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) =>
        url.pathname === '/uniprotkb/search'
          ? upstreamResponse(200, { results: [row] })
          : undefined,
      ),
    );
    getEntriesMock.mockImplementation(realService.getEntries.bind(realService));
    const ctx = createMockContext({ errors: entryResource.errors });
    const result = await entryResource.handler(paramsSchema.parse({ accession }), ctx);
    return result as Record<string, unknown>;
  }

  it('returns P07477’s new sections in the record body', async () => {
    const result = await read(p07477, 'P07477');

    expect(result.kind).toBeUndefined();
    expect(result.ecNumbers).toEqual(['3.4.21.4']);
    expect(result.alternativeNames).toHaveLength(7);
    expect(result.sites).toHaveLength(8);
    expect((result.sites as unknown[])[3]).toEqual({
      type: 'Binding site',
      location: { start: 75, end: 75 },
      ligand: { name: 'Ca(2+)', chebiId: 'CHEBI:29108' },
    });
    expect((result.processing as { type: string }[]).map((f) => f.type)).toEqual([
      'Signal',
      'Propeptide',
      'Chain',
      'Chain',
      'Chain',
    ]);
    expect((result.comments as { type: string }[]).map((c) => c.type)).toEqual([
      'COFACTOR',
      'SUBUNIT',
      'PTM',
      'PTM',
    ]);
    expect(result.ensemblGenes).toEqual(['ENSG00000204983.15', 'ENSG00000274247.4']);
  });

  it('outlines an over-budget record, listing every new section with its byte size', async () => {
    // Synthetic variants carry the captured sections past the 24,000-byte outline budget.
    const padding = Array.from({ length: 30 }, (_, i) => ({
      type: 'Natural variant',
      location: {
        start: { value: i + 1, modifier: 'EXACT' },
        end: { value: i + 1, modifier: 'EXACT' },
      },
      description: `Synthetic variant ${i} that carries the record past the outline budget`,
      featureId: `VAR_9${String(i).padStart(5, '0')}`,
      alternativeSequence: { originalSequence: 'A', alternativeSequences: ['V'] },
    }));
    const row = {
      ...p07477,
      features: [
        ...p07477.features,
        ...p04637.features,
        ...p00533.features,
        ...mutagenesis,
        ...padding,
      ],
      comments: [...p07477.comments, ...p04637.comments, ...p00533.comments],
    };

    const result = await read(row, 'P07477');
    expect(result.kind).toBe('outline');
    const { entries } = await realService.getEntries(['P07477'], undefined, createMockContext());
    const record = entries[0] as unknown as Record<string, unknown>;
    const sections = result.sections as { name: string; bytes: number }[];
    for (const key of NEW_KEYS) {
      const value = record[key];
      expect(value).toBeDefined();
      expect(sections).toContainEqual({
        name: key,
        bytes: Buffer.byteLength(JSON.stringify(value), 'utf8'),
      });
      expect(result).not.toHaveProperty(key);
    }
  });
});

describe('entryResource feature locations (#46, real service over captured rows)', () => {
  /** Answer the batch search with one accession's captured rows and read the resource. */
  async function read(accession: 'O75339' | 'O00139') {
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) =>
        url.pathname === '/uniprotkb/search'
          ? upstreamResponse(200, { results: [featureLocationRow(accession)] })
          : undefined,
      ),
    );
    getEntriesMock.mockImplementation(realService.getEntries.bind(realService));
    const ctx = createMockContext({ errors: entryResource.errors });
    return (await entryResource.handler(paramsSchema.parse({ accession }), ctx)) as Entry;
  }

  it('returns a bound’s modifier and the isoform a position is numbered on, as the tool does', async () => {
    const cilp1 = await read('O75339');
    expect(cilp1.processing?.map((f) => f.location)).toStrictEqual([
      { start: 1, end: 21 },
      { start: 22, end: 724, endModifier: 'UNSURE' },
      { start: 725, end: 1184, startModifier: 'UNSURE' },
    ]);
    const kif2a = await read('O00139');
    expect(kif2a.ptms?.map((f) => f.location)).toStrictEqual([
      { start: 556, end: 556, isoform: 'O00139-4' },
      { start: 573, end: 573, isoform: 'O00139-4' },
    ]);
  });
});

describe('entryResource molecule, row evidence, and comment notes (#45, real service over captured rows)', () => {
  it('returns each row’s molecule and evidence, and the comment notes, from the shared normalizer', async () => {
    const p53Row = required(
      qualifiedComments.results.find((r) => r.primaryAccession === 'P04637'),
      'the P04637 fixture row',
    );
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) =>
        url.pathname === '/uniprotkb/search'
          ? upstreamResponse(200, { results: [p53Row] })
          : undefined,
      ),
    );
    getEntriesMock.mockImplementation(realService.getEntries.bind(realService));
    const ctx = createMockContext({ errors: entryResource.errors });

    const result = (await entryResource.handler(
      paramsSchema.parse({ accession: 'P04637' }),
      ctx,
    )) as Entry;

    expect(result.subcellularLocation).toHaveLength(19);
    expect(result.subcellularLocation?.[6]).toEqual({
      location: 'Nucleus',
      evidence: ['ECO:0000269|PubMed:23752197'],
      molecule: 'Isoform 1',
    });
    expect(result.cofactors?.[0]?.evidence).toHaveLength(7);
    expect(result.comments?.map((c) => c.type)).toEqual([
      'COFACTOR',
      ...Array(7).fill('SUBCELLULAR LOCATION'),
    ]);
    expect(result.isoforms?.[0]).toEqual({
      isoformId: 'P04637-1',
      name: '1',
      synonyms: ['p53', 'p53alpha'],
      sequenceStatus: 'Displayed',
    });
  });
});

describe('entryResource evidence in UniProt flat-file form (#51, real service over captured rows)', () => {
  it('returns each evidence as <code>|<source>:<id>, or the bare code, from the shared normalizer', async () => {
    const row = required(
      evidenceForms.results.find((r) => r.primaryAccession === 'F4JSH1'),
      'the F4JSH1 fixture row',
    );
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) =>
        url.pathname === '/uniprotkb/search'
          ? upstreamResponse(200, { results: [row] })
          : undefined,
      ),
    );
    getEntriesMock.mockImplementation(realService.getEntries.bind(realService));
    const ctx = createMockContext({ errors: entryResource.errors });

    const result = (await entryResource.handler(
      paramsSchema.parse({ accession: 'F4JSH1' }),
      ctx,
    )) as Entry;

    expect(result.function?.map((f) => f.evidence)).toEqual([
      ['ECO:0000250', 'ECO:0000269|Reference:Ref.1'],
    ]);
  });
});

describe('entryResource biophysicochemical properties (#47, real service over captured rows)', () => {
  it('fetches the five names in its default record and returns P00918’s section with its evidence', async () => {
    const row = required(
      biophysicochemicalRows.results.find((r) => r.primaryAccession === 'P00918'),
      'the P00918 fixture row',
    );
    const fetchStub = routeUpstream((url) =>
      url.pathname === '/uniprotkb/search' ? upstreamResponse(200, { results: [row] }) : undefined,
    );
    vi.stubGlobal('fetch', fetchStub);
    getEntriesMock.mockImplementation(realService.getEntries.bind(realService));
    const ctx = createMockContext({ errors: entryResource.errors });

    const result = (await entryResource.handler(
      paramsSchema.parse({ accession: 'P00918' }),
      ctx,
    )) as Entry;

    const fields = new URL(String(fetchStub.mock.calls[0]?.[0])).searchParams
      .get('fields')
      ?.split(',');
    expect(fields).toEqual(
      expect.arrayContaining([
        'kinetics',
        'ph_dependence',
        'temp_dependence',
        'redox_potential',
        'absorption',
      ]),
    );
    const [only] = result.biophysicochemical ?? [];
    expect(result.biophysicochemical).toHaveLength(1);
    expect(only?.michaelisConstants?.map((k) => `${k.constant} ${k.unit} ${k.substrate}`)).toEqual([
      '9.3 mM CO(2)',
      '11 mM CO(2)',
      '8.2 mM CO(2)',
      '82 mM H(2)CO(3)',
      '2.9 mM 4-nitrophenyl acetate',
    ]);
    expect(only?.michaelisConstants?.[0]?.evidence).toEqual([
      'ECO:0000269|PubMed:4994926',
      'ECO:0000269|PubMed:7761440',
    ]);
    expect(only?.phDependence).toEqual([
      {
        value: 'Optimum pH is 6-8.',
        evidence: [
          'ECO:0000269|PubMed:15667203',
          'ECO:0000269|PubMed:17330962',
          'ECO:0000269|PubMed:18942852',
          'ECO:0000269|PubMed:8262987',
          'ECO:0000269|PubMed:9398308',
        ],
      },
    ]);
  });
});

describe('entryResource default record (#34, real service)', () => {
  it('fetches the default entry projection, so a disulfide bond and the AlphaFoldDB id come back', async () => {
    const fetchStub = routeUpstream((url) =>
      url.pathname === '/uniprotkb/search'
        ? upstreamResponse(200, {
            results: [
              {
                entryType: 'UniProtKB reviewed (Swiss-Prot)',
                primaryAccession: 'P07477',
                uniProtkbId: 'TRY1_HUMAN',
                annotationScore: 5,
                proteinExistence: '1: Evidence at protein level',
                organism: { scientificName: 'Homo sapiens', commonName: 'Human', taxonId: 9606 },
                sequence: { length: 247 },
                features: [
                  {
                    type: 'Disulfide bond',
                    location: { start: { value: 30 }, end: { value: 160 } },
                    description: '',
                  },
                ],
                uniProtKBCrossReferences: [{ database: 'AlphaFoldDB', id: 'P07477' }],
              },
            ],
          })
        : undefined,
    );
    vi.stubGlobal('fetch', fetchStub);
    getEntriesMock.mockImplementation(realService.getEntries.bind(realService));
    const ctx = createMockContext({ errors: entryResource.errors });

    const result = (await entryResource.handler(
      paramsSchema.parse({ accession: 'P07477' }),
      ctx,
    )) as Entry;
    const fields = new URL(String(fetchStub.mock.calls[0]?.[0])).searchParams
      .get('fields')
      ?.split(',');
    expect(fields).toEqual(expect.arrayContaining(['ft_disulfid', 'xref_alphafolddb']));
    expect(fields).not.toContain('ft_mutagen');
    expect(fields).not.toContain('cc_interaction');
    expect(result.ptms).toEqual([{ type: 'Disulfide bond', location: { start: 30, end: 160 } }]);
    expect(result.xrefs).toEqual({ AlphaFoldDB: ['P07477'] });
  });
});

describe('entryResource accession normalization (#54, real service)', () => {
  it('reads a lowercase accession as its canonical form', async () => {
    const fetchStub = routeUpstream((url) =>
      url.pathname === '/uniprotkb/search'
        ? upstreamResponse(200, { results: [activeRawEntry('P04637', 'P53_HUMAN')] })
        : undefined,
    );
    vi.stubGlobal('fetch', fetchStub);
    getEntriesMock.mockImplementation(realService.getEntries.bind(realService));
    const ctx = createMockContext({ errors: entryResource.errors });

    // The framework hands the handler what the params schema parses the URI variable to.
    const result = (await entryResource.handler(
      paramsSchema.parse({ accession: 'p04637' }),
      ctx,
    )) as Entry;

    expect(requestedUrls(fetchStub).map((u) => u.searchParams.get('query'))).toEqual([
      'accession:(P04637)',
    ]);
    expect(result).toMatchObject({ accession: 'P04637', entryName: 'P53_HUMAN' });
  });

  it('still rejects a lowercase isoform-suffixed accession with the accession message', () => {
    const parsed = paramsSchema.safeParse({ accession: 'p04637-2' });
    expect(parsed.error?.issues.map((i) => i.message)).toEqual([ACCESSION_MESSAGE]);
  });
});

describe('entryResource physiological directions (#52, real service over captured rows)', () => {
  it('returns each reaction’s directions from the shared normalizer, and none where none is recorded', async () => {
    const row = required(
      directionRows.results.find((r) => r.primaryAccession === 'O14756'),
      'the O14756 fixture row',
    );
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) =>
        url.pathname === '/uniprotkb/search'
          ? upstreamResponse(200, { results: [row] })
          : undefined,
      ),
    );
    getEntriesMock.mockImplementation(realService.getEntries.bind(realService));
    const ctx = createMockContext({ errors: entryResource.errors });

    const result = (await entryResource.handler(
      paramsSchema.parse({ accession: 'O14756' }),
      ctx,
    )) as Entry;

    expect(result.catalyticActivity?.[2]?.physiologicalDirections).toStrictEqual([
      {
        direction: 'left-to-right',
        rheaId: 'RHEA:20382',
        evidence: ['ECO:0000269|PubMed:11360992'],
      },
      {
        direction: 'right-to-left',
        rheaId: 'RHEA:20383',
        evidence: ['ECO:0000269|PubMed:11360992'],
      },
    ]);
    expect(result.catalyticActivity?.[0]).not.toHaveProperty('physiologicalDirections');
  });
});

describe('entryResource evidence on feature, site, variant, and disease rows (#60, real service over captured rows)', () => {
  /** Read one accession through the real service, the batch search answering with its captured row. */
  async function read(accession: string) {
    const row = required(
      featureEvidence.results.find((r) => r.primaryAccession === accession),
      `the ${accession} fixture row`,
    );
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) =>
        url.pathname === '/uniprotkb/search'
          ? upstreamResponse(200, { results: [row] })
          : undefined,
      ),
    );
    getEntriesMock.mockImplementation(realService.getEntries.bind(realService));
    const ctx = createMockContext({ errors: entryResource.errors });
    return (await entryResource.handler(paramsSchema.parse({ accession }), ctx)) as Entry;
  }

  it('returns each row’s evidence from the shared normalizer, and none where UniProt attaches none', async () => {
    const p53 = await read('P04637');

    expect(p53.variants?.find((v) => v.featureId === 'VAR_005932')?.evidence).toEqual([
      'ECO:0000269|PubMed:16959974',
      'ECO:0000269|PubMed:17719541',
      'ECO:0000269|PubMed:1868473',
      'ECO:0000269|PubMed:20385133',
      'ECO:0000269|PubMed:27657329',
      'ECO:0000269|PubMed:7887414',
      'ECO:0000269|PubMed:8825920',
    ]);
    expect(p53.variants?.find((v) => v.featureId === 'VAR_005928')).not.toHaveProperty('evidence');
    expect(p53.domains?.find((d) => d.type === 'Region' && d.location.start === 100)).toEqual({
      type: 'Region',
      description: 'Interaction with HIPK1',
      location: { start: 100, end: 370 },
      evidence: ['ECO:0000250'],
    });
    expect(p53.processing?.[0]).not.toHaveProperty('evidence');
    expect(p53.disease?.map((d) => d.evidence?.length)).toEqual([undefined, 10, 1]);

    const cirop = await read('A0A1B0GTW7');
    expect(cirop.disease?.map((d) => d.evidence)).toEqual([['ECO:0000269|PubMed:34903892']]);

    const hba = await read('P69905');
    expect(hba.sites?.[0]).toMatchObject({
      ligandPart: { name: 'Fe', chebiId: 'CHEBI:18248' },
      evidence: ['ECO:0000255|PROSITE-ProRule:PRU00238'],
    });
  });
});

/**
 * The entry audit (#57) over `entry-audit.json`, rows rest.uniprot.org returned for the identity
 * and the five audit fields (release 2026_04, captured 2026-12-03).
 */
describe('entryResource entry audit (#57, real service over captured rows)', () => {
  const AUDIT_FIELDS = [
    'version',
    'sequence_version',
    'date_modified',
    'date_sequence_modified',
    'date_created',
  ];
  const row = (accession: string) =>
    required(
      entryAuditRows.results.find((r) => r.primaryAccession === accession),
      `the ${accession} fixture row`,
    );

  /** Read the resource for `accession`, the batch search answering with `raw`. */
  async function read(raw: object, accession: string) {
    const fetchStub = routeUpstream((url) =>
      url.pathname === '/uniprotkb/search' ? upstreamResponse(200, { results: [raw] }) : undefined,
    );
    vi.stubGlobal('fetch', fetchStub);
    getEntriesMock.mockImplementation(realService.getEntries.bind(realService));
    const ctx = createMockContext({ errors: entryResource.errors });
    const result = (await entryResource.handler(paramsSchema.parse({ accession }), ctx)) as Record<
      string,
      unknown
    >;
    const fields = requestedUrls(fetchStub)[0]?.searchParams.get('fields')?.split(',') ?? [];
    return { result, fields };
  }

  it('preserves Missing on an inline variant without requesting mutagenesis (#71)', async () => {
    const { result, fields } = await read(
      {
        ...activeRawEntry('P13569', 'CFTR_HUMAN', 1480),
        features: [
          {
            type: 'Natural variant',
            location: { start: { value: 508 }, end: { value: 508 } },
            featureId: 'VAR_000171',
            alternativeSequence: {},
          },
        ],
      },
      'P13569',
    );
    expect(fields).not.toContain('ft_mutagen');
    expect(result.variants).toEqual([
      { featureId: 'VAR_000171', location: { start: 508, end: 508 }, deletion: true },
    ]);
  });

  it('requests the audit fields and returns a small entry’s audit in its record', async () => {
    const { result, fields } = await read(row('P01308'), 'P01308');

    expect(fields.filter((f) => AUDIT_FIELDS.includes(f))).toEqual(AUDIT_FIELDS);
    expect(result.kind).toBeUndefined();
    expect(result.entryAudit).toEqual({
      entryVersion: 285,
      sequenceVersion: 1,
      lastAnnotationUpdateDate: '2026-11-04',
      lastSequenceUpdateDate: '1986-07-21',
      firstPublicDate: '1986-07-21',
    });
  });

  it('keeps the audit in an over-budget record’s identity summary', async () => {
    const heavy = {
      ...row('P04637'),
      features: Array.from({ length: 300 }, (_, i) => ({
        type: 'Natural variant',
        location: {
          start: { value: i + 1, modifier: 'EXACT' },
          end: { value: i + 1, modifier: 'EXACT' },
        },
        description: `Synthetic variant ${i} that carries the record past the outline budget`,
        featureId: `VAR_9${String(i).padStart(5, '0')}`,
        alternativeSequence: { originalSequence: 'A', alternativeSequences: ['V'] },
      })),
    };
    const { result } = await read(heavy, 'P04637');

    expect(result.kind).toBe('outline');
    expect(result.entryAudit).toEqual({
      entryVersion: 316,
      sequenceVersion: 4,
      lastAnnotationUpdateDate: '2026-11-04',
      lastSequenceUpdateDate: '2009-11-24',
      firstPublicDate: '1987-08-13',
    });
    expect(result).not.toHaveProperty('variants');
    expect(result).not.toHaveProperty('function');
  });
});

describe('entryResource UniProt release (#62, real service)', () => {
  /** A record carried past the outline budget by 300 synthetic natural variants. */
  const heavyRow = {
    ...activeRawEntry('P04637', 'P53_HUMAN'),
    features: Array.from({ length: 300 }, (_, i) => ({
      type: 'Natural variant',
      location: { start: { value: i + 1 }, end: { value: i + 1 } },
      description: `Synthetic variant ${i} that carries the record past the outline budget`,
      featureId: `VAR_9${String(i).padStart(5, '0')}`,
      alternativeSequence: { originalSequence: 'A', alternativeSequences: ['V'] },
    })),
  };

  /** Read the resource over a batch search answering `row`, with or without the release headers. */
  async function read(row: object, withRelease: boolean) {
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) => {
        if (url.pathname !== '/uniprotkb/search') return;
        const response = upstreamResponse(200, { results: [row] });
        return withRelease ? released(response) : response;
      }),
    );
    getEntriesMock.mockImplementation(realService.getEntries.bind(realService));
    const ctx = createMockContext({ errors: entryResource.errors });
    return (await entryResource.handler(
      paramsSchema.parse({ accession: 'P04637' }),
      ctx,
    )) as Record<string, unknown>;
  }

  it('adds the release the response named to the full record', async () => {
    const result = await read(activeRawEntry('P04637', 'P53_HUMAN'), true);

    expect(result.kind).toBeUndefined();
    expect(result.uniprotReleases).toEqual([{ release: '2026_04', date: '2026-11-04' }]);
  });

  it('adds the release to an over-budget record’s outline', async () => {
    const result = await read(heavyRow, true);

    expect(result.kind).toBe('outline');
    expect(result.uniprotReleases).toEqual([{ release: '2026_04', date: '2026-11-04' }]);
  });

  it('leaves the release out when the response names none', async () => {
    const result = await read(activeRawEntry('P04637', 'P53_HUMAN'), false);

    expect(result.accession).toBe('P04637');
    expect(result).not.toHaveProperty('uniprotReleases');
  });
});
