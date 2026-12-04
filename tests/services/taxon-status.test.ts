/**
 * @fileoverview The best-effort taxon status lookup (#56). `UniProtService.taxonStatus`
 *   runs over the real fetchWithTimeout and withRetry on a stubbed `fetch`, so the one
 *   attempt, the 303 hop to a merge successor, the OPTIONAL_READ_MS deadline, and caller
 *   cancellation are the production paths — `tests/services/uniprot-service.test.ts`
 *   makes withRetry a pass-through, where a retry could never show. Then the advice
 *   `taxonStatusAdvice` renders for each status and caller input name.
 * @module tests/services/taxon-status.test
 */

import { JsonRpcErrorCode, McpError, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type TaxonStatus, taxonStatusAdvice } from '@/services/uniprot/taxon-status.js';
import { UniProtService } from '@/services/uniprot/uniprot-service.js';
import {
  INACTIVE_TAXA,
  rejectUnmockedFetch,
  requestedUrls,
  routeUpstream,
  upstreamRedirect,
  upstreamResponse,
} from '../helpers.js';

let service: UniProtService;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(rejectUnmockedFetch));
  service = new UniProtService({} as never, {} as never);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/**
 * Answer `/taxonomy/<id>` requests through `route`; every other request to the
 * upstream answers an empty 200, so no request is hidden behind a rejection.
 */
function upstream(route: (url: URL) => Response | undefined) {
  const fetchStub = routeUpstream((url) => route(url) ?? upstreamResponse(200, { results: [] }));
  vi.stubGlobal('fetch', fetchStub);
  return fetchStub;
}

/** The path and query of every request a stub saw, in order. */
const sent = (fetchStub: ReturnType<typeof routeUpstream>) =>
  requestedUrls(fetchStub).map((url) => `${url.pathname}${url.search}`);

/** `/taxonomy/12` redirects to its successor, which `/taxonomy/74109` serves. */
const taxa = (url: URL) =>
  url.pathname === '/taxonomy/12'
    ? upstreamRedirect(INACTIVE_TAXA.mergedLocation, INACTIVE_TAXA.merged)
    : url.pathname === '/taxonomy/74109'
      ? upstreamResponse(200, INACTIVE_TAXA.successor)
      : url.pathname === '/taxonomy/3'
        ? upstreamResponse(200, INACTIVE_TAXA.deleted)
        : url.pathname === '/taxonomy/987654321'
          ? upstreamResponse(
              404,
              {
                url: 'http://rest.uniprot.org/taxonomy/987654321',
                messages: ['Resource not found'],
              },
              'Not Found',
            )
          : undefined;

/** A `fetch` that never answers, rejecting with its signal's reason once that aborts. */
function hangingFetch() {
  return vi.fn(
    (_input: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
  );
}

describe('UniProtService.taxonStatus — what UniProt taxonomy says of the ID (#56)', () => {
  it.each<[string, number, TaxonStatus, string[]]>([
    [
      'an active taxon',
      74109,
      { taxonId: 74109, status: 'active' },
      ['/taxonomy/74109?format=json'],
    ],
    [
      'a merged taxon, through the real 303 hop to its successor',
      12,
      { taxonId: 12, status: 'merged', successor: 74109 },
      ['/taxonomy/12?format=json', '/taxonomy/74109?from=12'],
    ],
    [
      'a deleted taxon (its stub, served 200)',
      3,
      { taxonId: 3, status: 'deleted' },
      ['/taxonomy/3?format=json'],
    ],
    [
      'an ID UniProt has no record of (404)',
      987654321,
      { taxonId: 987654321, status: 'no_record' },
      ['/taxonomy/987654321?format=json'],
    ],
  ])('reads %s', async (_, taxonId, status, requests) => {
    const fetchStub = upstream(taxa);
    await expect(service.taxonStatus(taxonId, createMockContext())).resolves.toEqual(status);
    expect(sent(fetchStub)).toEqual(requests);
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ['a 503', () => upstreamResponse(503, 'Service Unavailable', 'Service Unavailable')],
    ['a 500', () => upstreamResponse(500, { messages: ['Internal error'] }, 'Server Error')],
    [
      'a 429 asking to retry after a second',
      () =>
        new Response('Too Many Requests', {
          status: 429,
          statusText: 'Too Many Requests',
          headers: { 'retry-after': '1' },
        }),
    ],
    [
      'a 200 HTML maintenance page',
      () =>
        new Response('<!DOCTYPE html><html><body>Down for maintenance</body></html>', {
          headers: { 'content-type': 'text/html' },
        }),
    ],
    ['a malformed JSON body', () => upstreamResponse(200, '{"taxonId": 12, "scie')],
    [
      'a stub of an inactive type UniProt does not publish',
      () =>
        upstreamResponse(200, {
          taxonId: 12,
          inactiveReason: { inactiveReasonType: 'SUPPRESSED', mergedTo: 0 },
        }),
    ],
    [
      'a 200 record with neither a name nor an inactive reason',
      () => upstreamResponse(200, { taxonId: 12, rank: 'species' }),
    ],
    ['a network failure', () => Promise.reject(new TypeError('fetch failed'))],
  ])('reads %s as unavailable after one attempt, never retried', async (_, answer) => {
    const fetchStub = vi.fn((input: unknown) =>
      new URL(String(input)).pathname === '/taxonomy/12'
        ? answer()
        : Promise.resolve(upstreamResponse(200, { results: [] })),
    );
    vi.stubGlobal('fetch', fetchStub);
    await expect(service.taxonStatus(12, createMockContext())).resolves.toEqual({
      taxonId: 12,
      status: 'unavailable',
    });
    expect(fetchStub.mock.calls.map(([input]) => String(input))).toEqual([
      'https://rest.uniprot.org/taxonomy/12?format=json',
    ]);
  });

  it('fails a 200 record with neither a name nor an inactive reason as unreadable, never as an inactive taxon', async () => {
    upstream((url) =>
      url.pathname === '/taxonomy/9018' ? upstreamResponse(200, { taxonId: 9018 }) : undefined,
    );
    const read = service.getTaxonById(9018, createMockContext());
    await expect(read).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: 'UniProt returned taxon 9018 with neither a name nor an inactive reason.',
    });
  });

  it('reads a hung lookup as unavailable once OPTIONAL_READ_MS (2 s) elapses, and not before', async () => {
    vi.useFakeTimers();
    const fetchStub = hangingFetch();
    vi.stubGlobal('fetch', fetchStub);
    let settled: TaxonStatus | undefined;
    const lookup = service.taxonStatus(12, createMockContext()).then((status) => {
      settled = status;
      return status;
    });

    await vi.advanceTimersByTimeAsync(1_999);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await expect(lookup).resolves.toEqual({ taxonId: 12, status: 'unavailable' });
    expect(fetchStub).toHaveBeenCalledTimes(1);
    const init = fetchStub.mock.calls[0]?.[1];
    expect(init?.signal?.aborted).toBe(true);
  });

  it('propagates a caller cancellation mid-read, even when its reason reads as an upstream failure', async () => {
    vi.stubGlobal('fetch', hangingFetch());
    const caller = new AbortController();
    const lookup = service.taxonStatus(12, createMockContext({ signal: caller.signal }));
    caller.abort(serviceUnavailable('UniProt is unavailable.'));

    const err = await lookup.then(
      (status) => {
        throw new Error(`Expected the lookup to reject, but it resolved ${JSON.stringify(status)}`);
      },
      (reason: unknown) => reason,
    );
    expect(err).toBeInstanceOf(McpError);
    expect((err as McpError).code).toBe(JsonRpcErrorCode.RequestCancelled);
  });

  it('propagates a cancellation that arrived before the read, never reading its upstream-looking reason as unavailable', async () => {
    // As `fetch` does, an already-aborted signal rejects the request with its reason.
    const fetchStub = vi.fn((_input: unknown, init?: RequestInit) =>
      init?.signal?.aborted
        ? Promise.reject(init.signal.reason)
        : Promise.resolve(upstreamResponse(200, INACTIVE_TAXA.successor)),
    );
    vi.stubGlobal('fetch', fetchStub);
    const caller = new AbortController();
    caller.abort(serviceUnavailable('UniProt is unavailable.'));

    await expect(
      service.taxonStatus(74109, createMockContext({ signal: caller.signal })),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });
});

describe('taxonStatusAdvice — the sentence each status adds to an empty taxon-filtered result (#56)', () => {
  it.each<[TaxonStatus, { sentence: string; replacesAdvice: boolean } | undefined]>([
    [{ taxonId: 74109, status: 'active' }, undefined],
    [
      { taxonId: 12, status: 'merged', successor: 74109 },
      {
        sentence: 'Taxon 12 was merged into 74109. Retry with organism_id 74109.',
        replacesAdvice: true,
      },
    ],
    [
      { taxonId: 3, status: 'deleted' },
      { sentence: 'Taxon 3 was deleted from UniProt taxonomy.', replacesAdvice: true },
    ],
    [
      { taxonId: 987654321, status: 'no_record' },
      { sentence: 'UniProt taxonomy has no taxon 987654321.', replacesAdvice: true },
    ],
    [
      { taxonId: 12, status: 'unavailable' },
      {
        sentence: 'Whether taxon 12 is still active could not be checked.',
        replacesAdvice: false,
      },
    ],
  ])('renders %j for organism_id as %j', (status, advice) => {
    expect(taxonStatusAdvice(status, 'organism_id')).toEqual(advice);
  });

  it.each(['taxon_id', 'tax_id'] as const)('names %s in the merged retry', (input) => {
    expect(taxonStatusAdvice({ taxonId: 12, status: 'merged', successor: 74109 }, input)).toEqual({
      sentence: `Taxon 12 was merged into 74109. Retry with ${input} 74109.`,
      replacesAdvice: true,
    });
  });
});
