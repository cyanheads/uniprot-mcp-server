/**
 * @fileoverview Taxonomy name resolution shares one deadline across candidate pages.
 * @module tests/services/taxonomy-deadline.test
 */
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { getTaxonomy } from '@/mcp-server/tools/definitions/uniprot-get-taxonomy.tool.js';
import { initUniProtService, UniProtService } from '@/services/uniprot/uniprot-service.js';
import { contentText, errorEnvelope } from '../helpers.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(['service', 'tool'])(
  'returns incomplete candidates through %s after its deadline',
  async (surface) => {
    const deadline = new AbortController();
    const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
      ms === 45_000 ? deadline.signal : originalTimeout(ms),
    );
    const next = 'https://rest.uniprot.org/taxonomy/search?cursor=remaining';
    const fetchStub = vi
      .fn()
      .mockResolvedValueOnce(
        // A projected search row for an inactive taxon is its taxonId alone, never a suggestion.
        new Response(
          JSON.stringify({
            results: [{ taxonId: 12 }, { taxonId: 9606, scientificName: 'Homo sapiens' }],
          }),
          { headers: { link: `<${next}>; rel="next"` } },
        ),
      )
      .mockImplementationOnce((_url: unknown, options: RequestInit) => {
        deadline.abort(new DOMException('Lookup deadline reached', 'TimeoutError'));
        if (options.signal?.aborted) return Promise.reject(options.signal.reason);
        return Promise.resolve(
          new Response(
            JSON.stringify({ results: [{ taxonId: 999, scientificName: 'Homo sapiens' }] }),
          ),
        );
      });
    vi.stubGlobal('fetch', fetchStub);
    if (surface === 'service') {
      const service = new UniProtService({} as never, {} as never);
      // No tool accepts a candidate-search URL as a continuation, so the message names none.
      await expect(
        service.getTaxonByName('Homo sapiens', createMockContext()),
      ).rejects.toMatchObject({
        data: { reason: 'incomplete_candidates' },
        message:
          'Taxonomy name matching exceeded its 45-second lookup budget before all candidates were checked. Narrow the name or use taxon_id. Incomplete suggestions from the last completed page: 9606: Homo sapiens.',
      });
    } else {
      initUniProtService({} as never, {} as never);
      const result = await runToolContract(getTaxonomy, { name: 'Homo sapiens' });
      const envelope = errorEnvelope(result);
      expect(envelope.data).toMatchObject({ reason: 'incomplete_candidates' });
      expect((envelope.data?.recovery as { hint?: string } | undefined)?.hint).toBe(
        'Use a candidate taxon_id listed in the message, or retry with a narrower name.',
      );
      const text = contentText(result);
      expect(text).not.toContain(next);
      expect(text).not.toContain('rest.uniprot.org');
      expect(text).not.toContain('undefined');
      expect(text).toContain('9606: Homo sapiens');
      expect(text).toContain(
        'Recovery: Use a candidate taxon_id listed in the message, or retry with a narrower name.',
      );
    }
    expect(fetchStub).toHaveBeenCalledTimes(2);
  },
);

it('lists at most 25 of the last completed page, stating how many it held', async () => {
  const deadline = new AbortController();
  const originalTimeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 45_000 ? deadline.signal : originalTimeout(ms),
  );
  const rows = Array.from({ length: 30 }, (_, i) => ({
    taxonId: 40001 + i,
    scientificName: `Homo sapiens strain ${i + 1}`,
  }));
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ results: rows }), {
          headers: { link: '<https://rest.uniprot.org/taxonomy/search?cursor=p2>; rel="next"' },
        }),
      )
      .mockImplementationOnce((_url: unknown, options: RequestInit) => {
        deadline.abort(new DOMException('Lookup deadline reached', 'TimeoutError'));
        return Promise.reject(options.signal?.reason);
      }),
  );
  const service = new UniProtService({} as never, {} as never);
  await expect(service.getTaxonByName('Homo sapiens', createMockContext())).rejects.toMatchObject({
    data: { reason: 'incomplete_candidates' },
    message: `Taxonomy name matching exceeded its 45-second lookup budget before all candidates were checked. Narrow the name or use taxon_id. Incomplete suggestions from the last completed page, the first 25 of its 30 candidates: ${rows
      .slice(0, 25)
      .map((t) => `${t.taxonId}: ${t.scientificName}`)
      .join('; ')}.`,
  });
});
