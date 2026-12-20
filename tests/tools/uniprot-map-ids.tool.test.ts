/**
 * @fileoverview Tests for the uniprot_map_ids tool. Two layers: missing-inputs
 *   validation and format() rendering of the finished/running result shapes;
 *   plus handler behavior with a stubbed UniProtService — the resume-ticket path
 *   (running + finished), the start path with unmapped-id enrichment, the
 *   budget-overflow "running" result variant (a poll-again signal, not an error),
 *   the unsupported_db_pair ctx.fail contract, and the empty-mappings notice.
 * @module tests/tools/uniprot-map-ids.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getServerConfig } from '@/config/server-config.js';
import {
  ID_MAPPING_FROM_DBS,
  ID_MAPPING_TO_DBS,
  type IdMappingResult,
} from '@/services/uniprot/types.js';
import idMappingFields from '../fixtures/idmapping-fields.json' with { type: 'json' };
import {
  contentText,
  errorEnvelope,
  expectMcpError,
  expectRejection,
  INACTIVE_MESSAGES,
  INACTIVE_STUBS,
  INACTIVE_TAXA,
  rejectUnmockedFetch,
  requestedUrls,
  required,
  routeUpstream,
  UNIPROT_400_BODIES,
  upstreamRedirect,
  upstreamResponse,
} from '../helpers.js';
import { markupIn, readBack } from '../markdown-read-back.js';
import {
  expectReadsBackAsValues,
  MARKDOWN_SHAPED,
  placeholder,
  tableRows,
} from '../markdown-shaped.js';
import { released } from '../release-headers.js';

const mapIdsMock = vi.fn();
const resumeMappingMock = vi.fn();
const resumeMappingPageMock = vi.fn();

vi.mock('@/services/uniprot/uniprot-service.js', () => ({
  getUniProtService: () => ({
    mapIds: mapIdsMock,
    resumeMapping: resumeMappingMock,
    resumeMappingPage: resumeMappingPageMock,
  }),
}));

const { mapIds } = await import('@/mcp-server/tools/definitions/uniprot-map-ids.tool.js');

/** The real service, for tests that drive an upstream response through its sanitizer. */
const { UniProtService } = await vi.importActual<
  typeof import('@/services/uniprot/uniprot-service.js')
>('@/services/uniprot/uniprot-service.js');
const realService = new UniProtService({} as never, {} as never);

beforeEach(() => {
  mapIdsMock.mockReset();
  resumeMappingMock.mockReset();
  resumeMappingPageMock.mockReset();
  vi.stubGlobal('fetch', vi.fn(rejectUnmockedFetch));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('mapIds validation', () => {
  it('translates a real continuation HTTP 400 into safe typed recovery', async () => {
    const fetchStub = routeUpstream((url) =>
      url.pathname === '/idmapping/details/Abc123'
        ? upstreamResponse(200, { to: 'PDB' })
        : url.pathname === '/idmapping/results/Abc123'
          ? upstreamResponse(400, { messages: ['For input string: decoded garbage'] })
          : undefined,
    );
    vi.stubGlobal('fetch', fetchStub);
    resumeMappingPageMock.mockImplementation(realService.resumeMappingPage.bind(realService));
    const result = await runToolContract(mapIds, {
      continuation: { jobId: 'Abc123', cursor: 'garbage' },
    });
    expect(errorEnvelope(result)).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      message: 'UniProt rejected the completed mapping page continuation.',
      data: {
        reason: 'invalid_continuation',
        recovery: {
          hint: 'Restart the mapping job and use each returned continuation before it expires.',
        },
      },
    });
    expect(contentText(result)).not.toContain('decoded garbage');
    expect(contentText(result)).toContain('Recovery:');
    expect(requestedUrls(fetchStub).map((url) => url.pathname)).toEqual([
      '/idmapping/details/Abc123',
      '/idmapping/results/Abc123',
    ]);
  });
  it('throws missing_inputs when neither a ticket nor from/to/ids is provided', async () => {
    const ctx = createMockContext({ errors: mapIds.errors });
    const input = mapIds.input.parse({});
    await expect(mapIds.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'missing_inputs' },
    });
    expect(mapIdsMock).not.toHaveBeenCalled();
  });

  it('throws missing_inputs when from_db/to_db are given but ids is empty', async () => {
    const ctx = createMockContext({ errors: mapIds.errors });
    const input = mapIds.input.parse({
      from_db: 'Gene_Name',
      to_db: 'UniProtKB-Swiss-Prot',
      ids: [],
    });
    await expect(mapIds.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'missing_inputs' },
    });
  });

  it('rejects an out-of-enum from_db at the schema edge', () => {
    expect(() =>
      mapIds.input.parse({ from_db: 'NotADatabase', to_db: 'UniProtKB', ids: ['TP53'] }),
    ).toThrow();
  });

  it('rejects UniProtKB_AC-ID as a target at input validation, with no service call', async () => {
    // UniProt answers 400 to to=UniProtKB_AC-ID for every source; it is a source only.
    const result = await runToolContract(mapIds, {
      from_db: 'Gene_Name',
      to_db: 'UniProtKB_AC-ID',
      ids: ['TP53'],
      tax_id: 9606,
    } as never);
    expect(errorEnvelope(result).data).toMatchObject({ reason: 'invalid_arguments' });
    expect(mapIdsMock).not.toHaveBeenCalled();
  });

  it('still accepts UniProtKB_AC-ID as a source and no surface offers it as a target', async () => {
    mapIdsMock.mockResolvedValue({
      status: 'finished',
      results: [{ from: 'P04637', to: 'P04637' }],
      failedIds: [],
    } satisfies IdMappingResult);
    const result = await runToolContract(mapIds, {
      from_db: 'UniProtKB_AC-ID',
      to_db: 'UniProtKB',
      ids: ['P04637'],
    });
    expect(result.isError).toBeFalsy();
    expect(mapIdsMock).toHaveBeenCalledWith(
      'UniProtKB_AC-ID',
      'UniProtKB',
      ['P04637'],
      undefined,
      100,
      expect.anything(),
    );
    // The descriptions name UniProtKB, not UniProtKB_AC-ID, as the TrEMBL-inclusive target.
    expect(mapIds.description).not.toMatch(/UniProtKB_AC-ID to include|\/ UniProtKB_AC-ID/);
    expect(mapIds.input.shape.to_db.description).not.toContain('UniProtKB_AC-ID');
  });

  it('rejects an empty completed-page continuation at the schema edge', () => {
    expect(() => mapIds.input.parse({ continuation: { jobId: 'job-123', cursor: '' } })).toThrow();
  });

  it('advertises continuation as an alternative to submission fields', () => {
    for (const field of ['from_db', 'to_db', 'ids'] as const) {
      expect(mapIds.input.shape[field].description).toContain('continuation');
    }
  });

  it('throws conflicting_inputs when running-job and completed-page resume inputs are mixed', async () => {
    const ctx = createMockContext({ errors: mapIds.errors });
    const input = mapIds.input.parse({
      ticket: 'job-123',
      continuation: { jobId: 'job-123', cursor: 'cursor-2' },
    });

    await expect(mapIds.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'conflicting_inputs' },
    });
    expect(resumeMappingMock).not.toHaveBeenCalled();
    expect(resumeMappingPageMock).not.toHaveBeenCalled();
  });
});

describe('mapIds start path', () => {
  it('returns finished mappings and enriches unmapped ids', async () => {
    mapIdsMock.mockResolvedValue({
      status: 'finished',
      results: [{ from: 'TP53', to: 'P04637' }],
      failedIds: ['NOSUCHGENE'],
    } satisfies IdMappingResult);
    const ctx = createMockContext({ errors: mapIds.errors });
    const input = mapIds.input.parse({
      from_db: 'Gene_Name',
      to_db: 'UniProtKB-Swiss-Prot',
      ids: ['TP53', 'NOSUCHGENE'],
      tax_id: 9606,
    });

    const result = await mapIds.handler(input, ctx);
    expect(mapIdsMock).toHaveBeenCalledWith(
      'Gene_Name',
      'UniProtKB-Swiss-Prot',
      ['TP53', 'NOSUCHGENE'],
      9606,
      100,
      ctx,
    );
    expect(result.status).toBe('finished');
    expect(result.results).toEqual([{ from: 'TP53', to: 'P04637' }]);
    // The unmapped input id is surfaced, not silently dropped.
    expect(getEnrichment(ctx)).toMatchObject({ mappedCount: 1, unmappedIds: ['NOSUCHGENE'] });
    expect(result).toEqual(expect.schemaMatching(mapIds.output));
  });

  it('declares unmapped ids/mapped count so they reach content[], not only the store', async () => {
    // Parity guard: the follow-up metadata must be declared in the enrichment block
    // (unmappedIds also carries an enrichmentTrailer renderer), or the effective-output
    // parse strips it from both structuredContent and the content[] trailer — leaving
    // text-only clients unaware which inputs failed to map.
    mapIdsMock.mockResolvedValue({
      status: 'finished',
      results: [{ from: 'TP53', to: 'P04637' }],
      failedIds: ['NOSUCHGENEUNIPROT'],
    } satisfies IdMappingResult);
    const ctx = createMockContext({ errors: mapIds.errors });
    const input = mapIds.input.parse({
      from_db: 'Gene_Name',
      to_db: 'UniProtKB-Swiss-Prot',
      ids: ['TP53', 'NOSUCHGENEUNIPROT'],
    });

    const result = await mapIds.handler(input, ctx);
    const effective = mapIds.output
      .extend(required(mapIds.enrichment, 'mapIds.enrichment'))
      .parse({ ...result, ...getEnrichment(ctx) });
    expect(effective.mappedCount).toBe(1);
    expect(effective.unmappedIds).toEqual(['NOSUCHGENEUNIPROT']);
  });

  it('uses upstream failedIds instead of subtracting normalized successful identifiers', async () => {
    mapIdsMock.mockResolvedValue({
      status: 'finished',
      results: [{ from: 'TP53', to: 'P04637' }],
      failedIds: ['ZZZNOTAREALGENE'],
    } satisfies IdMappingResult);
    const input = {
      from_db: 'Gene_Name' as const,
      to_db: 'UniProtKB-Swiss-Prot' as const,
      ids: ['tp53', 'Tp53', 'TP53', 'ZZZNOTAREALGENE'],
      tax_id: 9606,
    };

    const contract = await runToolContract(mapIds, input);
    expect(contract).toMatchObject({
      structuredContent: {
        status: 'finished',
        results: [{ from: 'TP53', to: 'P04637' }],
        mappedCount: 1,
        unmappedIds: ['ZZZNOTAREALGENE'],
      },
    });
    const text = contract.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n');
    expect(text).toContain('**Unmapped IDs:** ZZZNOTAREALGENE');
    expect(text).not.toMatch(/Unmapped IDs:.*(?:tp53|Tp53)/);
  });

  it('returns a completed-page continuation at the 500-row page cap', async () => {
    const results = Array.from({ length: 500 }, (_, index) => ({
      from: `GENE${index}`,
      to: `P${String(index).padStart(5, '0')}`,
    }));
    mapIdsMock.mockResolvedValue({
      status: 'finished',
      results,
      failedIds: [],
      continuation: { jobId: 'job-pages', cursor: 'cursor-2' },
    } satisfies IdMappingResult);

    const contract = await runToolContract(mapIds, {
      from_db: 'Gene_Name',
      to_db: 'UniProtKB-Swiss-Prot',
      ids: ['GENE0'],
    });
    expect(contract).toMatchObject({
      structuredContent: {
        status: 'finished',
        continuation: { jobId: 'job-pages', cursor: 'cursor-2' },
        mappedCount: 500,
      },
    });
    const text = contract.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n');
    expect(text).toContain('cursor-2');
    expect(text).toContain('job-pages');
  });

  it('returns a running ticket when the inline budget is exceeded (poll-again, not an error)', async () => {
    mapIdsMock.mockResolvedValue({
      status: 'running',
      ticket: 'job-123',
    } satisfies IdMappingResult);
    const ctx = createMockContext({ errors: mapIds.errors });
    const input = mapIds.input.parse({
      from_db: 'Gene_Name',
      to_db: 'UniProtKB',
      ids: ['TP53'],
    });

    const result = await mapIds.handler(input, ctx);
    expect(result.status).toBe('running');
    expect(result.ticket).toBe('job-123');
    expect(getEnrichment(ctx).notice).toContain('job-123');
  });

  it('emits a no-mappings notice when the job finishes empty', async () => {
    mapIdsMock.mockResolvedValue({
      status: 'finished',
      results: [],
      failedIds: ['NOSUCHGENE'],
    } satisfies IdMappingResult);
    const ctx = createMockContext({ errors: mapIds.errors });
    const input = mapIds.input.parse({
      from_db: 'Gene_Name',
      to_db: 'UniProtKB-Swiss-Prot',
      ids: ['NOSUCHGENE'],
    });

    const result = await mapIds.handler(input, ctx);
    expect(result.results).toEqual([]);
    expect(getEnrichment(ctx).notice).toContain('no mappings');
    expect(getEnrichment(ctx).unmappedIds).toEqual(['NOSUCHGENE']);
  });

  it('maps a typed unsupported pair from the service to its contract', async () => {
    mapIdsMock.mockRejectedValue(
      new McpError(JsonRpcErrorCode.ValidationError, 'UniProt rejected the database pair.', {
        reason: 'unsupported_db_pair',
      }),
    );
    const ctx = createMockContext({ errors: mapIds.errors });
    const input = mapIds.input.parse({
      from_db: 'PomBase',
      to_db: 'WormBase_Protein',
      ids: ['SPBC1234.05'],
    });

    const err = await expectMcpError(mapIds.handler(input, ctx));
    expect(err.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(err.data).toMatchObject({ reason: 'unsupported_db_pair' });
    expect(err.message).not.toMatch(/Status: 400|rest\.uniprot\.org/);
  });

  it("keeps unsupported_db_pair for UniProt's real 400 now that the service relays 400 messages", async () => {
    // Real service (sanitizer included) over a stubbed fetch: the run POST answers the
    // 400 UniProt sends for PDB → Gene_Name. The service's relayed InvalidParams must
    // still land on this tool's own reason and message.
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(upstreamResponse(400, UNIPROT_400_BODIES.unsupportedDbPair, 'Bad Request')),
      ),
    );
    mapIdsMock.mockImplementation(realService.mapIds.bind(realService));

    const result = await runToolContract(mapIds, {
      from_db: 'PDB',
      to_db: 'Gene_Name',
      ids: ['1TUP'],
    });
    const envelope = errorEnvelope(result);
    expect(envelope.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(envelope.data).toMatchObject({ reason: 'unsupported_db_pair' });
    expect(envelope.message).toBe('Mapping PDB → Gene_Name is not supported.');
    expect(contentText(result)).toContain('(reason unsupported_db_pair');
    expect(JSON.stringify(result)).not.toMatch(/rest\.uniprot\.org|Bad Request|"url"/);
  });

  it('lets an unrelated service error bubble (not coerced to unsupported_db_pair)', async () => {
    mapIdsMock.mockRejectedValue(new Error('socket hang up'));
    const ctx = createMockContext({ errors: mapIds.errors });
    const input = mapIds.input.parse({
      from_db: 'Gene_Name',
      to_db: 'UniProtKB',
      ids: ['TP53'],
    });

    const err = await expectRejection(mapIds.handler(input, ctx));
    expect(err.message).toContain('socket hang up');
    expect((err as McpError).data?.reason).toBeUndefined();
  });
});

describe('mapIds submission identifiers', () => {
  const submission = { from_db: 'Gene_Name', to_db: 'UniProtKB' } as const;

  it('rejects an all-blank submission before creating a job', async () => {
    const result = await runToolContract(mapIds, { ...submission, ids: ['', '  ', '\t\n\u00a0'] });
    expect(mapIdsMock).not.toHaveBeenCalled();
    expect(errorEnvelope(result)).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: expect.stringContaining('only blank'),
      data: { reason: 'missing_inputs', recovery: { hint: expect.stringContaining('nonblank') } },
    });
    expect(contentText(result)).toContain('nonblank');
  });

  it('preserves mode conflicts even when all supplied IDs are blank', async () => {
    const result = await runToolContract(mapIds, { ticket: 'job-1', ids: [' '] });
    expect(errorEnvelope(result).data).toMatchObject({ reason: 'conflicting_inputs' });
    expect(resumeMappingMock).not.toHaveBeenCalled();
  });

  it('discloses skipped blanks alongside completed page guidance', async () => {
    mapIdsMock.mockResolvedValue({
      status: 'finished',
      results: [],
      failedIds: ['A B'],
      taxon: 'none',
    });
    const result = await runToolContract(mapIds, {
      ...submission,
      ids: [' A B ', ' ', '\t', 'A B'],
      size: 501,
    });
    expect(mapIdsMock.mock.calls[0]?.[2]).toEqual(['A B', 'A B']);
    for (const fragment of ['Skipped 2 blank IDs.', 'size 501', 'no mappings']) {
      expect(result.structuredContent).toMatchObject({ notice: expect.stringContaining(fragment) });
      expect(contentText(result)).toContain(fragment);
    }
  });

  it.each([true, false])(
    'keeps ticket guidance when skipping a blank (status failure %s)',
    async (statusCheckFailed) => {
      mapIdsMock.mockResolvedValue({ status: 'running', ticket: 'job-1', statusCheckFailed });
      const result = await runToolContract(mapIds, { ...submission, ids: [' TP53\t', ''] });
      expect(mapIdsMock.mock.calls[0]?.[2]).toEqual(['TP53']);
      for (const fragment of [
        'Skipped 1 blank ID.',
        statusCheckFailed ? 'failed upstream' : 'still running',
        'job-1',
      ]) {
        expect(result.structuredContent).toMatchObject({
          notice: expect.stringContaining(fragment),
        });
        expect(contentText(result)).toContain(fragment);
      }
    },
  );

  it('preserves repeats, order and internal spaces without a notice', async () => {
    mapIdsMock.mockResolvedValue({
      status: 'finished',
      results: [{ from: 'TP53', to: 'P04637' }],
      failedIds: [],
    });
    const result = await runToolContract(mapIds, { ...submission, ids: ['TP53', 'A B', 'TP53'] });
    expect(result.isError).toBeFalsy();
    expect(mapIdsMock.mock.calls[0]?.[2]).toEqual(['TP53', 'A B', 'TP53']);
    expect(result.structuredContent).not.toHaveProperty('notice');
  });
});

describe('mapIds size (#50)', () => {
  const finished = {
    status: 'finished',
    results: [{ from: 'TP53', to: 'P04637' }],
    failedIds: [],
  } satisfies IdMappingResult;
  const CLAMP_NOTICE =
    "size 501 is above UniProt's page maximum of 500, so this page was requested at size 500.";

  afterEach(() => {
    getServerConfig().clampLimits = true;
  });

  it('passes size to the service beside a submission, a ticket, and a continuation', async () => {
    for (const mock of [mapIdsMock, resumeMappingMock, resumeMappingPageMock])
      mock.mockResolvedValue(finished);
    const continuation = { jobId: 'job-1', cursor: 'c1' };
    const submission = await runToolContract(mapIds, {
      from_db: 'Gene_Name',
      to_db: 'UniProtKB',
      ids: ['TP53'],
      size: 3,
    });
    const ticket = await runToolContract(mapIds, { ticket: 'job-1', size: 7 });
    const page = await runToolContract(mapIds, { continuation, size: 250 });
    for (const result of [submission, ticket, page]) expect(result.isError).toBeFalsy();
    expect(mapIdsMock).toHaveBeenCalledWith(
      'Gene_Name',
      'UniProtKB',
      ['TP53'],
      undefined,
      3,
      expect.anything(),
    );
    expect(resumeMappingMock).toHaveBeenCalledWith('job-1', 7, expect.anything());
    expect(resumeMappingPageMock).toHaveBeenCalledWith(continuation, 250, expect.anything());
  });

  it('requests a size above 500 at 500 and says so on both surfaces', async () => {
    resumeMappingPageMock.mockResolvedValue(finished);
    const continuation = { jobId: 'job-1', cursor: 'c1' };
    const result = await runToolContract(mapIds, { continuation, size: 501 });
    expect(resumeMappingPageMock).toHaveBeenCalledWith(continuation, 500, expect.anything());
    expect((result.structuredContent as { notice?: string }).notice).toBe(CLAMP_NOTICE);
    expect(contentText(result)).toContain(CLAMP_NOTICE);
  });

  it('polls a ticket at 500 for a size above it, disclosing the clamp on the finished page', async () => {
    resumeMappingMock.mockResolvedValue(finished);
    const result = await runToolContract(mapIds, { ticket: 'job-1', size: 501 });
    expect(result.isError).toBeFalsy();
    expect(resumeMappingMock).toHaveBeenCalledWith('job-1', 500, expect.anything());
    expect((result.structuredContent as { notice?: string }).notice).toBe(CLAMP_NOTICE);
    expect(contentText(result)).toContain(CLAMP_NOTICE);
  });

  it('keeps the running notice to the poll guidance, with no page to disclose a size for', async () => {
    resumeMappingMock.mockResolvedValue({ status: 'running', ticket: 'job-1' });
    const result = await runToolContract(mapIds, { ticket: 'job-1', size: 501 });
    expect(resumeMappingMock).toHaveBeenCalledWith('job-1', 500, expect.anything());
    expect((result.structuredContent as { notice?: string }).notice).toBe(
      'Mapping job still running after the inline budget. Re-call with ticket "job-1" to keep polling it.',
    );
  });

  it('rejects a size above 500 at the schema under UNIPROT_CLAMP_LIMITS=false, before any service call', async () => {
    getServerConfig().clampLimits = false;
    const result = await runToolContract(mapIds, { ticket: 'job-1', size: 501 });
    expect(errorEnvelope(result).data).toMatchObject({ reason: 'invalid_arguments' });
    expect(resumeMappingMock).not.toHaveBeenCalled();
    expect(mapIds.input.parse({ ticket: 'job-1', size: 500 })).toEqual({
      ticket: 'job-1',
      size: 500,
    });
  });
});

describe('mapIds inactive targets (real service, through runToolContract)', () => {
  /**
   * A finished UniProtKB-target job, shaped as rest.uniprot.org answers it (probed
   * 2026-10-12): `/idmapping/results/{job}` carries plain `to` strings plus a
   * job-wide `obsoleteCount` when any target is inactive; only
   * `/idmapping/uniprotkb/results/{job}` carries the entry objects with the stub.
   * `rows` are the uniprotkb-endpoint rows; the generic page is derived from them.
   */
  function jobReturns(
    rows: { from: string; to: { primaryAccession: string; entryType: string } }[],
  ) {
    const obsoleteCount = rows.filter((r) => r.to.entryType === 'Inactive').length;
    const counted = obsoleteCount ? { obsoleteCount } : {};
    const fetchStub = routeUpstream((url) => {
      if (url.pathname === '/idmapping/run')
        return upstreamResponse(200, { jobId: 'job-inactive' });
      if (url.pathname === '/idmapping/status/job-inactive') {
        return upstreamResponse(200, { jobStatus: 'FINISHED' });
      }
      if (url.pathname === '/idmapping/results/job-inactive') {
        const results = rows.map((r) => ({ from: r.from, to: r.to.primaryAccession }));
        return upstreamResponse(200, { results, failedIds: [], ...counted });
      }
      if (url.pathname === '/idmapping/uniprotkb/results/job-inactive') {
        return upstreamResponse(200, { results: rows, ...counted });
      }
      return;
    });
    vi.stubGlobal('fetch', fetchStub);
    mapIdsMock.mockImplementation(realService.mapIds.bind(realService));
    return fetchStub;
  }

  const activeTarget = (accession: string) => ({
    primaryAccession: accession,
    entryType: 'UniProtKB reviewed (Swiss-Prot)',
  });

  it('adds reviewed identity to active targets without an extra results request', async () => {
    const fetchStub = jobReturns([
      { from: 'Q13140', to: activeTarget('P02768') },
      { from: 'P04637', to: activeTarget('P04637') },
    ]);
    const result = await runToolContract(mapIds, {
      from_db: 'UniProtKB_AC-ID',
      to_db: 'UniProtKB',
      ids: ['Q13140', 'P04637'],
    });

    expect(result.isError).toBeFalsy();
    const out = result.structuredContent as { results: object[] };
    expect(out.results).toEqual([
      { from: 'Q13140', to: 'P02768', reviewed: true },
      { from: 'P04637', to: 'P04637', reviewed: true },
    ]);
    expect(contentText(result)).not.toContain('nactive');
    // run, status, results — nothing more for a job with no inactive target.
    expect(requestedUrls(fetchStub).map((u) => u.pathname)).toEqual([
      '/idmapping/run',
      '/idmapping/status/job-inactive',
      '/idmapping/uniprotkb/results/job-inactive',
    ]);
  });

  it('keeps the rows and discloses the gap when the inactive-target lookup fails', async () => {
    const fetchStub = jobReturns([{ from: 'Q9ZZZ9', to: INACTIVE_STUBS.deletedMappingTarget }]);
    const route = fetchStub.getMockImplementation();
    fetchStub.mockImplementation((input: unknown) =>
      String(input).includes('/idmapping/uniprotkb/results/')
        ? Promise.resolve(upstreamResponse(404, { messages: ['gone'] }, 'Not Found'))
        : (route?.(input) ?? Promise.reject(new Error('unrouted'))),
    );
    const result = await runToolContract(mapIds, {
      from_db: 'UniProtKB_AC-ID',
      to_db: 'UniProtKB',
      ids: ['Q9ZZZ9'],
    });

    expect(result.isError).toBeFalsy();
    const out = result.structuredContent as { results: object[]; notice?: string };
    expect(out.results).toEqual([{ from: 'Q9ZZZ9', to: 'Q9ZZZ9' }]);
    // The same 404 also refuses the identity read, so both disclosures apply to the page.
    expect(out.notice).toBe(
      'UniProtKB target identity is unavailable for this page; generic source-to-target mappings remain usable. UniProt refused the target-identity read (it refuses one for any job above 100,000 mapped IDs). UniProt reports 1 inactive (merged, demerged, or deleted) target accession(s) in this job, but they could not be identified on this page. Retry the call to mark them, or check a target with uniprot_get_entry.',
    );
    expect(contentText(result)).toContain('could not be identified');
  });

  it.each([
    [
      'merged',
      INACTIVE_STUBS.merged,
      { reason: 'MERGED', replacedBy: ['P02768'], uniParcId: 'UPI000016A1A8' },
      INACTIVE_MESSAGES.merged,
    ],
    [
      'demerged',
      INACTIVE_STUBS.demerged,
      {
        reason: 'DEMERGED',
        replacedBy: ['P0DP25', 'P0DP23', 'P0DP24'],
        uniParcId: 'UPI0000020B41',
      },
      INACTIVE_MESSAGES.demerged,
    ],
    [
      'deleted',
      INACTIVE_STUBS.deletedMappingTarget,
      {
        reason: 'DELETED',
        deletedReason: 'Not part of a reference proteome',
        uniParcId: 'UPI000008B5B6',
      },
      INACTIVE_MESSAGES.deleted,
    ],
  ])(
    'marks a row whose target is a %s accession with its pointer',
    async (_type, stub, marker, message) => {
      const fetchStub = jobReturns([
        { from: 'GENE1', to: stub },
        { from: 'P04637', to: activeTarget('P04637') },
      ]);
      const result = await runToolContract(mapIds, {
        from_db: 'Gene_Name',
        to_db: 'UniProtKB',
        ids: ['GENE1', 'P04637'],
        tax_id: 9606,
      });

      expect(result.isError).toBeFalsy();
      const out = result.structuredContent as { results: object[]; mappedCount: number };
      expect(out.results).toEqual([
        {
          from: 'GENE1',
          to: stub.primaryAccession,
          inactive: marker,
          ...('uniProtkbId' in stub ? { entryName: stub.uniProtkbId } : {}),
        },
        { from: 'P04637', to: 'P04637', reviewed: true },
      ]);
      // The row stays a mapping — it is not dropped from the count.
      expect(out.mappedCount).toBe(2);
      expect(contentText(result)).toContain(message);
      // Format parity: the marker's uniParcId reaches content[] too.
      expect(contentText(result)).toContain(marker.uniParcId);
      // One extra read of the same page from the endpoint that carries the stub.
      const reread = requestedUrls(fetchStub).at(-1);
      expect(reread?.pathname).toBe('/idmapping/uniprotkb/results/job-inactive');
      expect(reread?.searchParams.get('fields')).toBe(
        'accession,id,reviewed,organism_id,organism_name,gene_primary',
      );
      expect(reread?.searchParams.get('size')).toBe('100');
    },
  );
});

describe('mapIds resume path', () => {
  it('fetches results for a ticket alone and enriches mappedCount', async () => {
    resumeMappingMock.mockResolvedValue({
      status: 'finished',
      results: [{ from: 'TP53', to: 'P04637' }],
      failedIds: ['ZZZNOTAREALGENE'],
    } satisfies IdMappingResult);
    const ctx = createMockContext({ errors: mapIds.errors });
    const input = mapIds.input.parse({ ticket: 'job-123' });

    const result = await mapIds.handler(input, ctx);
    expect(resumeMappingMock).toHaveBeenCalledWith('job-123', 100, ctx);
    expect(mapIdsMock).not.toHaveBeenCalled();
    expect(result.status).toBe('finished');
    expect(getEnrichment(ctx)).toMatchObject({
      mappedCount: 1,
      unmappedIds: ['ZZZNOTAREALGENE'],
    });
  });

  it('returns running again when the resumed job is still in progress', async () => {
    resumeMappingMock.mockResolvedValue({
      status: 'running',
      ticket: 'job-123',
    } satisfies IdMappingResult);
    const ctx = createMockContext({ errors: mapIds.errors });
    const input = mapIds.input.parse({ ticket: 'job-123' });

    const result = await mapIds.handler(input, ctx);
    expect(result.status).toBe('running');
    expect(result.ticket).toBe('job-123');
    expect(getEnrichment(ctx).notice).toContain('still running');
  });

  it('maps an unknown/expired ticket (404 from the status endpoint) to the invalid_ticket contract', async () => {
    // The status endpoint 404s for a stale ticket; fetchWithTimeout surfaces it as
    // McpError(NotFound) with a leaky raw-URL message the handler must replace.
    resumeMappingMock.mockRejectedValue(
      new McpError(
        JsonRpcErrorCode.NotFound,
        'Fetch failed for https://rest.uniprot.org/idmapping/status/stale-job. Status: 404',
        { statusCode: 404 },
      ),
    );
    const ctx = createMockContext({ errors: mapIds.errors });
    const input = mapIds.input.parse({ ticket: 'stale-job' });

    const err = await expectMcpError(mapIds.handler(input, ctx));
    expect(err.code).toBe(JsonRpcErrorCode.NotFound);
    expect(err.data).toMatchObject({ reason: 'invalid_ticket' });
    expect(err.message).not.toMatch(/Status: 404|rest\.uniprot\.org/);
  });

  it.each([
    ['ticket', { ticket: 'job-1' }, resumeMappingMock],
    ['continuation', { continuation: { jobId: 'job-1', cursor: 'c1' } }, resumeMappingPageMock],
  ] as const)(
    'lets a non-404 failure resuming by %s bubble with its own code, not as an invalid resume input',
    async (_mode, input, mock) => {
      mock.mockRejectedValue(
        new McpError(JsonRpcErrorCode.ServiceUnavailable, 'uniprot.mappingStatus failed upstream.'),
      );
      const result = await runToolContract(mapIds, input);
      const envelope = errorEnvelope(result);
      expect(envelope.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
      expect(envelope.message).toBe('uniprot.mappingStatus failed upstream.');
      expect(envelope.data?.reason).toBeUndefined();
    },
  );
});

describe('mapIds completed-page continuation', () => {
  it.each(['network', 'timeout'])(
    'preserves %s failures through the real continuation request',
    async (failure) => {
      const fetchStub =
        failure === 'network'
          ? vi.fn().mockRejectedValue(new TypeError('fetch failed'))
          : vi.fn(
              (_url: unknown, options: RequestInit) =>
                new Promise<Response>((_resolve, reject) =>
                  options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
                    once: true,
                  }),
                ),
            );
      vi.stubGlobal('fetch', fetchStub);
      resumeMappingPageMock.mockImplementation(realService.resumeMappingPage.bind(realService));
      vi.useFakeTimers();
      try {
        const pending = runToolContract(mapIds, {
          continuation: { jobId: 'Abc123', cursor: 'cursor' },
        });
        await vi.runAllTimersAsync();
        const result = await pending;
        expect(errorEnvelope(result).code).toBe(
          failure === 'network' ? JsonRpcErrorCode.ServiceUnavailable : JsonRpcErrorCode.Timeout,
        );
        expect(errorEnvelope(result).data?.reason).toBeUndefined();
        expect(contentText(result)).not.toContain('invalid_continuation');
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('propagates caller cancellation during the continuation fetch', async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const fetchStub = vi.fn((_url: unknown, options: RequestInit) => {
      started.resolve();
      return new Promise<Response>((_resolve, reject) =>
        options.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
          once: true,
        }),
      );
    });
    vi.stubGlobal('fetch', fetchStub);
    resumeMappingPageMock.mockImplementation(realService.resumeMappingPage.bind(realService));
    const pending = runToolContract(
      mapIds,
      { continuation: { jobId: 'Abc123', cursor: 'cursor' } },
      { context: { signal: controller.signal } },
    );
    await started.promise;
    controller.abort();
    const result = await pending;
    expect(errorEnvelope(result).code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(errorEnvelope(result).message).toBe('uniprot.mappingDetails failed upstream (-32011).');
    expect(contentText(result)).toBe('Error: uniprot.mappingDetails failed upstream (-32011).');
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });
  it.each([
    [500, JsonRpcErrorCode.ServiceUnavailable],
    [502, JsonRpcErrorCode.ServiceUnavailable],
    [503, JsonRpcErrorCode.ServiceUnavailable],
    [429, JsonRpcErrorCode.RateLimited],
  ])('preserves upstream HTTP %i on a continuation', async (status, code) => {
    const fetchStub = routeUpstream((url) =>
      url.pathname === '/idmapping/results/Abc123'
        ? upstreamResponse(status, { messages: ['upstream private details'] })
        : undefined,
    );
    vi.stubGlobal('fetch', fetchStub);
    resumeMappingPageMock.mockImplementation(realService.resumeMappingPage.bind(realService));
    vi.useFakeTimers();
    try {
      const pending = runToolContract(mapIds, {
        continuation: { jobId: 'Abc123', cursor: 'cursor' },
      });
      await vi.runAllTimersAsync();
      const result = await pending;
      expect(errorEnvelope(result).code).toBe(code);
      expect(errorEnvelope(result).data?.reason).toBeUndefined();
      expect(contentText(result)).not.toContain('upstream private details');
      expect(contentText(result)).not.toContain('invalid_continuation');
      expect(fetchStub.mock.calls.length).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it('propagates failed IDs and another continuation without resuming the running-job path', async () => {
    resumeMappingPageMock.mockResolvedValue({
      status: 'finished',
      results: [{ from: 'BRCA1', to: 'P38398' }],
      failedIds: ['ZZZNOTAREALGENE'],
      continuation: { jobId: 'job-pages', cursor: 'cursor-3' },
    } satisfies IdMappingResult);
    const continuation = { jobId: 'job-pages', cursor: 'cursor-2' };

    const contract = await runToolContract(mapIds, { continuation });
    expect(resumeMappingPageMock).toHaveBeenCalledWith(continuation, 100, expect.anything());
    expect(resumeMappingMock).not.toHaveBeenCalled();
    expect(mapIdsMock).not.toHaveBeenCalled();
    expect(contract).toMatchObject({
      structuredContent: {
        status: 'finished',
        results: [{ from: 'BRCA1', to: 'P38398' }],
        continuation: { jobId: 'job-pages', cursor: 'cursor-3' },
        mappedCount: 1,
        unmappedIds: ['ZZZNOTAREALGENE'],
      },
    });
    const textBlocks = contract.content.map((block) => (block.type === 'text' ? block.text : ''));
    expect(textBlocks).toHaveLength(2);
    expect(textBlocks[0]).toContain('P38398');
    expect(textBlocks[0]).toContain('cursor-3');
    expect(textBlocks[1]).toContain('**Unmapped IDs:** ZZZNOTAREALGENE');
  });

  it('returns an empty terminal page without another continuation', async () => {
    resumeMappingPageMock.mockResolvedValue({
      status: 'finished',
      results: [],
      failedIds: [],
    } satisfies IdMappingResult);
    const ctx = createMockContext({ errors: mapIds.errors });

    const result = await mapIds.handler(
      mapIds.input.parse({ continuation: { jobId: 'job-pages', cursor: 'past-end' } }),
      ctx,
    );
    expect(result).toEqual({ status: 'finished', results: [] });
    expect(getEnrichment(ctx).notice).toContain('no mappings');
  });

  it.each([
    [
      'an empty page without target identity',
      { results: [], identityUnavailable: 'no_target' as const },
      ['contains no mappings', 'exact taxon node', 'identity is unavailable'],
    ],
    [
      'unidentified inactive targets without target identity',
      {
        results: [{ from: 'x', to: 'P04637' }],
        identityUnavailable: 'identity_refused' as const,
        inactiveUnchecked: 2,
      },
      ['identity is unavailable', '100,000 mapped IDs', '2 inactive', 'could not be identified'],
    ],
  ])('keeps every notice for %s on both surfaces', async (_case, page, fragments) => {
    resumeMappingPageMock.mockResolvedValue({
      status: 'finished',
      failedIds: [],
      ...page,
    } satisfies IdMappingResult);

    const result = await runToolContract(mapIds, {
      continuation: { jobId: 'job-pages', cursor: 'c' },
    });
    const notice = (result.structuredContent as { notice?: string }).notice;
    for (const fragment of fragments) {
      expect(notice).toContain(fragment);
      expect(contentText(result)).toContain(fragment);
    }
  });

  it.each([
    ['no_target', "UniProt's job details name no target database, so identity was not requested."],
    [
      'details_timeout',
      "Reading the job's target database from UniProt's job details timed out, so identity was not requested.",
    ],
    [
      'details_failed',
      "Reading the job's target database from UniProt's job details failed upstream (unavailable, rate-limited, or an HTML page instead of JSON), so identity was not requested.",
    ],
    [
      'details_refused',
      "UniProt refused the job-details read that names the job's target database, so identity was not requested.",
    ],
    ['identity_timeout', 'Reading target identity from UniProt timed out.'],
    [
      'identity_failed',
      'Reading target identity from UniProt failed upstream (unavailable, rate-limited, or an HTML page instead of JSON).',
    ],
    [
      'identity_refused',
      'UniProt refused the target-identity read (it refuses one for any job above 100,000 mapped IDs).',
    ],
  ] as const)('states the %s cause of missing identity on both surfaces', async (gap, cause) => {
    resumeMappingPageMock.mockResolvedValue({
      status: 'finished',
      results: [{ from: 'x', to: 'P04637' }],
      failedIds: [],
      identityUnavailable: gap,
    } satisfies IdMappingResult);
    const result = await runToolContract(mapIds, {
      continuation: { jobId: 'job-pages', cursor: 'c' },
    });
    const notice = `UniProtKB target identity is unavailable for this page; generic source-to-target mappings remain usable. ${cause}`;
    expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
    expect(contentText(result)).toContain(notice);
  });

  it('maps an unknown or expired completed-page continuation to invalid_continuation', async () => {
    resumeMappingPageMock.mockRejectedValue(
      new McpError(JsonRpcErrorCode.NotFound, 'Mapping page not found.'),
    );
    const ctx = createMockContext({ errors: mapIds.errors });

    const err = await expectMcpError(
      mapIds.handler(
        mapIds.input.parse({ continuation: { jobId: 'expired-job', cursor: 'expired' } }),
        ctx,
      ),
    );
    expect(err.code).toBe(JsonRpcErrorCode.NotFound);
    expect(err.data).toMatchObject({ reason: 'invalid_continuation' });

    // The framework fills the declared recovery hint onto the envelope.
    const contract = await runToolContract(mapIds, {
      continuation: { jobId: 'expired-job', cursor: 'expired' },
    });
    const envelope = (
      contract.structuredContent as { error?: { data?: { recovery?: { hint?: string } } } }
    ).error;
    expect(envelope?.data?.recovery?.hint).toBe(
      'Restart the mapping job and use each returned continuation before it expires.',
    );
  });
});

describe('mapIds job id shape (real service, through runToolContract)', () => {
  /** Answer every request as a finished, empty job, so only a pre-request check can fail the call. */
  function upstreamAnswersEverything() {
    const fetchStub = routeUpstream(() =>
      upstreamResponse(200, { jobStatus: 'FINISHED', results: [], failedIds: [] }),
    );
    vi.stubGlobal('fetch', fetchStub);
    resumeMappingMock.mockImplementation(realService.resumeMapping.bind(realService));
    resumeMappingPageMock.mockImplementation(realService.resumeMappingPage.bind(realService));
    return fetchStub;
  }

  const MALFORMED_JOB_IDS = [
    '../../uniprotkb/search?query=x',
    'a.b',
    'job/1',
    'job 1',
    'job%2F1',
    '#',
  ];

  it.each(MALFORMED_JOB_IDS)(
    'rejects the malformed job id %j in a ticket as invalid_ticket before any request',
    async (ticket) => {
      const fetchStub = upstreamAnswersEverything();
      const result = await runToolContract(mapIds, { ticket });
      const envelope = errorEnvelope(result);
      expect(result.isError).toBe(true);
      expect(envelope.code).toBe(JsonRpcErrorCode.NotFound);
      expect(envelope.message).toBe(
        'Mapping ticket is not a UniProt job ID: it may hold only letters, digits, "-", and "_".',
      );
      expect(envelope.data).toMatchObject({ reason: 'invalid_ticket' });
      expect(contentText(result)).toContain('(reason invalid_ticket');
      expect(requestedUrls(fetchStub)).toEqual([]);
    },
  );

  it.each(MALFORMED_JOB_IDS)(
    'rejects the malformed job id %j in a continuation as invalid_continuation before any request',
    async (jobId) => {
      const fetchStub = upstreamAnswersEverything();
      const result = await runToolContract(mapIds, { continuation: { jobId, cursor: 'c1' } });
      const envelope = errorEnvelope(result);
      expect(result.isError).toBe(true);
      expect(envelope.code).toBe(JsonRpcErrorCode.NotFound);
      expect(envelope.message).toBe(
        'Continuation jobId is not a UniProt job ID: it may hold only letters, digits, "-", and "_".',
      );
      expect(envelope.data).toMatchObject({ reason: 'invalid_continuation' });
      expect(contentText(result)).toContain('(reason invalid_continuation');
      expect(requestedUrls(fetchStub)).toEqual([]);
    },
  );

  it('sends a well-formed job id to the status and results endpoints as one path segment', async () => {
    const fetchStub = upstreamAnswersEverything();
    const ticket = await runToolContract(mapIds, { ticket: '3OVYSqg8Mm' });
    expect(ticket.isError).toBeFalsy();
    const page = await runToolContract(mapIds, {
      continuation: { jobId: 'job_42-a', cursor: 'c1' },
    });
    expect(page.isError).toBeFalsy();
    expect(requestedUrls(fetchStub).map((u) => u.pathname)).toEqual([
      '/idmapping/status/3OVYSqg8Mm',
      '/idmapping/details/3OVYSqg8Mm',
      '/idmapping/results/3OVYSqg8Mm',
      '/idmapping/details/job_42-a',
      '/idmapping/results/job_42-a',
    ]);
  });

  it('keeps the advertised ticket and continuation schemas free of a pattern', () => {
    const shape = mapIds.input.shape;
    expect(shape.ticket.safeParse('a.b').success).toBe(true);
    expect(shape.continuation.safeParse({ jobId: 'a.b', cursor: 'c' }).success).toBe(true);
  });
});

describe('mapIds format', () => {
  it('format() renders the finished result as a from→to table', () => {
    const blocks = mapIds.format!({
      status: 'finished',
      results: [
        { from: 'TP53', to: 'P04637' },
        { from: 'BRCA1', to: 'P38398' },
      ],
    });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain('finished');
    expect(text).toContain('TP53');
    expect(text).toContain('P04637');
    expect(text).toContain('P38398');
  });

  it('format() renders a completed-page continuation separately from a running ticket', () => {
    const blocks = mapIds.format!({
      status: 'finished',
      results: [{ from: 'TP53', to: 'P04637' }],
      continuation: { jobId: 'job-pages', cursor: 'cursor-2' },
    });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain('Next page');
    expect(text).toContain('job-pages');
    expect(text).toContain('cursor-2');
    expect(text).not.toContain('**Ticket:**');
  });

  it('format() renders the running result with its ticket', () => {
    const blocks = mapIds.format!({ status: 'running', ticket: 'abc123' });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain('running');
    expect(text).toContain('abc123');
  });

  it('format() renders a no-mappings line when finished with empty results', () => {
    const blocks = mapIds.format!({ status: 'finished', results: [] });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain('No mappings resolved.');
  });

  it('format() keeps the mapping table and lists only the inactive targets below it', () => {
    const blocks = mapIds.format!({
      status: 'finished',
      results: [
        { from: 'P04637', to: 'P04637' },
        { from: 'Q9ZZZ9', to: 'Q9ZZZ9', inactive: { reason: 'DELETED' } },
        { from: 'GENE2', to: 'Q00002', inactive: {} },
      ],
    });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain('| Q9ZZZ9 | Q9ZZZ9 |');
    expect(text).toContain('- Q9ZZZ9 → Q9ZZZ9 was deleted from UniProtKB.');
    expect(text).toContain('- GENE2 → Q00002 is inactive in UniProtKB.');
    expect(text).not.toContain('- P04637 →');
  });

  it('format() renders a page carrying UniProtKB identity as one row per mapping, blank where absent', () => {
    const blocks = mapIds.format!({
      status: 'finished',
      results: [
        {
          from: 'TP53',
          to: 'P04637',
          entryName: 'P53_HUMAN',
          reviewed: true,
          organism: { taxonId: 9606, scientificName: 'Homo sapiens' },
          gene: 'TP53',
        },
        { from: 'TP53', to: 'Q00001', reviewed: false, organism: { taxonId: 10090 } },
        { from: 'Q9ZZZ9', to: 'Q9ZZZ9', inactive: { reason: 'DELETED' } },
      ],
      continuation: { jobId: 'job-pages', cursor: 'cursor-2' },
    });
    expect(blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n')).toBe(
      [
        '**Status:** finished',
        '**Next page:** re-call with continuation `{"jobId":"job-pages","cursor":"cursor-2"}`',
        '',
        '| From | To | Entry | Reviewed | Organism | Gene |',
        '| --- | --- | --- | --- | --- | --- |',
        '| TP53 | P04637 | P53_HUMAN | true | Homo sapiens [taxon 9606] | TP53 |',
        '| TP53 | Q00001 |  | false | [taxon 10090] |  |',
        '| Q9ZZZ9 | Q9ZZZ9 |  |  |  |  |',
        '',
        '**Inactive targets** (no entry to fetch):',
        '- Q9ZZZ9 → Q9ZZZ9 was deleted from UniProtKB.',
      ].join('\n'),
    );
  });

  it('format() keeps the From/To table for a page without UniProtKB identity', () => {
    const blocks = mapIds.format!({
      status: 'finished',
      results: [
        { from: 'P04637', to: 'ENSG00000141510' },
        { from: 'P38398', to: 'ENSG00000012048' },
      ],
    });
    expect(blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n')).toBe(
      [
        '**Status:** finished',
        '',
        '| From | To |',
        '| --- | --- |',
        '| P04637 | ENSG00000141510 |',
        '| P38398 | ENSG00000012048 |',
      ].join('\n'),
    );
  });
});

describe('mapIds databases (#61)', () => {
  /** Every database the captured `/configure/idmapping/fields` endpoint lists, in its order. */
  const fields = idMappingFields.groups.flatMap((group) => group.items);
  const fromNames = fields.filter((item) => item.from).map((item) => item.name);
  const toNames = fields.filter((item) => item.to).map((item) => item.name);

  /** One input property as `tools/list` advertises it. */
  const advertised = (property: 'from_db' | 'to_db') =>
    (
      z.toJSONSchema(mapIds.input, { io: 'input', target: 'draft-2020-12' }) as {
        properties: Record<string, Record<string, unknown>>;
      }
    ).properties[property];

  it('holds every from: true and every to: true database of the fields endpoint, verbatim and in its order', () => {
    expect(fromNames).toHaveLength(93);
    expect(toNames).toHaveLength(94);
    expect(ID_MAPPING_FROM_DBS).toEqual(fromNames);
    expect(ID_MAPPING_TO_DBS).toEqual(toNames);
  });

  it('keeps UniProtKB_AC-ID a source only and UniProtKB and UniProtKB-Swiss-Prot targets only', () => {
    const flags = (name: string) => fields.find((item) => item.name === name);
    expect(flags('UniProtKB_AC-ID')).toMatchObject({ from: true, to: false });
    expect(flags('UniProtKB')).toMatchObject({ from: false, to: true });
    expect(flags('UniProtKB-Swiss-Prot')).toMatchObject({ from: false, to: true });
    expect(ID_MAPPING_TO_DBS).not.toContain('UniProtKB_AC-ID');
    expect(ID_MAPPING_FROM_DBS).not.toContain('UniProtKB');
    expect(ID_MAPPING_FROM_DBS).not.toContain('UniProtKB-Swiss-Prot');
  });

  it('advertises each list in tools/list beside a blank choice', () => {
    expect(advertised('from_db')).toMatchObject({
      anyOf: [
        { type: 'string', const: '' },
        { type: 'string', enum: fromNames },
      ],
    });
    expect(advertised('to_db')).toMatchObject({
      anyOf: [
        { type: 'string', const: '' },
        { type: 'string', enum: toNames },
      ],
    });
  });

  it.each([
    ['MGI', 'MGI:98834'],
    ['FlyBase', 'FBgn0003996'],
    ['HGNC', 'HGNC:11998'],
    ['Araport', 'AT1G01010'],
    ['Ensembl_Genomes', 'Zm00001eb000010'],
  ] as const)('passes from_db %s and its id %s to the service unchanged', async (fromDb, id) => {
    mapIdsMock.mockResolvedValue({
      status: 'finished',
      results: [],
      failedIds: [],
    } satisfies IdMappingResult);
    const result = await runToolContract(mapIds, {
      from_db: fromDb,
      to_db: 'UniProtKB',
      ids: [id],
    });
    expect(result.isError).toBeFalsy();
    expect(mapIdsMock).toHaveBeenCalledWith(
      fromDb,
      'UniProtKB',
      [id],
      undefined,
      100,
      expect.anything(),
    );
  });

  it.each(['UniParc', 'UniRef50', 'UniRef90', 'UniRef100'] as const)(
    'accepts %s as a target',
    async (toDb) => {
      mapIdsMock.mockResolvedValue({
        status: 'finished',
        results: [],
        failedIds: [],
      } satisfies IdMappingResult);
      const result = await runToolContract(mapIds, {
        from_db: 'UniProtKB_AC-ID',
        to_db: toDb,
        ids: ['P04637'],
      });
      expect(result.isError).toBeFalsy();
      expect(mapIdsMock).toHaveBeenCalledWith(
        'UniProtKB_AC-ID',
        toDb,
        ['P04637'],
        undefined,
        100,
        expect.anything(),
      );
    },
  );

  it.each([
    ['from_db', 'UniProtKB AC/ID'],
    ['from_db', 'UniProtKB'],
    ['from_db', 'MGI_ID'],
    ['to_db', 'UniProtKB_AC-ID'],
    ['to_db', ' '],
  ])('rejects %s %j at input validation, with no service call', async (field, value) => {
    const result = await runToolContract(mapIds, {
      from_db: 'MGI',
      to_db: 'UniProtKB',
      ids: ['MGI:98834'],
      [field]: value,
    } as never);
    expect(errorEnvelope(result).data).toMatchObject({ reason: 'invalid_arguments' });
    expect(mapIdsMock).not.toHaveBeenCalled();
  });

  it('names the ID shape common sources take, the pair rule, and no short list of databases', () => {
    const from = required(mapIds.input.shape.from_db.description, 'from_db description');
    for (const shape of ['MGI:98834', 'HGNC:11998', 'FBgn', 'AT1G01010']) {
      expect(from).toContain(shape);
    }
    const to = required(mapIds.input.shape.to_db.description, 'to_db description');
    for (const source of [
      'UniParc',
      'EMBL-GenBank-DDBJ',
      'GI_number',
      'RefSeq_Protein',
      'UniRef',
    ]) {
      expect(to).toContain(source);
    }
    expect(mapIds.description).not.toContain('PDB / Ensembl / RefSeq / ChEMBL / GeneID');
  });

  it('states the pair rule to_db describes as the fields endpoint’s own rules give it', () => {
    const rules = new Map(idMappingFields.rules.map((rule) => [rule.ruleId, rule.tos]));
    const targetsOf = (source: string) =>
      required(rules.get(fields.find((item) => item.name === source)?.ruleId ?? -1), source);
    for (const source of fromNames) {
      expect(targetsOf(source)).toEqual(
        expect.arrayContaining(['UniProtKB', 'UniProtKB-Swiss-Prot']),
      );
    }
    expect([...targetsOf('UniProtKB_AC-ID')].sort()).toEqual([...toNames].sort());
    const beyondUniProtKB = fromNames
      .filter((source) => source !== 'UniProtKB_AC-ID')
      .map((source): [string, string[]] => [
        source,
        targetsOf(source).filter((t) => t !== 'UniProtKB' && t !== 'UniProtKB-Swiss-Prot'),
      ])
      .filter(([, targets]) => targets.length);
    expect(Object.fromEntries(beyondUniProtKB)).toEqual({
      UniParc: ['UniParc'],
      UniRef50: ['UniRef50'],
      UniRef90: ['UniRef90'],
      UniRef100: ['UniRef100'],
      'EMBL-GenBank-DDBJ': ['UniParc'],
      GI_number: ['UniParc'],
      RefSeq_Protein: ['UniParc'],
    });
  });

  describe('a blank database choice', () => {
    it('parses a blank from_db and to_db as blanks the handler reads as omitted', () => {
      expect(mapIds.input.parse({ ticket: 'job-123', from_db: '', to_db: '' })).toMatchObject({
        ticket: 'job-123',
        from_db: '',
        to_db: '',
      });
    });

    it('polls the ticket beside blank databases, with no conflict and no submission', async () => {
      resumeMappingMock.mockResolvedValue({
        status: 'running',
        ticket: 'job-123',
      } satisfies IdMappingResult);
      const result = await runToolContract(mapIds, { ticket: 'job-123', from_db: '', to_db: '' });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ status: 'running', ticket: 'job-123' });
      expect(resumeMappingMock).toHaveBeenCalledWith('job-123', 100, expect.anything());
      expect(mapIdsMock).not.toHaveBeenCalled();
    });

    it('reads the next page beside blank databases, with no conflict and no submission', async () => {
      resumeMappingPageMock.mockResolvedValue({
        status: 'finished',
        results: [{ from: 'P04637', to: 'UPI000002ED67' }],
        failedIds: [],
      } satisfies IdMappingResult);
      const continuation = { jobId: 'job-123', cursor: 'cursor-2' };
      const result = await runToolContract(mapIds, { continuation, from_db: '', to_db: '' });
      expect(result.isError).toBeFalsy();
      expect(resumeMappingPageMock).toHaveBeenCalledWith(continuation, 100, expect.anything());
      expect(mapIdsMock).not.toHaveBeenCalled();
    });

    it.each([
      [{ from_db: '', to_db: 'UniProtKB', ids: ['TP53'] }],
      [{ from_db: 'Gene_Name', to_db: '', ids: ['TP53'] }],
    ] satisfies [z.input<typeof mapIds.input>][])(
      'fails missing_inputs for a submission with a blank database %j',
      async (input) => {
        const result = await runToolContract(mapIds, input);
        expect(errorEnvelope(result)).toMatchObject({
          code: JsonRpcErrorCode.ValidationError,
          data: { reason: 'missing_inputs' },
        });
        expect(mapIdsMock).not.toHaveBeenCalled();
      },
    );
  });
});

describe('mapIds an empty page and the taxon of its job (#56, real service through runToolContract)', () => {
  const NO_MAPPINGS = 'Completed result page contains no mappings in the target database.';
  const EXACT_NODE =
    'Mapping tax_id matches an exact taxon node; use uniprot_get_taxonomy to resolve the strain taxon, or omit tax_id for a deliberately global job. Protein search taxonomy filters include descendants.';
  const NO_TAXON =
    'Check that each ID is a from_db identifier in the form from_db describes; a valid ID can still have no counterpart in to_db.';
  const UNREAD_TAXON = `The job's taxon filter could not be read, so no taxon status was checked. ${NO_TAXON} ${EXACT_NODE}`;
  const SUBMISSION_READS = [
    '/idmapping/run',
    '/idmapping/status/job56',
    '/idmapping/uniprotkb/results/job56',
  ];
  const TICKET_READS = [
    '/idmapping/status/job56',
    '/idmapping/details/job56',
    '/idmapping/uniprotkb/results/job56',
  ];

  /**
   * Job `job56` (Gene_Name → UniProtKB, `toxR`) finished with `rows`, as rest.uniprot.org
   * answers it: its details echo `taxId` as the submitted string, or omit it when the job has
   * none. `/taxonomy/12` redirects to its successor 74109, `/taxonomy/3` is a deleted stub,
   * `/taxonomy/987654321` a 404, `/taxonomy/666` a 503. Every other upstream request answers
   * an empty 200, so an unexpected request is recorded rather than hidden behind a rejection.
   */
  function job56(details: () => Response, rows: unknown[] = []) {
    const page = { results: rows, failedIds: rows.length ? [] : ['toxR'], obsoleteCount: 0 };
    const fetchStub = routeUpstream((url) => {
      switch (url.pathname) {
        case '/idmapping/run':
          return upstreamResponse(200, { jobId: 'job56' });
        case '/idmapping/status/job56':
          return upstreamResponse(200, { jobStatus: 'FINISHED' });
        case '/idmapping/details/job56':
          return details();
        case '/idmapping/uniprotkb/results/job56':
        case '/idmapping/results/job56':
          return upstreamResponse(200, page);
        case '/taxonomy/12':
          return upstreamRedirect(INACTIVE_TAXA.mergedLocation, INACTIVE_TAXA.merged);
        case '/taxonomy/74109':
          return upstreamResponse(200, INACTIVE_TAXA.successor);
        case '/taxonomy/3':
          return upstreamResponse(200, INACTIVE_TAXA.deleted);
        case '/taxonomy/987654321':
          return upstreamResponse(404, { messages: ['Resource not found'] }, 'Not Found');
        case '/taxonomy/666':
          return upstreamResponse(503, 'Service Unavailable', 'Service Unavailable');
        default:
          return upstreamResponse(200, {});
      }
    });
    vi.stubGlobal('fetch', fetchStub);
    mapIdsMock.mockImplementation(realService.mapIds.bind(realService));
    resumeMappingMock.mockImplementation(realService.resumeMapping.bind(realService));
    resumeMappingPageMock.mockImplementation(realService.resumeMappingPage.bind(realService));
    return fetchStub;
  }

  /** The details of job56, as UniProt names them. */
  const details =
    (extra: Record<string, unknown> = {}) =>
    () =>
      upstreamResponse(200, { from: 'Gene_Name', to: 'UniProtKB', ids: 'toxR', ...extra });

  const submission = (taxId?: number) => ({
    from_db: 'Gene_Name' as const,
    to_db: 'UniProtKB' as const,
    ids: ['toxR'],
    ...(taxId === undefined ? {} : { tax_id: taxId }),
  });

  const paths = (fetchStub: ReturnType<typeof routeUpstream>) =>
    requestedUrls(fetchStub).map((url) => url.pathname);

  /** The empty page on both surfaces, with `notice` its whole notice. */
  function expectEmptyPage(result: Awaited<ReturnType<typeof runToolContract>>, notice: string) {
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({
      status: 'finished',
      results: [],
      mappedCount: 0,
      unmappedIds: ['toxR'],
      notice,
    });
    const text = contentText(result);
    expect(text).toContain('No mappings resolved.');
    expect(text).toContain(notice);
    expect(text).toContain('**Unmapped IDs:** toxR');
  }

  it('keeps the exact-taxon advice for an active taxon (characterization)', async () => {
    job56(details());
    const result = await runToolContract(mapIds, submission(74109));
    expect((result.structuredContent as { notice?: string }).notice).toBe(
      `${NO_MAPPINGS} ${EXACT_NODE}`,
    );
  });

  it.each([
    [12, `${NO_MAPPINGS} Taxon 12 was merged into 74109. Retry with tax_id 74109.`],
    [3, `${NO_MAPPINGS} Taxon 3 was deleted from UniProt taxonomy.`],
    [987654321, `${NO_MAPPINGS} UniProt taxonomy has no taxon 987654321.`],
    [666, `${NO_MAPPINGS} ${EXACT_NODE} Whether taxon 666 is still active could not be checked.`],
    [74109, `${NO_MAPPINGS} ${EXACT_NODE}`],
  ])('names taxon %s on an empty page, on submission and on a ticket', async (taxId, notice) => {
    const lookups = taxId === 12 ? ['/taxonomy/12', '/taxonomy/74109'] : [`/taxonomy/${taxId}`];

    const submitted = job56(details({ taxId: String(taxId) }));
    expectEmptyPage(await runToolContract(mapIds, submission(taxId)), notice);
    expect(paths(submitted)).toEqual([...SUBMISSION_READS, ...lookups]);

    const polled = job56(details({ taxId: String(taxId) }));
    expectEmptyPage(await runToolContract(mapIds, { ticket: 'job56' }), notice);
    expect(paths(polled)).toEqual([...TICKET_READS, ...lookups]);
  });

  it('names the taxon on an empty continuation page', async () => {
    const fetchStub = job56(details({ taxId: '12' }));
    expectEmptyPage(
      await runToolContract(mapIds, { continuation: { jobId: 'job56', cursor: 'past-end' } }),
      `${NO_MAPPINGS} Taxon 12 was merged into 74109. Retry with tax_id 74109.`,
    );
    expect(paths(fetchStub)).toEqual([
      '/idmapping/details/job56',
      '/idmapping/uniprotkb/results/job56',
      '/taxonomy/12',
      '/taxonomy/74109',
    ]);
  });

  it.each([
    ['a submission without tax_id', submission(), SUBMISSION_READS],
    ['a ticket whose job has no taxId', { ticket: 'job56' }, TICKET_READS],
  ] as const)(
    'advises on the IDs, not tax_id, for %s, with no taxonomy request',
    async (_case, input, requests) => {
      const fetchStub = job56(details());
      const result = await runToolContract(mapIds, input);
      expectEmptyPage(result, `${NO_MAPPINGS} ${NO_TAXON}`);
      expect(contentText(result)).not.toContain('tax_id');
      expect(paths(fetchStub)).toEqual(requests);
    },
  );

  it('says the taxon filter could not be read beside the identity notice when the job details fail', async () => {
    const fetchStub = job56(() =>
      upstreamResponse(503, { messages: ['down'] }, 'Service Unavailable'),
    );
    expectEmptyPage(
      await runToolContract(mapIds, { ticket: 'job56' }),
      `${NO_MAPPINGS} ${UNREAD_TAXON} UniProtKB target identity is unavailable for this page; generic source-to-target mappings remain usable. Reading the job's target database from UniProt's job details failed upstream (unavailable, rate-limited, or an HTML page instead of JSON), so identity was not requested.`,
    );
    expect(paths(fetchStub)).toEqual([
      '/idmapping/status/job56',
      '/idmapping/details/job56',
      '/idmapping/results/job56',
    ]);
  });

  it('says the taxon filter could not be read when the job names a taxId that is no taxon ID', async () => {
    const fetchStub = job56(details({ taxId: 'abc' }));
    expectEmptyPage(
      await runToolContract(mapIds, { ticket: 'job56' }),
      `${NO_MAPPINGS} ${UNREAD_TAXON}`,
    );
    expect(paths(fetchStub)).toEqual(TICKET_READS);
  });

  it('joins the size clamp and the merged taxon in one notice', async () => {
    job56(details());
    const result = await runToolContract(mapIds, { ...submission(12), size: 501 });
    expectEmptyPage(
      result,
      `size 501 is above UniProt's page maximum of 500, so this page was requested at size 500. ${NO_MAPPINGS} Taxon 12 was merged into 74109. Retry with tax_id 74109.`,
    );
  });

  it('sends no taxonomy request and no notice for a page with mappings (characterization)', async () => {
    const row = {
      from: 'toxR',
      to: { primaryAccession: 'O66013', entryType: 'UniProtKB unreviewed (TrEMBL)' },
    };
    const fetchStub = job56(details({ taxId: '12' }), [row]);
    const result = await runToolContract(mapIds, { ticket: 'job56' });
    expect(result.structuredContent).toEqual({
      status: 'finished',
      results: [{ from: 'toxR', to: 'O66013', reviewed: false }],
      mappedCount: 1,
    });
    expect(paths(fetchStub)).toEqual(TICKET_READS);
  });

  it('propagates a caller cancellation during the taxon lookup as a cancelled call', async () => {
    const route = job56(details()).getMockImplementation();
    const started = Promise.withResolvers<void>();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: unknown, options?: RequestInit) => {
        if (new URL(String(input)).pathname !== '/taxonomy/12')
          return route?.(input) ?? Promise.reject(new Error('unrouted'));
        started.resolve();
        return new Promise<Response>((_resolve, reject) =>
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), {
            once: true,
          }),
        );
      }),
    );
    const caller = new AbortController();
    const pending = runToolContract(mapIds, submission(12), {
      context: { signal: caller.signal },
    });
    await Promise.race([started.promise, pending]);
    caller.abort();
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(errorEnvelope(result).code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});

describe('mapIds UniProt release (#62, real service, through runToolContract)', () => {
  const continuation = { jobId: 'Abc123', cursor: 'cursor-2' };

  /** A completed job's details and results page, with or without the release headers. */
  function upstream(withRelease: boolean) {
    const send = (response: Response) => (withRelease ? released(response) : response);
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) => {
        if (url.pathname === '/idmapping/details/Abc123')
          return send(upstreamResponse(200, { to: 'PDB' }));
        if (url.pathname === '/idmapping/results/Abc123')
          return send(upstreamResponse(200, { results: [{ from: 'P04637', to: '1TUP' }] }));
        return;
      }),
    );
    resumeMappingPageMock.mockImplementation(realService.resumeMappingPage.bind(realService));
  }

  it('reports the release the mapping responses named, on both surfaces', async () => {
    upstream(true);
    const result = await runToolContract(mapIds, { continuation });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      status: 'finished',
      uniprotReleases: [{ release: '2026_04', date: '2026-11-04' }],
    });
    expect(contentText(result)).toContain('**UniProt release:** 2026_04 (2026-11-04)');
  });

  it('leaves the release off both surfaces when the responses name none', async () => {
    upstream(false);
    const result = await runToolContract(mapIds, { continuation });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).not.toHaveProperty('uniprotReleases');
    expect(contentText(result)).not.toContain('UniProt release');
  });
});

/**
 * Mapped text renders as itself in content[] (#59): every table cell is escaped (a
 * PATRIC ID's `|` included), so are the inactive targets' source IDs and reasons and
 * the unmapped IDs, while the target accessions stay as written; the running ticket
 * and the completed-page continuation render as code spans an agent copies back, in
 * the status lines and the notice alike. structuredContent keeps every value raw.
 * The escaping rule itself is tabled in protein-format.test.ts.
 */
describe('mapIds Markdown-shaped mapped text (#59, through runToolContract)', () => {
  /** A page whose every mapped string is `text(field)`; the inactive targets' accessions are identifiers. */
  const page = (text: (field: number) => string): IdMappingResult => ({
    status: 'finished',
    results: [
      {
        from: text(0),
        to: text(1),
        entryName: text(2),
        reviewed: true,
        organism: { taxonId: 9606, scientificName: text(3) },
        gene: text(4),
      },
      {
        from: text(5),
        to: 'Q9ZZZ9',
        inactive: { reason: 'DELETED', deletedReason: text(6), uniParcId: 'UPI000008B5B6' },
      },
      { from: text(7), to: 'Q13140', inactive: { reason: text(8), replacedBy: ['P02768'] } },
    ],
    failedIds: [text(9), text(10)],
    continuation: { jobId: 'job_1', cursor: text(11) },
  });

  async function render(result: IdMappingResult) {
    resumeMappingPageMock.mockResolvedValue(result);
    const call = await runToolContract(mapIds, {
      continuation: { jobId: 'job_1', cursor: 'cursor-1' },
    });
    expect(call.isError).toBeFalsy();
    return call;
  }

  it("keeps a PATRIC ID's | inside its table cell (reproduction)", async () => {
    // As rest.uniprot.org maps P0A7V8 and P0AEX9 to PATRIC (captured 2026-12-03).
    const text = contentText(
      await render({
        status: 'finished',
        results: [
          { from: 'P0A7V8', to: 'fig|1411691.4.peg.3435' },
          { from: 'P0AEX9', to: 'fig|1411691.4.peg.2677' },
        ],
        failedIds: ['P04637'],
      }),
    );

    expect(tableRows(text)).toEqual([
      ['From', 'To'],
      ['P0A7V8', 'fig|1411691.4.peg.3435'],
      ['P0AEX9', 'fig|1411691.4.peg.2677'],
    ]);
  });

  it.each(MARKDOWN_SHAPED)('renders %j in every mapped field as text', async (value) => {
    const plain = contentText(await render(page(placeholder)));
    const shapedResult = await render(page(() => value));
    const shaped = contentText(shapedResult);

    const values = new Map<string, string>(
      Array.from({ length: 12 }, (_, field) => [placeholder(field), value]),
    );
    // The continuation renders as its JSON in a code span, so the cursor reads back JSON-encoded.
    values.set(placeholder(11), JSON.stringify(value).slice(1, -1));
    expectReadsBackAsValues(plain, shaped, values);
    expect(tableRows(shaped)[1]).toEqual([
      value,
      value,
      value,
      'true',
      `${value} [taxon 9606]`,
      value,
    ]);
    expect(markupIn(shaped)).toContain('code_inline');
    // The inactive targets' accessions and pointers are interpolated as written.
    for (const id of ['Q9ZZZ9 was deleted', 'UPI000008B5B6', '→ Q13140 is inactive', 'P02768']) {
      expect(shaped).toContain(id);
    }
    // structuredContent carries every value raw.
    const out = shapedResult.structuredContent as {
      results: { from: string; to: string }[];
      unmappedIds?: string[];
      continuation?: { cursor: string };
    };
    expect(out.results[0]).toMatchObject({ from: value, to: value, gene: value });
    expect(out.unmappedIds).toEqual([value, value]);
    expect(out.continuation?.cursor).toBe(value);
  });

  it('renders the running ticket as a code span in the status line and the notice', async () => {
    // A ticket of UniProt's job-id shape whose underscores an escaper would mark.
    resumeMappingMock.mockResolvedValue({ status: 'running', ticket: '_job__1_' });
    const result = await runToolContract(mapIds, { ticket: '_job__1_' });
    const text = contentText(result);

    expect((result.structuredContent as { notice?: string }).notice).toBe(
      'Mapping job still running after the inline budget. Re-call with ticket "_job__1_" to keep polling it.',
    );
    expect(text).toContain('**Ticket:** `_job__1_` (re-call with this to poll the running job)');
    expect(text).toContain(
      '\n> Mapping job still running after the inline budget. Re-call with ticket "`_job__1_`" to keep polling it.',
    );
    expect(markupIn(text).filter((type) => type === 'code_inline')).toHaveLength(2);
    expect(readBack(text)).toContain('Re-call with ticket "_job__1_" to keep polling it.');
  });

  it('escapes the notice at render time, keeping structuredContent.notice raw', async () => {
    const result = await render({ status: 'finished', results: [], failedIds: ['*x*'] });
    const notice = (result.structuredContent as { notice?: string }).notice ?? '';
    expect(notice).toMatch(/^Completed result page contains no mappings/);
    expect(contentText(result)).toContain(`\n> ${notice}`);
    expect(contentText(result)).toContain('**Unmapped IDs:** \\*x\\*');

    // Text another notice carries is escaped wherever the ticket's quotes are absent.
    const renderNotice = required(mapIds.enrichmentTrailer?.notice?.render, 'notice render');
    const quoted = renderNotice('*x* [a](b) <b> | &amp;\n- y');
    expect(markupIn(quoted)).toEqual([]);
    expect(readBack(quoted)).toBe('*x* [a](b) <b> | &amp;\n- y');
  });
});
