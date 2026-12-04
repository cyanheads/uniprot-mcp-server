/**
 * @fileoverview The UniProt release each call reports (#62), at the service seam:
 *   the `X-UniProt-Release` / `X-UniProt-Release-Date` headers read off every
 *   request a call makes, through the real request layer onto a stubbed `fetch`;
 *   collected per call in first-seen order with duplicates collapsed, a non-2xx
 *   included; mirrored into the call's enrichment; and kept apart between
 *   concurrent calls on the one service instance a hosted server shares.
 * @module tests/services/uniprot-releases.test
 */

import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTaxonomy } from '@/mcp-server/tools/definitions/uniprot-get-taxonomy.tool.js';
import { uniprotReleasesField } from '@/services/uniprot/release-log.js';
import { initUniProtService, UniProtService } from '@/services/uniprot/uniprot-service.js';
import {
  activeRawEntry,
  contentText,
  INACTIVE_STUBS,
  requestedUrls,
  routeUpstream,
  upstreamResponse,
} from '../helpers.js';
import { RELEASE_2026_03, RELEASE_2026_04, released } from '../release-headers.js';

afterEach(() => vi.unstubAllGlobals());

const service = () => new UniProtService({} as never, {} as never);

const R04 = { release: '2026_04', date: '2026-11-04' };
const R03 = { release: '2026_03', date: '2026-09-17' };
const RELEASE_2026_02 = {
  'X-UniProt-Release': '2026_02',
  'X-UniProt-Release-Date': '25-June-2026',
} as const;
const R02 = { release: '2026_02', date: '2026-06-25' };

/** A taxonomy record as `/taxonomy/{id}` returns it. */
const taxonRow = (taxonId: number, scientificName: string) => ({
  taxonId,
  scientificName,
  rank: 'species',
  lineage: [],
});

describe('the release one response names', () => {
  /** Read taxon 9606 over a record response carrying `headers`, and return the call's context. */
  async function readWith(headers: Readonly<Record<string, string>>) {
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) =>
        url.pathname === '/taxonomy/9606'
          ? released(upstreamResponse(200, taxonRow(9606, 'Homo sapiens')), headers)
          : undefined,
      ),
    );
    const ctx = createMockContext();
    await service().getTaxonById(9606, ctx);
    return ctx;
  }

  it.each([
    ['both headers as UniProt sends them', RELEASE_2026_04, R04],
    [
      'lowercase header names',
      { 'x-uniprot-release': '2026_04', 'x-uniprot-release-date': '04-November-2026' },
      R04,
    ],
    [
      'a one-digit day and a lowercase month',
      { 'X-UniProt-Release': '2026_04', 'X-UniProt-Release-Date': '4-november-2026' },
      R04,
    ],
    [
      'a three-letter month',
      { 'X-UniProt-Release': '2026_04', 'X-UniProt-Release-Date': '04-Nov-2026' },
      R04,
    ],
    [
      'padding around both values',
      { 'X-UniProt-Release': '2026_04 ', 'X-UniProt-Release-Date': ' 04-November-2026' },
      R04,
    ],
    ['no date header', { 'X-UniProt-Release': '2026_04' }, { release: '2026_04' }],
    [
      'an ISO date, not the DD-Month-YYYY form',
      { 'X-UniProt-Release': '2026_04', 'X-UniProt-Release-Date': '2026-11-04' },
      { release: '2026_04' },
    ],
    [
      'an unknown month',
      { 'X-UniProt-Release': '2026_04', 'X-UniProt-Release-Date': '04-Novembre-2026' },
      { release: '2026_04' },
    ],
    [
      'a month cut to neither its name nor three letters',
      { 'X-UniProt-Release': '2026_04', 'X-UniProt-Release-Date': '04-Novem-2026' },
      { release: '2026_04' },
    ],
    [
      'a day the month does not have',
      { 'X-UniProt-Release': '2026_04', 'X-UniProt-Release-Date': '31-February-2026' },
      { release: '2026_04' },
    ],
    [
      'an empty date',
      { 'X-UniProt-Release': '2026_04', 'X-UniProt-Release-Date': '' },
      { release: '2026_04' },
    ],
  ])('reads %s', async (_case, headers, expected) => {
    const ctx = await readWith(headers);

    expect(uniprotReleasesField(ctx)).toEqual({ uniprotReleases: [expected] });
    expect(getEnrichment(ctx)).toEqual({ uniprotReleases: [expected] });
  });

  it.each([
    ['no release headers', {}],
    ['a date without a release', { 'X-UniProt-Release-Date': '04-November-2026' }],
    ['a blank release', { 'X-UniProt-Release': ' ', 'X-UniProt-Release-Date': '04-November-2026' }],
  ])('records nothing for %s', async (_case, headers) => {
    const ctx = await readWith(headers);

    expect(uniprotReleasesField(ctx)).toEqual({});
    expect(getEnrichment(ctx)).not.toHaveProperty('uniprotReleases');
  });
});

describe('the releases one call’s requests name', () => {
  it('keeps two releases in the order first seen: a taxonomy name lookup’s candidate page, then the record', async () => {
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) => {
        if (url.pathname === '/taxonomy/search')
          return released(
            upstreamResponse(200, { results: [taxonRow(9606, 'Homo sapiens')] }),
            RELEASE_2026_03,
          );
        if (url.pathname === '/taxonomy/9606')
          return released(upstreamResponse(200, taxonRow(9606, 'Homo sapiens')));
        return;
      }),
    );
    const ctx = createMockContext();
    await service().getTaxonByName('Homo sapiens', ctx);

    expect(uniprotReleasesField(ctx)).toEqual({ uniprotReleases: [R03, R04] });
    expect(getEnrichment(ctx)).toEqual({ uniprotReleases: [R03, R04] });
  });

  it('collapses a release several responses name to its first sighting, past a response that names none', async () => {
    // Two candidate pages and the record: the second page carries no release headers.
    const fetchStub = routeUpstream((url) => {
      if (url.pathname === '/taxonomy/9606')
        return released(upstreamResponse(200, taxonRow(9606, 'Homo sapiens')));
      if (url.pathname !== '/taxonomy/search') return;
      if (url.searchParams.get('cursor') === 'page2')
        return upstreamResponse(200, {
          results: [taxonRow(63221, 'Homo sapiens neanderthalensis')],
        });
      const first = released(upstreamResponse(200, { results: [taxonRow(9606, 'Homo sapiens')] }));
      first.headers.set(
        'link',
        '<https://rest.uniprot.org/taxonomy/search?format=json&cursor=page2&size=500>; rel="next"',
      );
      return first;
    });
    vi.stubGlobal('fetch', fetchStub);
    const ctx = createMockContext();
    await service().getTaxonByName('Homo sapiens', ctx);

    expect(requestedUrls(fetchStub).map((u) => u.pathname)).toEqual([
      '/taxonomy/search',
      '/taxonomy/search',
      '/taxonomy/9606',
    ]);
    expect(uniprotReleasesField(ctx)).toEqual({ uniprotReleases: [R04] });
  });

  it('records a merged accession’s FASTA chain: the empty isoform search, the stub lookup, the target’s FASTA', async () => {
    const fetchStub = routeUpstream((url) => {
      if (url.pathname !== '/uniprotkb/search') return;
      const query = url.searchParams.get('query');
      if (url.searchParams.get('format') === 'json')
        return released(
          upstreamResponse(200, { results: [INACTIVE_STUBS.merged] }),
          RELEASE_2026_03,
        );
      if (query === 'accession:Q13140') return released(upstreamResponse(200, ''), RELEASE_2026_03);
      if (query === 'accession:P02768')
        return released(upstreamResponse(200, '>sp|P02768|ALBU_HUMAN Albumin\nMKWVTFISLL\n'));
      return;
    });
    vi.stubGlobal('fetch', fetchStub);
    const ctx = createMockContext();
    const result = await service().getFasta('Q13140', true, ctx);

    expect(result).toMatchObject({ accession: 'P02768', mergedFrom: 'Q13140' });
    expect(fetchStub).toHaveBeenCalledTimes(3);
    expect(uniprotReleasesField(ctx)).toEqual({ uniprotReleases: [R03, R04] });
  });

  it('records the release a finished job’s 303 status names, a non-2xx, between the submission and the results', async () => {
    const fetchStub = routeUpstream((url) => {
      if (url.pathname === '/idmapping/run')
        return released(Response.json({ jobId: 'job' }), RELEASE_2026_03);
      if (url.pathname === '/idmapping/status/job')
        return released(
          Response.json(
            { jobStatus: 'FINISHED' },
            {
              status: 303,
              headers: { location: 'https://rest.uniprot.org/idmapping/uniprotkb/results/job' },
            },
          ),
        );
      if (url.pathname === '/idmapping/uniprotkb/results/job')
        return released(
          Response.json({ results: [{ from: 'TP53', to: activeRawEntry('P04637', 'P53_HUMAN') }] }),
          RELEASE_2026_03,
        );
      return;
    });
    vi.stubGlobal('fetch', fetchStub);
    const ctx = createMockContext();
    const result = await service().mapIds(
      'Gene_Name',
      'UniProtKB-Swiss-Prot',
      ['TP53'],
      9606,
      100,
      ctx,
    );

    expect(result).toMatchObject({ status: 'finished', results: [{ from: 'TP53', to: 'P04637' }] });
    expect(requestedUrls(fetchStub).map((u) => u.pathname)).toEqual([
      '/idmapping/run',
      '/idmapping/status/job',
      '/idmapping/uniprotkb/results/job',
    ]);
    expect(uniprotReleasesField(ctx)).toEqual({ uniprotReleases: [R03, R04] });
  });

  it('records the releases of a refused identity read and a best-effort inactive re-read on a call that still succeeds', async () => {
    // Details name a UniProtKB target, UniProt refuses the identity read with a 400, the
    // generic page answers instead, and its obsoleteCount sends the inactive re-read.
    const fetchStub = routeUpstream((url) => {
      if (url.pathname === '/idmapping/details/job')
        return released(Response.json({ to: 'UniProtKB' }));
      if (url.pathname === '/idmapping/uniprotkb/results/job') {
        if (url.searchParams.get('fields') === 'accession')
          return released(
            Response.json({
              results: [{ from: 'x', to: INACTIVE_STUBS.deletedMappingTarget }],
              obsoleteCount: 1,
            }),
            RELEASE_2026_02,
          );
        return released(
          Response.json({ messages: ['Too many mapped IDs to enrich'] }, { status: 400 }),
          RELEASE_2026_03,
        );
      }
      if (url.pathname === '/idmapping/results/job')
        return released(
          Response.json({ results: [{ from: 'x', to: 'Q9ZZZ9' }], obsoleteCount: 1 }),
        );
      return;
    });
    vi.stubGlobal('fetch', fetchStub);
    const ctx = createMockContext();
    const result = await service().resumeMappingPage({ jobId: 'job', cursor: 'page2' }, 100, ctx);

    expect(result).toMatchObject({
      status: 'finished',
      identityUnavailable: 'identity_refused',
      results: [{ from: 'x', to: 'Q9ZZZ9', inactive: { reason: 'DELETED' } }],
    });
    expect(fetchStub).toHaveBeenCalledTimes(4);
    expect(uniprotReleasesField(ctx)).toEqual({ uniprotReleases: [R04, R03, R02] });
  });

  it('renders several releases, and one without a date, in the tool trailer', async () => {
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) => {
        if (url.pathname === '/taxonomy/search')
          return released(upstreamResponse(200, { results: [taxonRow(9606, 'Homo sapiens')] }), {
            'X-UniProt-Release': '2026_03',
          });
        if (url.pathname === '/taxonomy/9606')
          return released(upstreamResponse(200, taxonRow(9606, 'Homo sapiens')));
        return;
      }),
    );
    initUniProtService({} as never, {} as never);
    const result = await runToolContract(getTaxonomy, { name: 'Homo sapiens' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      uniprotReleases: [{ release: '2026_03' }, R04],
    });
    expect(contentText(result).split('\n')).toContain(
      '**UniProt releases:** 2026_03, 2026_04 (2026-11-04)',
    );
  });
});

describe('concurrent calls on one service instance', () => {
  /**
   * Taxon 1's response is held until taxon 2's call has read its own, so the two
   * calls' requests interleave on the shared service: 1 sent, 2 sent and answered,
   * then 1 answered.
   */
  function interleaved() {
    let answerFirst: () => void = () => {};
    const firstHeld = new Promise<void>((resolve) => {
      answerFirst = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = new URL(String(input));
        if (url.pathname === '/taxonomy/1') {
          await firstHeld;
          return released(upstreamResponse(200, taxonRow(1, 'root')), RELEASE_2026_03);
        }
        if (url.pathname === '/taxonomy/2')
          return released(upstreamResponse(200, taxonRow(2, 'Bacteria')));
        throw new Error(`Unmocked fetch in test: ${url}`);
      }),
    );
    return answerFirst;
  }

  it('keeps each call’s releases to the responses that call read', async () => {
    const answerFirst = interleaved();
    const shared = service();
    const [first, second] = [createMockContext(), createMockContext()];
    const pending = shared.getTaxonById(1, first);
    await shared.getTaxonById(2, second);
    answerFirst();
    await pending;

    expect(uniprotReleasesField(first)).toEqual({ uniprotReleases: [R03] });
    expect(uniprotReleasesField(second)).toEqual({ uniprotReleases: [R04] });
  });

  it('keeps two concurrent tool calls’ releases apart on both surfaces', async () => {
    const answerFirst = interleaved();
    initUniProtService({} as never, {} as never);
    const pending = runToolContract(getTaxonomy, { taxon_id: 1 });
    const second = await runToolContract(getTaxonomy, { taxon_id: 2 });
    answerFirst();
    const first = await pending;

    expect(first.structuredContent).toMatchObject({ uniprotReleases: [R03] });
    expect(contentText(first)).toContain('**UniProt release:** 2026_03 (2026-09-17)');
    expect(contentText(first)).not.toContain('2026_04');
    expect(second.structuredContent).toMatchObject({ uniprotReleases: [R04] });
    expect(contentText(second)).toContain('**UniProt release:** 2026_04 (2026-11-04)');
    expect(contentText(second)).not.toContain('2026_03');
  });
});

describe('a request the service retries', () => {
  afterEach(() => vi.useRealTimers());

  it('records the release a failed attempt’s response named, then the retry’s', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const fetchStub = routeUpstream((url) => {
      if (url.pathname !== '/taxonomy/9606') return;
      attempts++;
      return attempts === 1
        ? released(
            upstreamResponse(503, { messages: ['down'] }, 'Service Unavailable'),
            RELEASE_2026_03,
          )
        : released(upstreamResponse(200, taxonRow(9606, 'Homo sapiens')));
    });
    vi.stubGlobal('fetch', fetchStub);
    const ctx = createMockContext();
    const pending = service().getTaxonById(9606, ctx);
    // The first retry waits 1,000 ms ± 25% jitter.
    await vi.advanceTimersByTimeAsync(1_250);

    await expect(pending).resolves.toMatchObject({ taxonId: 9606 });
    expect(fetchStub).toHaveBeenCalledTimes(2);
    expect(uniprotReleasesField(ctx)).toEqual({ uniprotReleases: [R03, R04] });
  });
});

describe('a release value holding Markdown', () => {
  it('reads back unchanged from the trailer and raw in structuredContent', async () => {
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) =>
        url.pathname === '/taxonomy/9606'
          ? released(upstreamResponse(200, taxonRow(9606, 'Homo sapiens')), {
              'X-UniProt-Release': '_2026*04',
              'X-UniProt-Release-Date': '04-November-2026',
            })
          : undefined,
      ),
    );
    initUniProtService({} as never, {} as never);
    const result = await runToolContract(getTaxonomy, { taxon_id: 9606 });

    expect(result.structuredContent).toMatchObject({
      uniprotReleases: [{ release: '_2026*04', date: '2026-11-04' }],
    });
    expect(contentText(result).split('\n')).toContain(
      '**UniProt release:** \\_2026\\*04 (2026-11-04)',
    );
  });
});
