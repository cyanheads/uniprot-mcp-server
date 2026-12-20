/**
 * @fileoverview Tests for the uniprot_get_proteome tool — handler behavior with
 *   a stubbed UniProtService: the missing_identifier and not_found ctx.fail
 *   contracts (the not_found regression — the service's NotFound must reach the
 *   wire as data.reason === 'not_found', not a leaked raw HTTP throw), UPID vs
 *   taxon-id dispatch, the include_proteins pagination/truncation path, and
 *   format() rendering.
 * @module tests/tools/uniprot-get-proteome.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, notFound, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getServerConfig } from '@/config/server-config.js';
import { queryCursor } from '@/services/uniprot/query-cursor.js';
import type { Proteome, ProteomeProteinPage } from '@/services/uniprot/types.js';
import descendantProteomes from '../fixtures/descendant-proteomes.json' with { type: 'json' };
import {
  contentText,
  errorEnvelope,
  expectMcpError,
  INACTIVE_TAXA,
  RAW_ENTRIES,
  RAW_HUMAN_PROTEOME,
  RAW_PROTEOMES,
  RAW_SNIPPET_ROWS,
  rejectUnmockedFetch,
  requestedUrls,
  required,
  routeUpstream,
  UNIPROT_400_BODIES,
  upstreamRedirect,
  upstreamResponse,
} from '../helpers.js';
import { markupIn, readBack } from '../markdown-read-back.js';
import { expectReadsBackAsValues, MARKDOWN_SHAPED, placeholder } from '../markdown-shaped.js';
import { released } from '../release-headers.js';

const getProteomeMock = vi.fn();
const getProteomeProteinsMock = vi.fn();
const taxonStatusMock = vi.fn();

// Only the accessor is stubbed; the module's error predicates stay real.
vi.mock('@/services/uniprot/uniprot-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/uniprot/uniprot-service.js')>()),
  getUniProtService: () => ({
    getProteome: getProteomeMock,
    getProteomeProteins: getProteomeProteinsMock,
    taxonStatus: taxonStatusMock,
  }),
}));

const { getProteome } = await import('@/mcp-server/tools/definitions/uniprot-get-proteome.tool.js');

/** The real service, for tests that drive an upstream response through its sanitizer. */
const { UniProtService } = await vi.importActual<
  typeof import('@/services/uniprot/uniprot-service.js')
>('@/services/uniprot/uniprot-service.js');
const realService = new UniProtService({} as never, {} as never);

const humanProteome: Proteome = {
  upid: 'UP000005640',
  proteomeType: 'Reference proteome',
  organism: {
    scientificName: 'Homo sapiens',
    commonName: 'Human',
    taxonId: 9606,
    mnemonic: 'HUMAN',
  },
  proteinCount: 147506,
  busco: {
    complete: 13780,
    completeSingle: 13520,
    completeDuplicated: 260,
    fragmented: 40,
    missing: 60,
    total: 13880,
    lineageDb: 'primates_odb10',
    score: 99,
  },
  genomeAssembly: 'GCA_000001405.29',
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(rejectUnmockedFetch));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getProteome size cap (#41)', () => {
  const p53Hit = {
    accession: 'P04637',
    entryName: 'P53_HUMAN',
    geneNames: ['TP53'],
    organism: { scientificName: 'Homo sapiens', taxonId: 9606 },
    length: 393,
    reviewed: true,
    annotationScore: 5,
    proteinExistence: '1: Evidence at protein level',
  };
  /** The `size` property as `tools/list` advertises it. */
  const advertisedSize = () =>
    (
      z.toJSONSchema(getProteome.input, { io: 'input', target: 'draft-2020-12' }) as {
        properties: Record<string, Record<string, unknown>>;
      }
    ).properties.size as Record<string, unknown>;

  beforeEach(() => {
    getProteomeMock.mockResolvedValue(humanProteome);
    getProteomeProteinsMock.mockResolvedValue({
      proteins: [p53Hit],
      totalResults: 147506,
      cursor: 'NEXT_CURSOR',
    } satisfies ProteomeProteinPage);
  });

  afterEach(() => {
    getServerConfig().clampLimits = true;
  });

  it.each([501, 1e20])(
    'requests size %s as 500, its notice beside the truncation guidance on both surfaces',
    async (size) => {
      const result = await runToolContract(getProteome, {
        upid: 'UP000005640',
        include_proteins: true,
        size,
      });

      expect(result.isError).toBeFalsy();
      expect(getProteomeProteinsMock).toHaveBeenCalledWith(
        'UP000005640',
        expect.objectContaining({ size: 500 }),
        expect.anything(),
      );
      const out = result.structuredContent as { notice: string; cap: number; cursor: string };
      expect(out.notice).toContain(
        `size ${String(size)} is above UniProt's page maximum of 500, so this page was requested at size 500.`,
      );
      expect(out.notice).toContain('Walk the cursor for more');
      expect(out.cap).toBe(500);
      expect(contentText(result)).toContain(out.notice);
      expect(queryCursor.decode(out.cursor, 'uniprot_get_proteome', 'proteome:UP000005640')).toBe(
        'NEXT_CURSOR',
      );
    },
  );

  it('keeps the clamp notice beside "No proteins matched" on an empty last page, on both surfaces', async () => {
    getProteomeProteinsMock.mockResolvedValue({
      proteins: [],
      totalResults: 0,
    } satisfies ProteomeProteinPage);
    const result = await runToolContract(getProteome, {
      upid: 'UP000005640',
      include_proteins: true,
      size: 501,
    });

    expect(result.isError).toBeFalsy();
    const out = result.structuredContent as { notice: string; shown: number };
    expect(out.notice).toBe(
      "size 501 is above UniProt's page maximum of 500, so this page was requested at size 500. No proteins matched this proteome page.",
    );
    expect(out.shown).toBe(0);
    expect(out).not.toHaveProperty('cursor');
    expect(contentText(result)).toContain(out.notice);
  });

  it('sends size 500 as asked, with no clamp notice', async () => {
    const result = await runToolContract(getProteome, {
      upid: 'UP000005640',
      include_proteins: true,
      size: 500,
    });
    expect(getProteomeProteinsMock).toHaveBeenCalledWith(
      'UP000005640',
      expect.objectContaining({ size: 500 }),
      expect.anything(),
    );
    expect((result.structuredContent as { notice: string }).notice).not.toContain('page maximum');
  });

  it('leaves a size without include_proteins unclamped and unmentioned', async () => {
    const result = await runToolContract(getProteome, { upid: 'UP000005640', size: 501 });
    expect(result.isError).toBeFalsy();
    expect(getProteomeProteinsMock).not.toHaveBeenCalled();
    expect(result.structuredContent).not.toHaveProperty('notice');
  });

  it('rejects a fractional size as an integer mistake, before any request', async () => {
    const result = await runToolContract(getProteome, {
      upid: 'UP000005640',
      include_proteins: true,
      size: 1.5,
    });
    expect(errorEnvelope(result).data).toMatchObject({ reason: 'invalid_arguments' });
    expect(errorEnvelope(result).message).toContain('expected int');
    expect(getProteomeMock).not.toHaveBeenCalled();
  });

  it('advertises size as an integer with a minimum and no maximum', () => {
    expect(advertisedSize()).toMatchObject({ type: 'integer', minimum: 1 });
    expect(advertisedSize().maximum).toBeUndefined();
  });

  it('under UNIPROT_CLAMP_LIMITS=false advertises maximum 500 and rejects 501 before any request', async () => {
    getServerConfig().clampLimits = false;
    expect(advertisedSize()).toMatchObject({ type: 'integer', minimum: 1, maximum: 500 });
    const result = await runToolContract(getProteome, {
      upid: 'UP000005640',
      include_proteins: true,
      size: 501,
    });
    expect(errorEnvelope(result).data).toMatchObject({ reason: 'invalid_arguments' });
    expect(errorEnvelope(result).message).toContain('<=500');
    expect(getProteomeMock).not.toHaveBeenCalled();
  });
});

describe('getProteome function snippet (#36, real service)', () => {
  /** A first FUNCTION text of five evidence-tagged sentences, well past 400 characters. */
  const LONG_FUNCTION =
    'Multifunctional transcription factor that induces cell cycle arrest, DNA repair or apoptosis upon binding to its target DNA sequence (PubMed:11025664, PubMed:12524540, PubMed:12810724). Acts as a tumor suppressor in many tumor types; induces growth arrest or apoptosis depending on the physiological circumstances and cell type (PubMed:11025664). Involved in cell cycle regulation as a trans-activator that acts to negatively regulate cell division by controlling a set of genes required for this process (PubMed:15340061). One of the activated genes is an inhibitor of cyclin-dependent kinases (By similarity). Apoptosis induction seems to be mediated either by stimulation of BAX and FAS antigen expression, or by repression of Bcl-2 expression (PubMed:12524540).';
  /** Its first sentence, evidence stripped: 133 characters, where adding the second would run past 250. */
  const SNIPPET =
    'Multifunctional transcription factor that induces cell cycle arrest, DNA repair or apoptosis upon binding to its target DNA sequence.';

  it('bounds a long FUNCTION text on an include_proteins row on both surfaces, omitting it for a row without one', async () => {
    expect(LONG_FUNCTION.length).toBeGreaterThan(400);
    getProteomeMock.mockResolvedValue(humanProteome);
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) => {
        if (url.pathname !== '/uniprotkb/search') return;
        const p53 = {
          ...RAW_ENTRIES.p53,
          comments: [
            { commentType: 'FUNCTION', texts: [{ value: LONG_FUNCTION }] },
            ...RAW_ENTRIES.p53.comments,
          ],
        };
        const response = upstreamResponse(200, { results: [p53, RAW_ENTRIES.rhodopsin] });
        response.headers.set('x-total-results', '2');
        return response;
      }),
    );
    getProteomeProteinsMock.mockImplementation(realService.getProteomeProteins.bind(realService));

    const result = await runToolContract(getProteome, {
      upid: 'UP000005640',
      include_proteins: true,
    });

    expect(result.isError).toBeFalsy();
    const out = result.structuredContent as {
      proteins: { accession: string; functionSnippet?: string }[];
    };
    expect(out.proteins.map((hit) => hit.accession)).toEqual(['P04637', 'P08100']);
    expect(out.proteins[0]?.functionSnippet).toBe(SNIPPET);
    expect(out.proteins[1]).not.toHaveProperty('functionSnippet');
    const lines = contentText(result).split('\n');
    const p53At = lines.indexOf('- **P04637** (P53_HUMAN) Cellular tumor antigen p53 [TP53, P53]');
    expect(p53At).toBeGreaterThan(-1);
    // The snippet follows P04637's meta line; P08100, which has no FUNCTION, gets no snippet line.
    expect(lines.slice(p53At + 2, p53At + 4)).toEqual([
      `  ${SNIPPET}`,
      expect.stringMatching(/^- \*\*P08100\*\* /),
    ]);
    expect(lines.filter((line) => line.startsWith('  ') && !line.includes(' · '))).toEqual([
      `  ${SNIPPET}`,
    ]);
  });
});

describe('getProteome function snippet molecule (#45, real service)', () => {
  it("labels an include_proteins row's snippet with its FUNCTION comment's molecule on both surfaces, and an unqualified one not at all", async () => {
    getProteomeMock.mockResolvedValue(humanProteome);
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) =>
        url.pathname === '/uniprotkb/search'
          ? upstreamResponse(200, { results: [RAW_SNIPPET_ROWS.P01275, RAW_SNIPPET_ROWS.P04637] })
          : undefined,
      ),
    );
    getProteomeProteinsMock.mockImplementation(realService.getProteomeProteins.bind(realService));

    const result = await runToolContract(getProteome, {
      upid: 'UP000005640',
      include_proteins: true,
    });

    expect(result.isError).toBeFalsy();
    const out = result.structuredContent as {
      proteins: { accession: string; functionSnippetMolecule?: string }[];
    };
    expect(out.proteins.map((hit) => [hit.accession, hit.functionSnippetMolecule])).toEqual([
      ['P01275', 'Glucagon'],
      ['P04637', undefined],
    ]);
    expect(out.proteins[1]).not.toHaveProperty('functionSnippetMolecule');
    expect(
      contentText(result)
        .split('\n')
        .filter((line) => line.startsWith('  ') && !line.includes(' · ')),
    ).toEqual([
      '  Glucagon: Plays a key role in glucose metabolism and homeostasis. Regulates blood glucose by increasing gluconeogenesis and decreasing glycolysis. A counterregulatory hormone of insulin, raises plasma glucose levels in response to insulin-induced hypoglycemia.',
      '  Multifunctional transcription factor that induces cell cycle arrest, DNA repair or apoptosis upon binding to its target DNA sequence.',
    ]);
  });
});

describe('getProteome sequence flags (real service)', () => {
  it('qualifies a flagged include_proteins row’s length on both surfaces, and leaves an unflagged one bare', async () => {
    getProteomeMock.mockResolvedValue(humanProteome);
    // P01275 carries "Precursor" as rest.uniprot.org sent it (2026-11-23); P04637 carries no flag.
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) =>
        url.pathname === '/uniprotkb/search'
          ? upstreamResponse(200, { results: [RAW_SNIPPET_ROWS.P01275, RAW_SNIPPET_ROWS.P04637] })
          : undefined,
      ),
    );
    getProteomeProteinsMock.mockImplementation(realService.getProteomeProteins.bind(realService));

    const result = await runToolContract(getProteome, {
      upid: 'UP000005640',
      include_proteins: true,
    });

    expect(result.isError).toBeFalsy();
    const out = result.structuredContent as {
      proteins: { accession: string; sequenceFlags?: string[] }[];
    };
    expect(out.proteins.map((hit) => [hit.accession, hit.sequenceFlags])).toEqual([
      ['P01275', ['Precursor']],
      ['P04637', undefined],
    ]);
    expect(out.proteins[1]).not.toHaveProperty('sequenceFlags');
    expect(
      contentText(result)
        .split('\n')
        .filter((line) => line.includes(' · score ')),
    ).toEqual([
      '  reviewed · score 5/5 · 180 aa (Precursor) · 1: Evidence at protein level · Homo sapiens (Human) [taxon 9606]',
      '  reviewed · score 5/5 · 393 aa · 1: Evidence at protein level · Homo sapiens (Human) [taxon 9606]',
    ]);
  });
});

describe('getProteome', () => {
  it('preserves a padded filter in the query, echo and cursor binding', async () => {
    getProteomeMock.mockResolvedValue(humanProteome);
    const fetchStub = routeUpstream((url) => {
      if (url.pathname !== '/uniprotkb/search') return;
      const response = upstreamResponse(200, { results: [RAW_ENTRIES.p53] });
      response.headers.set('x-total-results', '2');
      if (!url.searchParams.has('cursor')) {
        response.headers.set(
          'link',
          '<https://rest.uniprot.org/uniprotkb/search?cursor=next>; rel="next"',
        );
      }
      return response;
    });
    vi.stubGlobal('fetch', fetchStub);
    getProteomeProteinsMock.mockImplementation(realService.getProteomeProteins.bind(realService));
    const input = {
      upid: 'UP000005640',
      include_proteins: true,
      query: '  reviewed:true  ',
      size: 1,
    };
    const first = await runToolContract(getProteome, input);
    const cursor = (first.structuredContent as { cursor: string }).cursor;
    expect(first.structuredContent).toMatchObject({ query: '  reviewed:true  ' });
    expect(contentText(first)).toContain(cursor);
    const next = await runToolContract(getProteome, { ...input, cursor });
    expect(next.isError).toBeFalsy();
    const changed = await runToolContract(getProteome, {
      ...input,
      query: 'reviewed:true',
      cursor,
    });
    expect(errorEnvelope(changed).data).toMatchObject({ reason: 'invalid_cursor' });
    expect(contentText(changed)).toContain('invalid_cursor');
    expect(
      requestedUrls(fetchStub).map(({ searchParams }) => [
        searchParams.get('query'),
        searchParams.get('cursor'),
      ]),
    ).toEqual([
      ['proteome:UP000005640 AND (  reviewed:true  )', null],
      ['proteome:UP000005640 AND (  reviewed:true  )', 'next'],
    ]);
  });

  it.each([undefined, '', '   ', '\t\n '])(
    'treats %j as absent for a listing and its continuation',
    async (query) => {
      getProteomeMock.mockResolvedValue(humanProteome);
      const fetchStub = routeUpstream((url) => {
        if (url.pathname !== '/uniprotkb/search') return;
        const response = upstreamResponse(200, { results: [] });
        response.headers.set('x-total-results', '0');
        return response;
      });
      vi.stubGlobal('fetch', fetchStub);
      getProteomeProteinsMock.mockImplementation(realService.getProteomeProteins.bind(realService));
      const input = { upid: 'UP000005640', include_proteins: true, query };
      const cursor = queryCursor.encode('next', 'uniprot_get_proteome', 'proteome:UP000005640');
      for (const args of [input, { ...input, cursor }]) {
        const result = await runToolContract(getProteome, args);
        expect(result.structuredContent).toMatchObject({
          proteins: [],
          notice: 'No proteins matched this proteome page.',
        });
        expect(result.structuredContent).not.toHaveProperty('query');
        expect(contentText(result)).toContain('No proteins matched this proteome page.');
        expect(contentText(result)).not.toContain('Query:');
      }
      expect(requestedUrls(fetchStub).map((url) => url.searchParams.get('query'))).toEqual([
        'proteome:UP000005640',
        'proteome:UP000005640',
      ]);
    },
  );

  it('echoes an empty protein filter and no-match notice on both surfaces', async () => {
    getProteomeMock.mockResolvedValue(humanProteome);
    getProteomeProteinsMock.mockResolvedValue({ proteins: [], totalResults: 0 });
    const result = await runToolContract(getProteome, {
      taxon_id: 9606,
      include_proteins: true,
      query: 'gene:ZZZNOTAGENE',
    });
    expect(result.structuredContent).toMatchObject({
      proteins: [],
      query: 'gene:ZZZNOTAGENE',
      notice: 'No proteins matched the filter "gene:ZZZNOTAGENE".',
    });
    expect(contentText(result)).toContain('gene:ZZZNOTAGENE');
    expect(contentText(result)).toContain('No proteins matched');
  });

  it('renders descendant UPID and taxon guidance with ambiguity recovery on both surfaces', async () => {
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) => {
        const exact = url.searchParams.get('query')?.includes('organism_id:');
        return upstreamResponse(200, {
          results: exact ? [] : [RAW_HUMAN_PROTEOME, { ...RAW_HUMAN_PROTEOME, id: 'UP000000002' }],
        });
      }),
    );
    getProteomeMock.mockImplementation(realService.getProteome.bind(realService));
    const result = await runToolContract(getProteome, { taxon_id: 9605 });
    expect(errorEnvelope(result).data).toMatchObject({ reason: 'ambiguous_proteome' });
    for (const surface of [errorEnvelope(result).message, contentText(result)]) {
      expect(surface).toContain('UP000005640');
      expect(surface).toContain('UP000000002');
      expect(surface).toContain('9606');
      expect(surface).toContain('Homo sapiens');
    }
    expect(contentText(result)).toContain('Recovery:');
  });
  it('continues across resolved identifier aliases and page sizes, rejecting another proteome or query before paging', async () => {
    getProteomeMock.mockResolvedValue(humanProteome);
    const fetchStub = routeUpstream((url) => {
      if (url.pathname !== '/uniprotkb/search') return;
      const response = upstreamResponse(200, { results: [RAW_ENTRIES.p53] });
      response.headers.set('x-total-results', '3');
      const position = url.searchParams.get('cursor');
      if (position !== 'third')
        response.headers.set(
          'link',
          `<https://rest.uniprot.org/uniprotkb/search?cursor=${position === 'second' ? 'third' : 'second'}>; rel="next"`,
        );
      return response;
    });
    vi.stubGlobal('fetch', fetchStub);
    getProteomeProteinsMock.mockImplementation(realService.getProteomeProteins.bind(realService));
    const first = await runToolContract(getProteome, {
      upid: 'UP000005640',
      include_proteins: true,
    });
    const cursor = (first.structuredContent as { cursor: string }).cursor;
    expect(contentText(first)).toContain(cursor);
    const second = await runToolContract(getProteome, {
      taxon_id: 9606,
      include_proteins: true,
      query: ' \t ',
      cursor,
      size: 2,
    });
    const secondCursor = (second.structuredContent as { cursor: string }).cursor;
    expect(contentText(second)).toContain(secondCursor);
    const third = await runToolContract(getProteome, {
      taxon_id: 9606,
      include_proteins: true,
      cursor: secondCursor,
      size: 3,
    });
    expect(third.isError).toBeFalsy();
    expect(third.structuredContent).not.toHaveProperty('cursor');
    expect(requestedUrls(fetchStub).map((url) => url.searchParams.get('cursor'))).toEqual([
      null,
      'second',
      'third',
    ]);
    getProteomeProteinsMock.mockClear();
    const changedQuery = await runToolContract(getProteome, {
      taxon_id: 9606,
      include_proteins: true,
      query: 'reviewed:true',
      cursor,
    });
    expect(errorEnvelope(changedQuery).data).toMatchObject({ reason: 'invalid_cursor' });
    getProteomeMock.mockResolvedValue({ ...humanProteome, upid: 'UP000000625' });
    const changedProteome = await runToolContract(getProteome, {
      upid: 'UP000000625',
      include_proteins: true,
      cursor,
    });
    expect(errorEnvelope(changedProteome).data).toMatchObject({ reason: 'invalid_cursor' });
    expect(getProteomeProteinsMock).not.toHaveBeenCalled();
  });
  it('throws missing_identifier when neither upid nor taxon_id is provided', async () => {
    const ctx = createMockContext({ errors: getProteome.errors });
    const input = getProteome.input.parse({});
    await expect(getProteome.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'missing_identifier' },
    });
    expect(getProteomeMock).not.toHaveBeenCalled();
  });

  it('treats an empty-string upid as absent (form-client payload)', async () => {
    const ctx = createMockContext({ errors: getProteome.errors });
    const input = getProteome.input.parse({ upid: '' });
    await expect(getProteome.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'missing_identifier' },
    });
    expect(getProteomeMock).not.toHaveBeenCalled();
  });

  it('throws conflicting_identifier when both upid and taxon_id are provided', async () => {
    // Contradictory identifiers must be rejected, not silently resolved down the upid
    // path (which would return the wrong proteome relative to the caller's intent).
    const ctx = createMockContext({ errors: getProteome.errors });
    const input = getProteome.input.parse({ upid: 'UP000005640', taxon_id: 10090 });
    await expect(getProteome.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'conflicting_identifier' },
    });
    expect(getProteomeMock).not.toHaveBeenCalled();
  });

  it('treats an empty-string upid alongside a taxon_id as non-conflicting', async () => {
    // A form client may submit upid:"" with a real taxon_id — that is the taxon_id
    // path, not a conflict.
    getProteomeMock.mockResolvedValue(humanProteome);
    const ctx = createMockContext({ errors: getProteome.errors });
    const input = getProteome.input.parse({ upid: '', taxon_id: 9606 });

    const result = await getProteome.handler(input, ctx);
    expect(getProteomeMock).toHaveBeenCalledWith({ taxonId: 9606 }, ctx);
    expect(result.proteome.upid).toBe('UP000005640');
  });

  it('routes the service NotFound through ctx.fail("not_found") with a clean typed error', async () => {
    getProteomeMock.mockRejectedValue(
      notFound('No reference proteome found for taxon 99999999.', { taxonId: 99999999 }),
    );
    // An active taxon keeps the default advice this test pins.
    taxonStatusMock.mockResolvedValue({ taxonId: 99999999, status: 'active' });
    const ctx = createMockContext({ errors: getProteome.errors });
    const input = getProteome.input.parse({ taxon_id: 99999999 });

    const err = await expectMcpError(getProteome.handler(input, ctx));
    expect(err.code).toBe(JsonRpcErrorCode.NotFound);
    expect(err.data).toMatchObject({ reason: 'not_found' });

    // Recovery guidance reaches the wire so the agent knows its next move — the
    // framework fills the declared hint onto the envelope.
    const result = await runToolContract(getProteome, { taxon_id: 99999999 });
    const envelope = (
      result.structuredContent as { error?: { data?: { recovery?: { hint?: string } } } }
    ).error;
    expect(envelope?.data?.recovery?.hint).toBe(
      'Check the UPID. For a taxon ID with no reference proteome, re-call with a parent taxon ID from its uniprot_get_taxonomy lineage to list the reference proteomes of related organisms.',
    );
  });

  it('returns metadata only when include_proteins is false (taxon-id dispatch)', async () => {
    getProteomeMock.mockResolvedValue(humanProteome);
    const ctx = createMockContext({ errors: getProteome.errors });
    const input = getProteome.input.parse({ taxon_id: 9606 });

    const result = await getProteome.handler(input, ctx);
    expect(getProteomeMock).toHaveBeenCalledWith({ taxonId: 9606 }, ctx);
    expect(result.proteome.upid).toBe('UP000005640');
    expect(result.proteins).toBeUndefined();
    expect(getProteomeProteinsMock).not.toHaveBeenCalled();
    expect(result).toEqual(expect.schemaMatching(getProteome.output));
  });

  it('dispatches by upid when given one', async () => {
    getProteomeMock.mockResolvedValue(humanProteome);
    const ctx = createMockContext({ errors: getProteome.errors });
    const input = getProteome.input.parse({ upid: 'UP000005640' });

    await getProteome.handler(input, ctx);
    expect(getProteomeMock).toHaveBeenCalledWith({ upid: 'UP000005640' }, ctx);
  });

  it('returns a capped protein page and discloses truncation when a cursor remains', async () => {
    getProteomeMock.mockResolvedValue(humanProteome);
    const page: ProteomeProteinPage = {
      proteins: [
        {
          accession: 'P04637',
          entryName: 'P53_HUMAN',
          geneNames: ['TP53'],
          organism: { scientificName: 'Homo sapiens', taxonId: 9606 },
          length: 393,
          reviewed: true,
          annotationScore: 5,
          proteinExistence: '1: Evidence at protein level',
        },
      ],
      totalResults: 147506,
      cursor: 'NEXT_CURSOR',
    };
    getProteomeProteinsMock.mockResolvedValue(page);
    const ctx = createMockContext({ errors: getProteome.errors });
    const input = getProteome.input.parse({ taxon_id: 9606, include_proteins: true, size: 1 });

    const result = await getProteome.handler(input, ctx);
    expect(getProteomeProteinsMock).toHaveBeenCalledWith(
      'UP000005640',
      expect.objectContaining({ size: 1 }),
      ctx,
    );
    expect(result.proteins).toHaveLength(1);
    // Truncation disclosure + forward cursor surfaced via enrichment, not a silent cap.
    expect(getEnrichment(ctx)).toMatchObject({
      truncated: true,
      cap: 1,
      shown: 1,
      totalProteinsMatched: 147506,
    });
    expect(
      queryCursor.decode(
        getEnrichment(ctx).cursor as string,
        'uniprot_get_proteome',
        'proteome:UP000005640',
      ),
    ).toBe('NEXT_CURSOR');
  });

  it('declares the truncation guidance so it reaches content[], not only the store', async () => {
    // Regression: ctx.enrich.truncated() writes a `notice` guidance string, but
    // unless `notice` is declared in the enrichment block the effective-output parse
    // strips it from both structuredContent and the content[] trailer — leaving
    // text-only clients with the cap but not how to page past it.
    getProteomeMock.mockResolvedValue(humanProteome);
    getProteomeProteinsMock.mockResolvedValue({
      proteins: [
        {
          accession: 'P04637',
          entryName: 'P53_HUMAN',
          geneNames: ['TP53'],
          organism: { scientificName: 'Homo sapiens', taxonId: 9606 },
          length: 393,
          reviewed: true,
          annotationScore: 5,
          proteinExistence: '1: Evidence at protein level',
        },
      ],
      totalResults: 147506,
      cursor: 'NEXT_CURSOR',
    } satisfies ProteomeProteinPage);
    const ctx = createMockContext({ errors: getProteome.errors });
    const input = getProteome.input.parse({ taxon_id: 9606, include_proteins: true, size: 1 });

    const result = await getProteome.handler(input, ctx);
    // The effective output the framework builds (output + enrichment) — what both
    // structuredContent and the content[] trailer are rendered from.
    const effective = getProteome.output
      .extend(required(getProteome.enrichment, 'getProteome.enrichment'))
      .parse({ ...result, ...getEnrichment(ctx) });
    expect(effective.notice).toBeDefined();
    expect(effective.notice).toContain('cursor');
  });

  it('does not disclose truncation on the last protein page', async () => {
    getProteomeMock.mockResolvedValue(humanProteome);
    getProteomeProteinsMock.mockResolvedValue({
      proteins: [
        {
          accession: 'P04637',
          entryName: 'P53_HUMAN',
          geneNames: ['TP53'],
          organism: { scientificName: 'Homo sapiens', taxonId: 9606 },
          length: 393,
          reviewed: true,
          annotationScore: 5,
          proteinExistence: '1: Evidence at protein level',
        },
      ],
      totalResults: 1,
    } satisfies ProteomeProteinPage);
    const ctx = createMockContext({ errors: getProteome.errors });
    const input = getProteome.input.parse({ taxon_id: 9606, include_proteins: true });

    await getProteome.handler(input, ctx);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBeUndefined();
    expect(enrichment.cursor).toBeUndefined();
    expect(enrichment.shown).toBe(1);
  });

  it('rejects a malformed upid with the UPID message, not the compiled pattern', async () => {
    const result = await runToolContract(getProteome, { upid: 'UP12345' } as never);
    const envelope = errorEnvelope(result);
    expect(envelope.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(envelope.data).toMatchObject({ reason: 'invalid_arguments' });
    const expected =
      'Must be a proteome UPID: "UP" followed by 9 digits, e.g. "UP000005640". Or pass taxon_id instead.';
    expect(envelope.message).toContain(expected);
    expect(contentText(result)).toContain(expected);
    expect(envelope.message).not.toContain('must match pattern');
    expect(getProteomeMock).not.toHaveBeenCalled();
  });

  it("a rejected query filter fails invalid_query with UniProt's message and a recovery hint", async () => {
    // Real service (sanitizer included) over a stubbed fetch answering UniProt's 400
    // to the proteome-scoped UniProtKB search.
    getProteomeMock.mockResolvedValue(humanProteome);
    const fetchStub = vi.fn((_input: string | URL | Request) =>
      Promise.resolve(upstreamResponse(400, UNIPROT_400_BODIES.badQueryField, 'Bad Request')),
    );
    vi.stubGlobal('fetch', fetchStub);
    getProteomeProteinsMock.mockImplementation(realService.getProteomeProteins.bind(realService));

    const result = await runToolContract(getProteome, {
      taxon_id: 9606,
      include_proteins: true,
      query: 'badfield:abc',
    });
    const envelope = errorEnvelope(result);
    expect(result.isError).toBe(true);
    expect(envelope.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(envelope.message).toBe(
      "UniProt rejected the request: 'badfield' is not a valid search field",
    );
    expect(envelope.data).toMatchObject({ reason: 'invalid_query' });
    const hint = (envelope.data?.recovery as { hint?: string } | undefined)?.hint;
    expect(hint).toContain('omit query');
    const text = contentText(result);
    expect(text).toContain(`Recovery: ${hint}`);
    expect(text).toContain('(reason invalid_query');
    expect(JSON.stringify(result)).not.toMatch(
      /rest\.uniprot\.org|Bad Request|"url"|responseBody|statusCode/,
    );
    const sent = new URL(String(fetchStub.mock.calls[0]?.[0]));
    expect(sent.searchParams.get('query')).toBe('proteome:UP000005640 AND (badfield:abc)');
  });

  it('rejects an unbalanced query filter as invalid_query before any UniProt request', async () => {
    // The filter is sent as "proteome:<upid> AND (<query>)": a stray ")" would close that
    // group early and leave the rest of the filter outside the proteome scope.
    getProteomeMock.mockResolvedValue(humanProteome);
    getProteomeProteinsMock.mockResolvedValue({ proteins: [], totalResults: 0 });
    const result = await runToolContract(getProteome, {
      taxon_id: 9606,
      include_proteins: true,
      query: 'reviewed:true) OR (gene:TP53',
    });
    const envelope = errorEnvelope(result);
    const message =
      'Unbalanced parentheses in query: the ")" at character 14 closes a group that was never opened.';
    expect(result.isError).toBe(true);
    expect(envelope.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(envelope.message).toBe(message);
    expect(envelope.data).toMatchObject({ reason: 'invalid_query' });
    const text = contentText(result);
    expect(text).toContain(message);
    expect(text).toContain('(reason invalid_query');
    expect(getProteomeMock).not.toHaveBeenCalled();
    expect(getProteomeProteinsMock).not.toHaveBeenCalled();
  });

  it('ignores an unbalanced query when include_proteins is false — the filter is unused', async () => {
    getProteomeMock.mockResolvedValue(humanProteome);
    const result = await runToolContract(getProteome, {
      taxon_id: 9606,
      query: 'reviewed:true) OR (gene:TP53',
    });
    expect(result.isError).toBeFalsy();
    expect(getProteomeProteinsMock).not.toHaveBeenCalled();
  });

  it('passes a balanced query with a quoted parenthesis through to the proteome search', async () => {
    getProteomeMock.mockResolvedValue(humanProteome);
    getProteomeProteinsMock.mockResolvedValue({ proteins: [], totalResults: 0 });
    const result = await runToolContract(getProteome, {
      taxon_id: 9606,
      include_proteins: true,
      query: 'protein_name:"p53 (tumor"',
    });
    expect(result.isError).toBeFalsy();
    expect(getProteomeProteinsMock).toHaveBeenCalledWith(
      'UP000005640',
      expect.objectContaining({ query: 'protein_name:"p53 (tumor"' }),
      expect.anything(),
    );
  });

  it.each([
    ['gene:TP53\\', 'proteome:UP000005640 AND (gene:TP53\\ )'],
    ['gene:TP53\\\\', 'proteome:UP000005640 AND (gene:TP53\\\\)'],
  ])(
    'sends a query filter %j so a trailing backslash cannot escape its group (real service)',
    async (query, sent) => {
      getProteomeMock.mockResolvedValue(humanProteome);
      const fetchStub = routeUpstream((url) =>
        url.pathname === '/uniprotkb/search' ? upstreamResponse(200, { results: [] }) : undefined,
      );
      vi.stubGlobal('fetch', fetchStub);
      getProteomeProteinsMock.mockImplementation(realService.getProteomeProteins.bind(realService));
      const result = await runToolContract(getProteome, {
        taxon_id: 9606,
        include_proteins: true,
        query,
      });
      expect(result.isError).toBeFalsy();
      expect(requestedUrls(fetchStub).map((u) => u.searchParams.get('query'))).toEqual([sent]);
    },
  );

  it('a protein cursor UniProt cannot continue from (its 500) fails invalid_cursor, not invalid_query', async () => {
    // Real service, retry included, so the backoff runs on fake timers.
    getProteomeMock.mockResolvedValue(humanProteome);
    const fetchStub = routeUpstream((url) =>
      url.pathname === '/uniprotkb/search'
        ? upstreamResponse(500, { messages: ['Internal server error'] }, 'Internal Server Error')
        : undefined,
    );
    vi.stubGlobal('fetch', fetchStub);
    getProteomeProteinsMock.mockImplementation(realService.getProteomeProteins.bind(realService));
    vi.useFakeTimers();
    try {
      const pending = runToolContract(getProteome, {
        taxon_id: 9606,
        include_proteins: true,
        query: 'reviewed:true',
        cursor: queryCursor.encode(
          'garbage',
          'uniprot_get_proteome',
          'proteome:UP000005640 AND (reviewed:true)',
        ),
      });
      await vi.runAllTimersAsync();
      const result = await pending;
      const envelope = errorEnvelope(result);
      expect(result.isError).toBe(true);
      expect(envelope.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(envelope.message).toContain('UniProt could not continue from the cursor');
      expect(envelope.data).toMatchObject({ reason: 'invalid_cursor' });
      const hint = (envelope.data?.recovery as { hint?: string } | undefined)?.hint;
      expect(hint).toContain('no cursor');
      const text = contentText(result);
      expect(text).toContain(`Recovery: ${hint}`);
      expect(text).toContain('(reason invalid_cursor');
      expect(requestedUrls(fetchStub)[0]?.searchParams.get('cursor')).toBe('garbage');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a non-400 failure listing proteins is not classified as invalid_query', async () => {
    getProteomeMock.mockResolvedValue(humanProteome);
    getProteomeProteinsMock.mockRejectedValue(
      serviceUnavailable('uniprot.search failed upstream (-32000).'),
    );
    const result = await runToolContract(getProteome, { taxon_id: 9606, include_proteins: true });
    const envelope = errorEnvelope(result);
    expect(envelope.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(envelope.data?.reason).toBeUndefined();
  });

  it('a non-404 failure fetching the proteome itself is not classified as not_found', async () => {
    getProteomeMock.mockRejectedValue(
      serviceUnavailable('uniprot.getProteome failed upstream (-32000).'),
    );
    const result = await runToolContract(getProteome, { taxon_id: 9606 });
    const envelope = errorEnvelope(result);
    expect(envelope.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(envelope.message).toBe('uniprot.getProteome failed upstream (-32000).');
    expect(envelope.data?.reason).toBeUndefined();
    expect(getProteomeProteinsMock).not.toHaveBeenCalled();
  });

  it('renders the proteome and each listed protein on content[] (real service, cursor walked forward)', async () => {
    /**
     * An unreviewed row as `/uniprotkb/search` returned it under the default
     * search projection (captured 2026-10-12): no genes, a function comment.
     */
    const tremblRow = {
      entryType: 'UniProtKB unreviewed (TrEMBL)',
      primaryAccession: 'A0A140VJC8',
      uniProtkbId: 'A0A140VJC8_HUMAN',
      annotationScore: 5.0,
      organism: {
        scientificName: 'Homo sapiens',
        commonName: 'Human',
        taxonId: 9606,
        evidences: [{ evidenceCode: 'ECO:0000313', source: 'EMBL', id: 'AEE60915.1' }],
      },
      proteinExistence: '2: Evidence at transcript level',
      proteinDescription: {
        recommendedName: {
          fullName: {
            evidences: [{ evidenceCode: 'ECO:0000256', source: 'RuleBase', id: 'RU367156' }],
            value: 'Amyloid-beta A4 protein',
          },
        },
      },
      comments: [
        {
          texts: [
            {
              evidences: [{ evidenceCode: 'ECO:0000256', source: 'RuleBase', id: 'RU367156' }],
              value:
                'Functions as a cell surface receptor and performs physiological functions on the surface of neurons relevant to neurite growth, neuronal adhesion and axonogenesis',
            },
          ],
          commentType: 'FUNCTION',
        },
      ],
      sequence: { length: 770 },
      extraAttributes: { uniParcId: 'UPI000002DB1C' },
    };
    const fetchStub = routeUpstream((url) => {
      if (url.pathname === '/proteomes/search') {
        return upstreamResponse(200, { results: [RAW_HUMAN_PROTEOME] });
      }
      if (url.pathname === '/uniprotkb/search') {
        const response = upstreamResponse(200, { results: [RAW_ENTRIES.p53, tremblRow] });
        response.headers.set('x-total-results', '20420');
        response.headers.set(
          'link',
          '<https://rest.uniprot.org/uniprotkb/search?query=x&cursor=cur-1&size=2>; rel="next"',
        );
        return response;
      }
      return;
    });
    vi.stubGlobal('fetch', fetchStub);
    getProteomeMock.mockImplementation(realService.getProteome.bind(realService));
    getProteomeProteinsMock.mockImplementation(realService.getProteomeProteins.bind(realService));

    const result = await runToolContract(getProteome, {
      taxon_id: 9606,
      include_proteins: true,
      size: 2,
      cursor: queryCursor.encode('cur-0', 'uniprot_get_proteome', 'proteome:UP000005640'),
    });

    expect(result.isError).toBeFalsy();
    const [proteomeUrl, proteinsUrl] = requestedUrls(fetchStub);
    expect(proteomeUrl?.searchParams.get('query')).toBe('(organism_id:9606) AND (reference:true)');
    expect(proteinsUrl?.searchParams.get('query')).toBe('proteome:UP000005640');
    expect(proteinsUrl?.searchParams.get('cursor')).toBe('cur-0');
    expect(proteinsUrl?.searchParams.get('size')).toBe('2');

    const text = contentText(result);
    expect(text.split('\n')).toEqual(
      expect.arrayContaining([
        '# Homo sapiens (Human) — UP000005640',
        '**Type:** Reference proteome · **Proteins:** 147520 · **Taxon:** 9606 (HUMAN)',
        '**Genome assembly:** GCA_000001405.29',
        '**BUSCO:** 99% complete (primates_odb10) — complete 13716 (single 5103, duplicated 8613), fragmented 5, missing 59 of 13780',
        '## Proteins (2 shown)',
        '- **P04637** (P53_HUMAN) Cellular tumor antigen p53 [TP53, P53]',
        '  reviewed · score 5/5 · 393 aa · 1: Evidence at protein level · Homo sapiens (Human) [taxon 9606]',
        '- **A0A140VJC8** (A0A140VJC8_HUMAN) Amyloid-beta A4 protein',
        '  unreviewed · score 5/5 · 770 aa · 2: Evidence at transcript level · Homo sapiens (Human) [taxon 9606]',
        '  Functions as a cell surface receptor and performs physiological functions on the surface of neurons relevant to neurite growth, neuronal adhesion and axonogenesis',
      ]),
    );
    // The page continues: the next cursor and the total ride the enrichment.
    const nextCursor = (result.structuredContent as { cursor: string }).cursor;
    expect(queryCursor.decode(nextCursor, 'uniprot_get_proteome', 'proteome:UP000005640')).toBe(
      'cur-1',
    );
    expect(text).toContain(nextCursor);
    expect(text).toContain('Showing 2 of 20420 proteins.');
  });

  it('format() renders proteome metadata and BUSCO completeness', () => {
    const blocks = getProteome.format!({ proteome: humanProteome });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain('UP000005640');
    expect(text).toContain('Homo sapiens');
    expect(text).toContain('147506');
    expect(text).toContain('GCA_000001405.29');
    expect(text).toContain('99% complete');
    expect(text).toContain('primates_odb10');
  });

  it('format() renders a sparse proteome (no BUSCO, no assembly) without fabricating sections', () => {
    const sparse: Proteome = {
      upid: 'UP000000001',
      proteomeType: 'Other proteome',
      organism: { scientificName: 'Unknown organism', taxonId: 1 },
      proteinCount: 0,
    };
    const blocks = getProteome.format!({ proteome: sparse });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain('UP000000001');
    expect(text).not.toContain('BUSCO');
    expect(text).not.toContain('Genome assembly');
    expect(text).not.toContain('**Genes:**');
    expect(text).not.toContain('proteins:**');
    expect(text).not.toContain('CPD');
    expect(text).not.toContain('undefined');
  });

  describe('gene count, protein statistics, CPD status, and exclusion reasons (#49, real service)', () => {
    /** One upid call through the real service, `/proteomes/search` answering with `raw`. */
    const callWith = (raw: { id: string }) => {
      vi.stubGlobal(
        'fetch',
        routeUpstream((url) =>
          url.pathname === '/proteomes/search'
            ? upstreamResponse(200, { results: [raw] })
            : undefined,
        ),
      );
      getProteomeMock.mockImplementation(realService.getProteome.bind(realService));
      return runToolContract(getProteome, { upid: raw.id });
    };
    const COUNT_KEYS = [
      'geneCount',
      'reviewedProteinCount',
      'unreviewedProteinCount',
      'isoformProteinCount',
      'cpdStatus',
      'exclusionReasons',
    ];
    const countsOf = (result: { structuredContent?: unknown }) =>
      Object.fromEntries(
        Object.entries((result.structuredContent as { proteome: object }).proteome).filter(
          ([key]) => COUNT_KEYS.includes(key),
        ),
      );
    /** The content[] lines that carry the #49 fields and the type, in render order. */
    const metadataLines = (result: { content: { type: string; text?: string }[] }) =>
      contentText(result)
        .split('\n')
        .filter((line) => /^\*\*(Type|Genes|Reviewed|CPD)/.test(line));

    it('renders the human reference proteome counts and CPD status on both surfaces', async () => {
      const result = await callWith(RAW_PROTEOMES.human);
      expect(result.isError).toBeFalsy();
      expect(countsOf(result)).toStrictEqual({
        geneCount: 20652,
        reviewedProteinCount: 20414,
        unreviewedProteinCount: 243472,
        isoformProteinCount: 22131,
        cpdStatus: 'Outlier (high value)',
      });
      expect(metadataLines(result)).toEqual([
        '**Type:** Reference proteome · **Proteins:** 263886 · **Taxon:** 9606 (HUMAN)',
        '**Genes:** 20652 · **Reviewed proteins:** 20414 · **Unreviewed proteins:** 243472 · **Additional isoforms:** 22131',
        '**CPD status:** Outlier (high value)',
      ]);
    });

    it("renders E. coli K-12's real 0 unreviewed count on both surfaces", async () => {
      const result = await callWith(RAW_PROTEOMES.ecoli);
      expect(countsOf(result)).toStrictEqual({
        geneCount: 4403,
        reviewedProteinCount: 4403,
        unreviewedProteinCount: 0,
        isoformProteinCount: 12,
        cpdStatus: 'Close to standard (low value)',
      });
      expect(metadataLines(result)).toEqual([
        '**Type:** Reference proteome · **Proteins:** 4403 · **Taxon:** 83333 (ECOLI)',
        '**Genes:** 4403 · **Reviewed proteins:** 4403 · **Unreviewed proteins:** 0 · **Additional isoforms:** 12',
        '**CPD status:** Close to standard (low value)',
      ]);
    });

    it("omits a non-reference proteome's placeholder zeros on both surfaces, keeping its CPD status", async () => {
      const result = await callWith(RAW_PROTEOMES.nonReference);
      expect(countsOf(result)).toStrictEqual({ cpdStatus: 'Close to standard (low value)' });
      expect(metadataLines(result)).toEqual([
        '**Type:** Non Reference proteome · **Proteins:** 4227 · **Taxon:** 83333 (ECOLI)',
        '**CPD status:** Close to standard (low value)',
      ]);
    });

    it("names an excluded proteome's exclusion reasons beside its type on both surfaces", async () => {
      const result = await callWith(RAW_PROTEOMES.excluded);
      expect(countsOf(result)).toStrictEqual({
        cpdStatus: 'Outlier (low value)',
        exclusionReasons: ['genome length too small'],
      });
      expect(metadataLines(result)).toEqual([
        '**Type:** Excluded (genome length too small) · **Proteins:** 3547 · **Taxon:** 1110693 (ECOLI)',
        '**CPD status:** Outlier (low value)',
      ]);
    });

    it('joins several exclusion reasons and renders a lone statistic without its siblings', () => {
      const text = contentText({
        content: getProteome.format!({
          proteome: {
            ...humanProteome,
            proteomeType: 'Excluded',
            exclusionReasons: ['contaminated', 'unverified source organism'],
            isoformProteinCount: 0,
          },
        }),
      });
      expect(text).toContain(
        '**Type:** Excluded (contaminated; unverified source organism) · **Proteins:** 147506',
      );
      expect(text).toContain('\n**Additional isoforms:** 0\n');
    });
  });
});

describe('getProteome taxon status on a taxon with no reference proteome (#56, real service)', () => {
  /**
   * Photobacterium profundum SS9's reference proteome as `/proteomes/search` returned it
   * for `(taxonomy_id:74109) AND (reference:true)` (release 2026_04, captured 2026-12-03),
   * cut to the fields the service reads. It sits on the strain node 298386, so the exact
   * `organism_id:74109` query finds nothing and the descendant query finds it alone.
   */
  const RAW_SS9_PROTEOME = {
    id: 'UP000000593',
    taxonomy: {
      scientificName: 'Photobacterium profundum (strain SS9)',
      taxonId: 298386,
      mnemonic: 'PHOPR',
    },
    proteomeType: 'Reference proteome',
    proteinCount: 5328,
    geneCount: 5328,
    proteomeStatistics: {
      reviewedProteinCount: 602,
      unreviewedProteinCount: 4726,
      isoformProteinCount: 0,
    },
    genomeAssembly: { assemblyId: 'GCA_000196255.1' },
    proteomeCompletenessReport: {
      buscoReport: {
        complete: 1413,
        completeSingle: 1407,
        completeDuplicated: 6,
        fragmented: 10,
        missing: 22,
        total: 1445,
        lineageDb: 'vibrionales_odb10 (2020-03-06)',
        score: 98,
      },
      cpdReport: { status: 'Outlier (high value)' },
    },
  };

  const DEFAULT_RECOVERY =
    'Check the UPID. For a taxon ID with no reference proteome, re-call with a parent taxon ID from its uniprot_get_taxonomy lineage to list the reference proteomes of related organisms.';

  /**
   * Answer every upstream request: a proteome search with `proteomes(query)`, a
   * `/taxonomy/…` path through `taxa`, and anything else with an empty 200.
   */
  function upstream(
    proteomes: (query: string) => object[],
    taxa: (url: URL) => Response | undefined,
  ) {
    const fetchStub = routeUpstream((url) => {
      if (url.pathname === '/proteomes/search') {
        return upstreamResponse(200, { results: proteomes(url.searchParams.get('query') ?? '') });
      }
      return taxa(url) ?? upstreamResponse(200, { results: [] });
    });
    vi.stubGlobal('fetch', fetchStub);
    getProteomeMock.mockImplementation(realService.getProteome.bind(realService));
    taxonStatusMock.mockImplementation((taxonId: number, ctx: never) =>
      realService.taxonStatus(taxonId, ctx),
    );
    return fetchStub;
  }

  /** Every request in order: a proteome search by its query, a taxonomy read by path and query. */
  const sent = (fetchStub: ReturnType<typeof routeUpstream>) =>
    requestedUrls(fetchStub).map((url) =>
      url.pathname === '/proteomes/search'
        ? `proteomes ${url.searchParams.get('query')}`
        : `${url.pathname}${url.search}`,
    );

  /** UniProt taxonomy as live: 12 merged into 74109, 74109 active. */
  const taxa = (url: URL) =>
    url.pathname === '/taxonomy/12'
      ? upstreamRedirect(INACTIVE_TAXA.mergedLocation, INACTIVE_TAXA.merged)
      : url.pathname === '/taxonomy/74109'
        ? upstreamResponse(200, INACTIVE_TAXA.successor)
        : undefined;

  /** No reference proteome on any taxon. */
  const none = () => [];

  it('still resolves taxon 74109 to UP000000593 through its strain, with no taxonomy request (characterization)', async () => {
    const fetchStub = upstream(
      (query) => (query.startsWith('(taxonomy_id:74109)') ? [RAW_SS9_PROTEOME] : []),
      taxa,
    );
    const result = await runToolContract(getProteome, { taxon_id: 74109 });

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { proteome: Proteome }).proteome).toMatchObject({
      upid: 'UP000000593',
      organism: { taxonId: 298386 },
    });
    expect(contentText(result)).toContain('# Photobacterium profundum (strain SS9) — UP000000593');
    expect(sent(fetchStub)).toEqual([
      'proteomes (organism_id:74109) AND (reference:true)',
      'proteomes (taxonomy_id:74109) AND (reference:true)',
    ]);
  });

  it('sends no taxonomy request when a UPID names no proteome (characterization)', async () => {
    const fetchStub = upstream(none, taxa);
    const result = await runToolContract(getProteome, { upid: 'UP000099999' });

    const envelope = errorEnvelope(result);
    expect(envelope.message).toBe('No proteome found for UPID UP000099999.');
    expect((envelope.data?.recovery as { hint?: string } | undefined)?.hint).toBe(DEFAULT_RECOVERY);
    expect(sent(fetchStub)).toEqual(['proteomes (upid:UP000099999)']);
  });

  it('keeps the message and recovery for an active taxon (characterization)', async () => {
    upstream(none, taxa);
    const result = await runToolContract(getProteome, { taxon_id: 74109 });

    const envelope = errorEnvelope(result);
    expect(envelope.code).toBe(JsonRpcErrorCode.NotFound);
    expect(envelope.data).toMatchObject({ reason: 'not_found' });
    expect(envelope.message).toBe('No reference proteome found for taxon 74109.');
    expect((envelope.data?.recovery as { hint?: string } | undefined)?.hint).toBe(DEFAULT_RECOVERY);
    const text = contentText(result);
    expect(text).toContain('No reference proteome found for taxon 74109.');
    expect(text).toContain(`Recovery: ${DEFAULT_RECOVERY}`);
  });

  it('names the merge in the message and the successor taxon_id in the recovery, on both surfaces', async () => {
    const fetchStub = upstream(none, taxa);
    const result = await runToolContract(getProteome, { taxon_id: 12 });

    const envelope = errorEnvelope(result);
    expect(envelope.code).toBe(JsonRpcErrorCode.NotFound);
    expect(envelope.data).toMatchObject({ reason: 'not_found' });
    expect(envelope.message).toBe(
      'No reference proteome found for taxon 12. Taxon 12 was merged into 74109. Retry with taxon_id 74109.',
    );
    expect((envelope.data?.recovery as { hint?: string } | undefined)?.hint).toBe(
      'Taxon 12 was merged into 74109. Retry with taxon_id 74109.',
    );
    const text = contentText(result);
    expect(text).toContain(envelope.message);
    // The message carries the hint whole, so content[] states the retry once.
    expect(text.split('Retry with taxon_id 74109.')).toHaveLength(2);
    expect(text).not.toContain(DEFAULT_RECOVERY);
    expect(sent(fetchStub)).toEqual([
      'proteomes (organism_id:12) AND (reference:true)',
      'proteomes (taxonomy_id:12) AND (reference:true)',
      '/taxonomy/12?format=json',
      '/taxonomy/74109?from=12',
    ]);
  });

  it('keeps the recovery and says the status was unchecked when the lookup fails', async () => {
    const fetchStub = upstream(none, (url) =>
      url.pathname === '/taxonomy/12' ? upstreamResponse(503, 'Service Unavailable') : undefined,
    );
    const result = await runToolContract(getProteome, { taxon_id: 12 });

    const envelope = errorEnvelope(result);
    expect(envelope.code).toBe(JsonRpcErrorCode.NotFound);
    expect(envelope.data).toMatchObject({ reason: 'not_found' });
    expect(envelope.message).toBe(
      'No reference proteome found for taxon 12. Whether taxon 12 is still active could not be checked.',
    );
    expect((envelope.data?.recovery as { hint?: string } | undefined)?.hint).toBe(DEFAULT_RECOVERY);
    const text = contentText(result);
    expect(text).toContain(envelope.message);
    expect(text).toContain(`Recovery: ${DEFAULT_RECOVERY}`);
    expect(sent(fetchStub)).toEqual([
      'proteomes (organism_id:12) AND (reference:true)',
      'proteomes (taxonomy_id:12) AND (reference:true)',
      '/taxonomy/12?format=json',
    ]);
  });
});

describe('getProteome descendant candidates (#58, real service)', () => {
  /**
   * The descendant reference proteomes `/proteomes/search` returned for
   * `(taxonomy_id:<T>) AND (reference:true)` on release 2026_04 (captured 2026-12-03), cut to
   * the fields the service reads: all 9 under Escherichia coli (562), both under Saccharomyces
   * cerevisiae (4932), and the first 25 of the 18,285 under Bacteria (2).
   */
  const SETS = descendantProteomes;

  type CandidateRow = {
    id: string;
    taxonomy: { taxonId: number; scientificName: string };
    proteinCount: number;
  };

  const identities = (rows: readonly CandidateRow[]) =>
    rows.map((row) => ({
      upid: row.id,
      taxonId: row.taxonomy.taxonId,
      scientificName: row.taxonomy.scientificName,
      proteinCount: row.proteinCount,
    }));

  const listed = (row: CandidateRow) =>
    `${row.id}: taxon ${row.taxonomy.taxonId}, ${row.taxonomy.scientificName}, ${row.proteinCount} proteins`;

  const CONTRACT_RECOVERY = 'Re-call with upid set to one of the candidates the message lists.';

  const narrow = (taxonId: number) =>
    `Narrow taxon_id to a lower rank (uniprot_get_taxonomy with include_children lists the taxa below taxon ${taxonId}), or re-call with a listed upid.`;

  /**
   * Answer the exact-taxon query with `exact`, the descendant query with the first `size` of
   * `rows` under `x-total-results` `header` (default `String(count)`; `null` omits it) and a next
   * link while `count` runs past the page, and `/taxonomy/74109` with the active record.
   */
  function upstream(
    rows: readonly object[],
    opts: { count?: number; header?: string | null; exact?: readonly object[] } = {},
  ) {
    const count = opts.count ?? rows.length;
    const header = opts.header === undefined ? String(count) : opts.header;
    const fetchStub = routeUpstream((url) => {
      if (url.pathname === '/taxonomy/74109') return upstreamResponse(200, INACTIVE_TAXA.successor);
      if (url.pathname !== '/proteomes/search') return;
      if (url.searchParams.get('query')?.startsWith('(organism_id:')) {
        const response = upstreamResponse(200, {
          results: (opts.exact ?? []).slice(0, Number(url.searchParams.get('size'))),
        });
        response.headers.set('x-total-results', String(opts.exact?.length ?? 0));
        return response;
      }
      const size = Number(url.searchParams.get('size'));
      const response = upstreamResponse(200, { results: rows.slice(0, size) });
      if (header !== null) response.headers.set('x-total-results', header);
      if (size < count) {
        response.headers.set(
          'link',
          `<https://rest.uniprot.org/proteomes/search?format=json&query=x&cursor=c2&size=${size}>; rel="next"`,
        );
      }
      return response;
    });
    vi.stubGlobal('fetch', fetchStub);
    getProteomeMock.mockImplementation(realService.getProteome.bind(realService));
    taxonStatusMock.mockImplementation((taxonId: number, ctx: never) =>
      realService.taxonStatus(taxonId, ctx),
    );
    return fetchStub;
  }

  /** Each request in order: a proteome search by its query, a taxonomy read by path and query. */
  const sent = (fetchStub: ReturnType<typeof routeUpstream>) =>
    requestedUrls(fetchStub).map((url) =>
      url.pathname === '/proteomes/search'
        ? `proteomes ${url.searchParams.get('query')}`
        : `${url.pathname}${url.search}`,
    );

  it('lists all 9 Escherichia coli candidates with their total on both surfaces, naming no URL', async () => {
    const fetchStub = upstream(SETS['562'].results);
    const result = await runToolContract(getProteome, { taxon_id: 562 });

    const envelope = errorEnvelope(result);
    expect(envelope.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(envelope.data).toEqual({
      reason: 'ambiguous_proteome',
      taxonId: 562,
      totalCandidates: 9,
      candidates: identities(SETS['562'].results),
      recovery: { hint: CONTRACT_RECOVERY },
    });
    const text = contentText(result);
    // content[] renders the message and the hint, never data: every candidate is in the text.
    for (const row of SETS['562'].results) expect(text).toContain(listed(row));
    expect(text).toContain('but 9 descendant reference proteomes do; choose an explicit upid: ');
    expect(text).toContain(`Recovery: ${CONTRACT_RECOVERY}`);
    expect(text).not.toMatch(/https?:|cursor|rest\.uniprot\.org|Narrow/);
    expect(sent(fetchStub)).toEqual([
      'proteomes (organism_id:562) AND (reference:true)',
      'proteomes (taxonomy_id:562) AND (reference:true)',
    ]);
    expect(requestedUrls(fetchStub)[1]?.searchParams.get('size')).toBe('25');
  });

  it('lists the first 25 of 18285 Bacteria candidates and recovers through a narrower taxon_id', async () => {
    upstream(SETS['2'].results, { count: 18285 });
    const result = await runToolContract(getProteome, { taxon_id: 2 });

    const envelope = errorEnvelope(result);
    expect(envelope.data).toEqual({
      reason: 'ambiguous_proteome',
      taxonId: 2,
      totalCandidates: 18285,
      candidates: identities(SETS['2'].results),
      recovery: { hint: narrow(2) },
    });
    const text = contentText(result);
    for (const row of SETS['2'].results) expect(text).toContain(listed(row));
    expect(text).toContain('but 18285 descendant reference proteomes do; the first 25: ');
    // The message carries the hint whole, so content[] states the narrowing once.
    expect(text.split(narrow(2))).toHaveLength(2);
    expect(text).not.toContain(CONTRACT_RECOVERY);
    expect(text).not.toMatch(/https?:|cursor|rest\.uniprot\.org/);
  });

  it('lists both Saccharomyces cerevisiae candidates and mentions no further candidates or pages', async () => {
    upstream(SETS['4932'].results);
    const result = await runToolContract(getProteome, { taxon_id: 4932 });

    const envelope = errorEnvelope(result);
    expect(envelope.message).toBe(
      'No exact reference proteome exists for taxon 4932, but 2 descendant reference proteomes do; choose an explicit upid: UP000002311: taxon 559292, Saccharomyces cerevisiae (strain ATCC 204508 / S288c), 6067 proteins; UP000008335: taxon 285006, Saccharomyces cerevisiae (strain RM11-1a), 5352 proteins.',
    );
    expect(envelope.data).toMatchObject({ totalCandidates: 2 });
    const text = contentText(result);
    expect(text).toContain(envelope.message);
    expect(text).not.toMatch(/at least|first \d|Narrow|page|https?:/);
  });

  it('reports no total when UniProt sends none and a next page follows', async () => {
    upstream(SETS['2'].results, { count: 18285, header: null });
    const result = await runToolContract(getProteome, { taxon_id: 2 });

    const envelope = errorEnvelope(result);
    expect(envelope.data).not.toHaveProperty('totalCandidates');
    expect(envelope.data?.candidates).toEqual(identities(SETS['2'].results));
    expect(contentText(result)).toContain(
      'but at least 26 descendant reference proteomes do; the first 25: ',
    );
    expect((envelope.data?.recovery as { hint?: string } | undefined)?.hint).toBe(narrow(2));
  });

  it.each(['exact', 'descendant'])(
    'keeps assembly details sparse for each %s match on both surfaces',
    async (kind) => {
      const taxonomy = { taxonId: 3702, scientificName: 'Arabidopsis thaliana' };
      const rows = [
        {
          id: 'UP000006548',
          taxonomy,
          proteinCount: 39144,
          genomeAssembly: { assemblyId: 'GCA_000001735.1' },
          modified: '2026-07-07',
        },
        { id: 'UP001984100', taxonomy, genomeAssembly: { assemblyId: 'GCA_978657495.1' } },
        { id: 'UP000000003', taxonomy, proteinCount: 0, modified: '2026-07-22' },
        { id: 'UP000000004', taxonomy, proteinCount: 1 },
      ];
      const exact = kind === 'exact';
      const fetchStub = exact ? upstream([], { exact: rows }) : upstream(rows);
      const result = await runToolContract(getProteome, {
        taxon_id: exact ? 3702 : 3701,
        include_proteins: true,
      });
      const error = errorEnvelope(result);
      expect(error.data?.candidates).toStrictEqual([
        {
          upid: 'UP000006548',
          ...taxonomy,
          proteinCount: 39144,
          genomeAssembly: 'GCA_000001735.1',
          modified: '2026-07-07',
        },
        { upid: 'UP001984100', ...taxonomy, genomeAssembly: 'GCA_978657495.1' },
        { upid: 'UP000000003', ...taxonomy, proteinCount: 0, modified: '2026-07-22' },
        { upid: 'UP000000004', ...taxonomy, proteinCount: 1 },
      ]);
      for (const text of [error.message, contentText(result)]) {
        expect(text).toContain(
          'UP000006548: taxon 3702, Arabidopsis thaliana, 39144 proteins, assembly GCA_000001735.1, modified 2026-07-07; UP001984100: taxon 3702, Arabidopsis thaliana, assembly GCA_978657495.1; UP000000003: taxon 3702, Arabidopsis thaliana, 0 proteins, modified 2026-07-22; UP000000004: taxon 3702, Arabidopsis thaliana, 1 protein.',
        );
      }
      expect(sent(fetchStub)).toHaveLength(exact ? 1 : 2);
      expect(getProteomeProteinsMock).not.toHaveBeenCalled();
    },
  );

  it('lists both exact matches and stops before requesting any proteins', async () => {
    const exact = ['UP000809102', 'UP000664991'].map((id) => ({
      id,
      proteomeType: 'Reference proteome',
      taxonomy: { taxonId: 9940, scientificName: 'Ovis aries' },
    }));
    const fetchStub = upstream([], { exact });
    const result = await runToolContract(getProteome, { taxon_id: 9940, include_proteins: true });
    expect(errorEnvelope(result).data).toEqual({
      reason: 'ambiguous_proteome',
      taxonId: 9940,
      totalCandidates: 2,
      candidates: [
        { upid: 'UP000809102', taxonId: 9940, scientificName: 'Ovis aries' },
        { upid: 'UP000664991', taxonId: 9940, scientificName: 'Ovis aries' },
      ],
      recovery: { hint: CONTRACT_RECOVERY },
    });
    const text = contentText(result);
    expect(text).toContain(
      'UP000809102: taxon 9940, Ovis aries; UP000664991: taxon 9940, Ovis aries.',
    );
    expect(text).toContain(`Recovery: ${CONTRACT_RECOVERY}`);
    expect(text).not.toMatch(/descendant|lower rank|Narrow/);
    expect(sent(fetchStub)).toEqual(['proteomes (organism_id:9940) AND (reference:true)']);
    expect(getProteomeProteinsMock).not.toHaveBeenCalled();
  });

  it('keeps an exact reference proteome ahead of descendants (characterization)', async () => {
    const fetchStub = upstream(SETS['562'].results, { exact: [RAW_HUMAN_PROTEOME] });
    const result = await runToolContract(getProteome, { taxon_id: 9606 });

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { proteome: Proteome }).proteome.upid).toBe('UP000005640');
    expect(sent(fetchStub)).toEqual(['proteomes (organism_id:9606) AND (reference:true)']);
  });

  it('resolves a total of 1 to that proteome (characterization)', async () => {
    upstream(SETS['562'].results.slice(0, 1));
    const result = await runToolContract(getProteome, { taxon_id: 562 });

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { proteome: Proteome }).proteome).toMatchObject({
      upid: 'UP000000625',
      organism: { taxonId: 83333 },
    });
    expect(contentText(result)).toContain('# Escherichia coli (strain K12) — UP000000625');
  });

  it('keeps not_found, and its taxon-status lookup, for a total of 0 (characterization)', async () => {
    const fetchStub = upstream([]);
    const result = await runToolContract(getProteome, { taxon_id: 74109 });

    const envelope = errorEnvelope(result);
    expect(envelope.code).toBe(JsonRpcErrorCode.NotFound);
    expect(envelope.data).toMatchObject({ reason: 'not_found' });
    expect(envelope.message).toBe('No reference proteome found for taxon 74109.');
    expect(sent(fetchStub)).toEqual([
      'proteomes (organism_id:74109) AND (reference:true)',
      'proteomes (taxonomy_id:74109) AND (reference:true)',
      '/taxonomy/74109?format=json',
    ]);
  });
});

/** Answer the proteome search with one record, with or without the release headers. */
function proteomeSearchReturns(record: object, withRelease = false) {
  vi.stubGlobal(
    'fetch',
    routeUpstream((url) => {
      if (url.pathname !== '/proteomes/search') return;
      const response = upstreamResponse(200, { results: [record] });
      return withRelease ? released(response) : response;
    }),
  );
  getProteomeMock.mockImplementation(realService.getProteome.bind(realService));
}

describe('getProteome last-modified date (#62, real service, through runToolContract)', () => {
  it('returns the date UniProt last modified the proteome, on both surfaces', async () => {
    // UP000005640 as rest.uniprot.org/proteomes/search returned it (release 2026_04, 2026-12-04).
    proteomeSearchReturns({ ...RAW_HUMAN_PROTEOME, modified: '2026-07-07' });
    const result = await runToolContract(getProteome, { upid: 'UP000005640' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ proteome: { modified: '2026-07-07' } });
    expect(contentText(result).split('\n')).toContain('**Modified:** 2026-07-07');
  });

  it('omits the date on both surfaces when UniProt sends none (characterization)', async () => {
    proteomeSearchReturns(RAW_HUMAN_PROTEOME);
    const result = await runToolContract(getProteome, { upid: 'UP000005640' });

    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { proteome: object }).proteome).not.toHaveProperty(
      'modified',
    );
    expect(contentText(result)).not.toContain('Modified');
  });
});

describe('getProteome UniProt release (#62, real service, through runToolContract)', () => {
  it('reports the release the proteome response named, on both surfaces', async () => {
    proteomeSearchReturns(RAW_HUMAN_PROTEOME, true);
    const result = await runToolContract(getProteome, { upid: 'UP000005640' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      uniprotReleases: [{ release: '2026_04', date: '2026-11-04' }],
    });
    expect(contentText(result)).toContain('**UniProt release:** 2026_04 (2026-11-04)');
  });

  it('leaves the release off both surfaces when the response names none', async () => {
    proteomeSearchReturns(RAW_HUMAN_PROTEOME);
    const result = await runToolContract(getProteome, { upid: 'UP000005640' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).not.toHaveProperty('uniprotReleases');
    expect(contentText(result)).not.toContain('UniProt release');
  });
});

/**
 * UniProt text renders as itself in content[] (#59): every upstream string of the
 * proteome and its protein rows is escaped where format() places it, identifiers stay
 * as written, and the caller's filter in the no-match notice renders as a code span
 * an agent can copy back. structuredContent keeps every value raw. The escaping rule
 * itself is tabled in protein-format.test.ts.
 */
describe('getProteome Markdown-shaped upstream text (#59, through runToolContract)', () => {
  /** A proteome whose every upstream string is `text(field)`; the UPID and taxon ID are identifiers. */
  const proteome = (text: (field: number) => string): Proteome => ({
    upid: 'UP000005640',
    proteomeType: text(0),
    exclusionReasons: [text(1), text(2)],
    organism: { scientificName: text(3), commonName: text(4), taxonId: 9606, mnemonic: text(5) },
    proteinCount: 2,
    cpdStatus: text(6),
    busco: {
      complete: 1,
      completeSingle: 1,
      completeDuplicated: 0,
      fragmented: 0,
      missing: 0,
      total: 1,
      lineageDb: text(7),
      score: 99,
    },
    genomeAssembly: text(8),
  });
  /** A protein row whose every upstream string is `text(field)`. */
  const protein = (text: (field: number) => string, accession: string) => ({
    accession,
    entryName: text(9),
    proteinName: text(10),
    geneNames: [text(11), text(12)],
    organism: { scientificName: text(13), commonName: text(14), taxonId: 9606 },
    length: 50,
    sequenceFlags: [text(15)],
    reviewed: false,
    annotationScore: 1,
    proteinExistence: text(16),
    functionSnippet: text(17),
    functionSnippetMolecule: text(18),
  });

  /** The proteome with a named protein row and one whose snippet starts its line (no name, no molecule). */
  async function render(text: (field: number) => string) {
    const {
      proteinName: _name,
      functionSnippetMolecule: _molecule,
      ...bare
    } = protein(text, 'P04637');
    getProteomeMock.mockResolvedValue(proteome(text));
    getProteomeProteinsMock.mockResolvedValue({
      proteins: [protein(text, 'A0A0B4J2F0'), bare],
      totalResults: 2,
    } satisfies ProteomeProteinPage);
    const result = await runToolContract(getProteome, {
      upid: 'UP000005640',
      include_proteins: true,
    });
    expect(result.isError).toBeFalsy();
    return result;
  }

  /** A no-match protein page for `query`. */
  async function noMatch(query: string) {
    getProteomeMock.mockResolvedValue(humanProteome);
    getProteomeProteinsMock.mockResolvedValue({ proteins: [], totalResults: 0 });
    const result = await runToolContract(getProteome, {
      upid: 'UP000005640',
      include_proteins: true,
      query,
    });
    expect(result.isError).toBeFalsy();
    return result;
  }

  it('renders an emphasis- or link-shaped organism name and exclusion reason as text (reproduction)', async () => {
    getProteomeMock.mockResolvedValue({
      ...humanProteome,
      proteomeType: 'Excluded',
      exclusionReasons: ['_contaminated_'],
      organism: { scientificName: '[Clostridium](n) *scindens*', taxonId: 29347 },
    });
    const result = await runToolContract(getProteome, { upid: 'UP000005640' });
    const text = contentText(result);

    expect(markupIn(text)).not.toContain('link_open');
    expect(markupIn(text)).not.toContain('em_open');
    expect(readBack(text)).toContain('[Clostridium](n) *scindens* — UP000005640');
    expect(readBack(text)).toContain('Type: Excluded (_contaminated_)');
  });

  it.each(MARKDOWN_SHAPED)('renders %j in every upstream field as text', async (value) => {
    const plain = contentText(await render(placeholder));
    const shapedResult = await render(() => value);
    const shaped = contentText(shapedResult);

    expectReadsBackAsValues(
      plain,
      shaped,
      new Map(Array.from({ length: 19 }, (_, field) => [placeholder(field), value])),
    );
    // Identifiers are interpolated as written.
    for (const id of ['UP000005640', '**A0A0B4J2F0**', '**P04637**', '[taxon 9606]']) {
      expect(shaped).toContain(id);
    }
    // structuredContent carries every value raw.
    const out = shapedResult.structuredContent as { proteome: Proteome; proteins: object[] };
    expect(out.proteome).toMatchObject({ proteomeType: value, exclusionReasons: [value, value] });
    expect(out.proteins[0]).toMatchObject({ proteinName: value, functionSnippet: value });
  });

  it.each(MARKDOWN_SHAPED)(
    'renders the filter %j in the no-match notice as a code span',
    async (value) => {
      const plain = contentText(await noMatch(placeholder(0)));
      const shapedResult = await noMatch(value);
      const shaped = contentText(shapedResult);

      expect((shapedResult.structuredContent as { notice?: string }).notice).toBe(
        `No proteins matched the filter "${value}".`,
      );
      // Two code spans: the query enrichment field and the filter inside the notice.
      expect(markupIn(shaped).filter((type) => type === 'code_inline')).toHaveLength(2);
      expectReadsBackAsValues(plain, shaped, new Map([[placeholder(0), value]]));
    },
  );

  it('escapes a filter holding a line break, which a code span cannot carry', async () => {
    const query = 'reviewed:true\n*AND* [a](b)';
    const result = await noMatch(query);
    const text = contentText(result);
    const notice = `No proteins matched the filter "${query}".`;

    expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
    const start = text.indexOf('\n> No proteins');
    const quote = text.slice(start, text.indexOf('\n\n', start));
    expect(markupIn(quote)).toEqual([]);
    expect(readBack(quote)).toBe(notice);
  });

  it('keeps an authored notice without a filter as written (characterization)', async () => {
    getProteomeMock.mockResolvedValue(humanProteome);
    getProteomeProteinsMock.mockResolvedValue({ proteins: [], totalResults: 0 });
    const result = await runToolContract(getProteome, {
      upid: 'UP000005640',
      include_proteins: true,
      size: 600,
    });

    expect(contentText(result)).toContain(
      "\n> size 600 is above UniProt's page maximum of 500, so this page was requested at size 500. No proteins matched this proteome page.",
    );
  });
});
