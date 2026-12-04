/**
 * @fileoverview Tests for the uniprot_get_taxonomy tool — handler behavior with
 *   a stubbed UniProtService: the missing_identifier and not_found ctx.fail
 *   contracts (the not_found regression — a service NotFound from either the
 *   by-id or by-name path must surface as data.reason === 'not_found', not a
 *   leaked raw throw), by-id vs by-name dispatch, the include_children branch,
 *   and format() rendering.
 * @module tests/tools/uniprot-get-taxonomy.tool.test
 */

import { JsonRpcErrorCode, notFound, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, getEnrichment, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Taxon, TaxonChild } from '@/services/uniprot/types.js';
import {
  contentText,
  errorEnvelope,
  expectMcpError,
  INACTIVE_TAXA,
  rejectUnmockedFetch,
  requestedUrls,
  required,
  routeUpstream,
  upstreamRedirect,
  upstreamResponse,
} from '../helpers.js';
import { markupIn, readBack } from '../markdown-read-back.js';
import { expectReadsBackAsValues, MARKDOWN_SHAPED, placeholder } from '../markdown-shaped.js';
import { released } from '../release-headers.js';

const getTaxonByIdMock = vi.fn();
const getTaxonByNameMock = vi.fn();
const getChildrenMock = vi.fn();

// Only the accessor is stubbed; the module's error predicates stay real.
vi.mock('@/services/uniprot/uniprot-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/uniprot/uniprot-service.js')>()),
  getUniProtService: () => ({
    getTaxonById: getTaxonByIdMock,
    getTaxonByName: getTaxonByNameMock,
    getChildren: getChildrenMock,
  }),
}));

const { getTaxonomy } = await import('@/mcp-server/tools/definitions/uniprot-get-taxonomy.tool.js');

const human: Taxon = {
  taxonId: 9606,
  scientificName: 'Homo sapiens',
  commonName: 'Human',
  mnemonic: 'HUMAN',
  rank: 'species',
  parent: { taxonId: 9605, scientificName: 'Homo' },
  lineage: [
    { taxonId: 2759, scientificName: 'Eukaryota', rank: 'superkingdom' },
    { taxonId: 9605, scientificName: 'Homo', rank: 'genus' },
  ],
  otherNames: ['Homo sapiens Linnaeus, 1758'],
};

/** The real service, for tests that drive upstream responses through its parsing and error mapping. */
const { UniProtService } = await vi.importActual<
  typeof import('@/services/uniprot/uniprot-service.js')
>('@/services/uniprot/uniprot-service.js');
const realService = new UniProtService({} as never, {} as never);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(rejectUnmockedFetch));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getTaxonomy', () => {
  it.each([
    [
      'SARS-CoV-2',
      [{ taxonId: 3092168, scientificName: 'SARS-CoV-2 pseudovirus' }],
      'no_exact_match',
    ],
    [
      'shared',
      [
        { taxonId: 1, scientificName: 'shared' },
        { taxonId: 2, scientificName: 'shared' },
      ],
      'ambiguous_name',
    ],
  ])(
    'preserves %s candidate guidance and recovery on both surfaces',
    async (name, results, reason) => {
      vi.stubGlobal(
        'fetch',
        routeUpstream(() => upstreamResponse(200, { results })),
      );
      getTaxonByNameMock.mockImplementation(realService.getTaxonByName.bind(realService));
      const result = await runToolContract(getTaxonomy, { name });
      const error = errorEnvelope(result);
      expect(result.isError).toBe(true);
      expect(error.data).toMatchObject({ reason });
      const text = contentText(result);
      expect(text).toContain(`reason ${reason}`);
      expect(text).toContain('Recovery:');
      for (const candidate of results) {
        expect(error.message).toContain(String(candidate.taxonId));
        expect(text).toContain(candidate.scientificName);
        expect(text).toContain(String(candidate.taxonId));
      }
    },
  );

  it('resolves a common name through the real service and formats the selected taxon', async () => {
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) =>
        url.pathname === '/taxonomy/9606'
          ? upstreamResponse(200, {
              taxonId: 9606,
              scientificName: 'Homo sapiens',
              commonName: 'Human',
            })
          : upstreamResponse(200, {
              results: [
                { taxonId: 10359, scientificName: 'Human cytomegalovirus' },
                { taxonId: 9606, scientificName: 'Homo sapiens', commonName: 'Human' },
              ],
            }),
      ),
    );
    getTaxonByNameMock.mockImplementation(realService.getTaxonByName.bind(realService));
    const result = await runToolContract(getTaxonomy, { name: 'human' });
    expect(result.structuredContent).toMatchObject({ taxon: { taxonId: 9606 } });
    expect(contentText(result)).toContain('Homo sapiens (Human) — taxon 9606');
  });
  it.each([{ taxon_id: 9606 }, { name: 'Homo sapiens' }])(
    'renders every alternative name for %j',
    async (input) => {
      const names = Array.from({ length: 13 }, (_, i) => `Name ${i}`);
      names[11] = 'Name [literal] *value* _under_ `tick` <tag> & value';
      getTaxonByIdMock.mockResolvedValue({ ...human, otherNames: names });
      getTaxonByNameMock.mockResolvedValue({ ...human, otherNames: names });
      const result = await runToolContract(getTaxonomy, input);
      expect(result.structuredContent).toMatchObject({ taxon: { otherNames: names } });
      expect(
        contentText(result)
          .split('\n')
          .find((line) => line.startsWith('**Other names:**')),
      ).toBe(
        '**Other names:** `Name 0`; `Name 1`; `Name 2`; `Name 3`; `Name 4`; `Name 5`; `Name 6`; `Name 7`; `Name 8`; `Name 9`; `Name 10`; ``Name [literal] *value* _under_ `tick` <tag> & value``; `Name 12`',
      );
    },
  );
  it.each([undefined, []])('preserves sparse alternative names %j', async (otherNames) => {
    getTaxonByIdMock.mockResolvedValue({ ...human, otherNames });
    const result = await runToolContract(getTaxonomy, { taxon_id: 9606 });
    expect(result.isError).toBeFalsy();
    expect(
      (result.structuredContent as { taxon: { otherNames?: string[] } }).taxon.otherNames,
    ).toEqual(otherNames);
    expect(contentText(result)).not.toContain('**Other names:**');
  });
  it('bounds taxon_id to safe integers at the schema, below the ids UniProt cannot parse', async () => {
    // UniProt answers 400 only past its long range; the int schema stops far below it.
    const result = await runToolContract(getTaxonomy, { taxon_id: 1e20 });
    expect(errorEnvelope(result).data).toMatchObject({ reason: 'invalid_arguments' });
    expect(getTaxonByIdMock).not.toHaveBeenCalled();
    expect(getTaxonomy.input.safeParse({ taxon_id: Number.MAX_SAFE_INTEGER }).success).toBe(true);
  });

  it('throws missing_identifier when neither taxon_id nor name is provided', async () => {
    const ctx = createMockContext({ errors: getTaxonomy.errors });
    const input = getTaxonomy.input.parse({});
    await expect(getTaxonomy.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'missing_identifier' },
    });
    expect(getTaxonByIdMock).not.toHaveBeenCalled();
    expect(getTaxonByNameMock).not.toHaveBeenCalled();
  });

  it('treats a whitespace-only name as absent', async () => {
    const ctx = createMockContext({ errors: getTaxonomy.errors });
    const input = getTaxonomy.input.parse({ name: '   ' });
    await expect(getTaxonomy.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'missing_identifier' },
    });
  });

  it('throws conflicting_identifier when both taxon_id and name are provided', async () => {
    // The tool tells callers to provide exactly one — contradictory identifiers must
    // be rejected, not silently resolved down the taxon_id path (which would answer
    // the wrong organism relative to the caller's intent).
    const ctx = createMockContext({ errors: getTaxonomy.errors });
    const input = getTaxonomy.input.parse({ taxon_id: 9606, name: 'Mus musculus' });
    await expect(getTaxonomy.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'conflicting_identifier' },
    });
    expect(getTaxonByIdMock).not.toHaveBeenCalled();
    expect(getTaxonByNameMock).not.toHaveBeenCalled();
  });

  it('treats a whitespace-only name alongside a taxon_id as non-conflicting', async () => {
    // A form client may submit name:"" with a real taxon_id — that is the taxon_id
    // path, not a conflict.
    getTaxonByIdMock.mockResolvedValue(human);
    const ctx = createMockContext({ errors: getTaxonomy.errors });
    const input = getTaxonomy.input.parse({ taxon_id: 9606, name: '   ' });

    const result = await getTaxonomy.handler(input, ctx);
    expect(getTaxonByIdMock).toHaveBeenCalledWith(9606, ctx);
    expect(result.taxon.taxonId).toBe(9606);
  });

  it('routes a by-id NotFound through ctx.fail("not_found") with a clean typed error', async () => {
    getTaxonByIdMock.mockRejectedValue(
      notFound('No taxonomy record for taxon ID 99999999.', { taxonId: 99999999 }),
    );
    const ctx = createMockContext({ errors: getTaxonomy.errors });
    const input = getTaxonomy.input.parse({ taxon_id: 99999999 });

    const err = await expectMcpError(getTaxonomy.handler(input, ctx));
    expect(err.code).toBe(JsonRpcErrorCode.NotFound);
    expect(err.data).toMatchObject({ reason: 'not_found' });

    // The framework fills the declared recovery hint onto the envelope.
    const result = await runToolContract(getTaxonomy, { taxon_id: 99999999 });
    const envelope = (
      result.structuredContent as { error?: { data?: { recovery?: { hint?: string } } } }
    ).error;
    expect(envelope?.data?.recovery?.hint).toBe(
      'Check the spelling or the NCBI taxon ID and try again.',
    );
  });

  it('lets a non-404 lookup failure bubble with its own code, not as not_found', async () => {
    getTaxonByIdMock.mockRejectedValue(
      serviceUnavailable('uniprot.getTaxonById failed upstream (-32000).'),
    );
    const result = await runToolContract(getTaxonomy, { taxon_id: 9606 });
    const envelope = errorEnvelope(result);
    expect(envelope.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(envelope.message).toBe('uniprot.getTaxonById failed upstream (-32000).');
    expect(envelope.data?.reason).toBeUndefined();
  });

  it('lets a children-page outage bubble untyped, not as invalid_cursor, even with a cursor', async () => {
    getTaxonByIdMock.mockResolvedValue(human);
    getChildrenMock.mockRejectedValue(
      serviceUnavailable('uniprot.getChildren failed upstream (-32000).'),
    );
    const result = await runToolContract(getTaxonomy, {
      taxon_id: 9606,
      include_children: true,
      cursor: '9606.c2',
    });
    const envelope = errorEnvelope(result);
    expect(envelope.code).toBe(JsonRpcErrorCode.ServiceUnavailable);
    expect(envelope.message).toBe('uniprot.getChildren failed upstream (-32000).');
    expect(envelope.data?.reason).toBeUndefined();
    expect(getChildrenMock).toHaveBeenCalledWith(9606, { cursor: 'c2' }, expect.anything());
  });

  it('format() renders each lineage ancestor with its common name when UniProt has one', () => {
    const blocks = getTaxonomy.format!({
      taxon: { taxonId: 9606, scientificName: 'Homo sapiens', rank: 'species' },
      lineage: [
        { taxonId: 2759, scientificName: 'Eukaryota', commonName: 'eukaryotes', rank: 'domain' },
        { taxonId: 9604, scientificName: 'Hominidae', commonName: 'great apes', rank: 'family' },
        { taxonId: 9605, scientificName: 'Homo', rank: 'genus' },
      ],
    });
    const lines = blocks
      .map((b) => (b.type === 'text' ? b.text : ''))
      .join('\n')
      .split('\n');
    expect(lines).toContain(
      '**Lineage:** Eukaryota (eukaryotes) [2759, domain] > Hominidae (great apes) [9604, family] > Homo [9605, genus]',
    );
  });

  it('routes a by-name NotFound through ctx.fail("not_found")', async () => {
    getTaxonByNameMock.mockRejectedValue(
      notFound('No taxonomy record matched the name "Nonexistus organismus".'),
    );
    const ctx = createMockContext({ errors: getTaxonomy.errors });
    const input = getTaxonomy.input.parse({ name: 'Nonexistus organismus' });

    const err = await expectMcpError(getTaxonomy.handler(input, ctx));
    expect(err.code).toBe(JsonRpcErrorCode.NotFound);
    expect(err.data).toMatchObject({ reason: 'not_found' });
    expect(getTaxonByNameMock).toHaveBeenCalledWith('Nonexistus organismus', ctx);
  });

  it('resolves by taxon_id and splits lineage out of the taxon record', async () => {
    getTaxonByIdMock.mockResolvedValue(human);
    const ctx = createMockContext({ errors: getTaxonomy.errors });
    const input = getTaxonomy.input.parse({ taxon_id: 9606 });

    const result = await getTaxonomy.handler(input, ctx);
    expect(getTaxonByIdMock).toHaveBeenCalledWith(9606, ctx);
    expect(result.taxon.taxonId).toBe(9606);
    expect(result.lineage).toHaveLength(2);
    // lineage is hoisted to the top level, not nested on taxon.
    expect((result.taxon as Record<string, unknown>).lineage).toBeUndefined();
    expect(result.children).toBeUndefined();
    expect(result).toEqual(expect.schemaMatching(getTaxonomy.output));
  });

  it('resolves by name when no taxon_id is given', async () => {
    getTaxonByNameMock.mockResolvedValue(human);
    const ctx = createMockContext({ errors: getTaxonomy.errors });
    const input = getTaxonomy.input.parse({ name: 'Homo sapiens' });

    await getTaxonomy.handler(input, ctx);
    expect(getTaxonByNameMock).toHaveBeenCalledWith('Homo sapiens', ctx);
    expect(getTaxonByIdMock).not.toHaveBeenCalled();
  });

  it('fetches children and enriches childCount when include_children is true', async () => {
    getTaxonByIdMock.mockResolvedValue(human);
    const children: TaxonChild[] = [
      { taxonId: 63221, scientificName: 'Homo sapiens neanderthalensis', rank: 'subspecies' },
    ];
    getChildrenMock.mockResolvedValue({ children, totalChildren: 1 });
    const ctx = createMockContext({ errors: getTaxonomy.errors });
    const input = getTaxonomy.input.parse({ taxon_id: 9606, include_children: true });

    const result = await getTaxonomy.handler(input, ctx);
    expect(getChildrenMock).toHaveBeenCalledWith(9606, {}, ctx);
    expect(getTaxonomy.output.parse(result).children).toEqual(children);
    expect(getEnrichment(ctx)).toMatchObject({ childCount: 1, totalChildren: 1 });
  });

  it('treats an empty-string cursor as absent (form-client payload)', async () => {
    getTaxonByIdMock.mockResolvedValue(human);
    getChildrenMock.mockResolvedValue({ children: [], totalChildren: 0 });
    const ctx = createMockContext({ errors: getTaxonomy.errors });
    const input = getTaxonomy.input.parse({ taxon_id: 9606, include_children: true, cursor: '' });

    await getTaxonomy.handler(input, ctx);
    expect(getChildrenMock).toHaveBeenCalledWith(9606, {}, ctx);
  });

  it('does not call getChildren when include_children is false', async () => {
    getTaxonByIdMock.mockResolvedValue(human);
    const ctx = createMockContext({ errors: getTaxonomy.errors });
    const input = getTaxonomy.input.parse({ taxon_id: 9606 });

    await getTaxonomy.handler(input, ctx);
    expect(getChildrenMock).not.toHaveBeenCalled();
  });

  it('format() renders the lineage, rank, and parent', () => {
    const blocks = getTaxonomy.format!({
      taxon: {
        taxonId: 9606,
        scientificName: 'Homo sapiens',
        commonName: 'Human',
        mnemonic: 'HUMAN',
        rank: 'species',
        parent: { taxonId: 9605, scientificName: 'Homo' },
        otherNames: ['Homo sapiens Linnaeus, 1758'],
      },
      lineage: human.lineage,
    });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain('Homo sapiens');
    expect(text).toContain('species');
    expect(text).toContain('HUMAN');
    expect(text).toContain('Eukaryota');
    expect(text).toContain('9605'); // parent + lineage taxon id
  });

  it('format() renders children when present', () => {
    const blocks = getTaxonomy.format!({
      taxon: { taxonId: 9606, scientificName: 'Homo sapiens', rank: 'species' },
      lineage: [],
      children: [
        { taxonId: 63221, scientificName: 'Homo sapiens neanderthalensis', rank: 'subspecies' },
      ],
    });
    const text = blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    expect(text).toContain('Children (1)');
    expect(text).toContain('neanderthalensis');
  });
});

describe('getTaxonomy include_children paging (real service, through runToolContract)', () => {
  /** A raw child taxon as taxonomy/search returns it; `rank` is absent on some rows. */
  const rawChild = (taxonId: number, name: string, rank?: string) => ({
    taxonId,
    scientificName: name,
    ...(rank ? { rank } : {}),
  });

  /** A raw taxonomy record for the by-id lookup. */
  const rawTaxon = (taxonId: number, name: string, rank: string) => ({
    taxonId,
    scientificName: name,
    rank,
    lineage: [{ taxonId: 131567, scientificName: 'cellular organisms', rank: 'no rank' }],
  });

  /** One taxonomy/search page as UniProt sends it: x-total-results plus a Link cursor when more remain. */
  const childrenPage = (parent: number, rows: object[], total: number, next?: string) => {
    const response = upstreamResponse(200, { results: rows });
    response.headers.set('x-total-results', String(total));
    if (next) {
      response.headers.set(
        'link',
        `<https://rest.uniprot.org/taxonomy/search?format=json&query=parent%3A${parent}&cursor=${next}&size=100>; rel="next"`,
      );
    }
    return response;
  };

  /** Stub UniProt with one taxon record and its children pages keyed by cursor ('' = first page). */
  function upstreamTaxon(
    record: object & { taxonId: number },
    pages: Record<string, () => Response>,
  ) {
    const fetchStub = routeUpstream((url) => {
      if (url.pathname === `/taxonomy/${record.taxonId}`) return upstreamResponse(200, record);
      if (url.pathname !== '/taxonomy/search') return;
      return pages[url.searchParams.get('cursor') ?? '']?.();
    });
    vi.stubGlobal('fetch', fetchStub);
    getTaxonByIdMock.mockImplementation(realService.getTaxonById.bind(realService));
    getChildrenMock.mockImplementation(realService.getChildren.bind(realService));
    return fetchStub;
  }

  const homoChildren = [
    rawChild(9606, 'Homo sapiens', 'species'),
    rawChild(63221, 'Homo sapiens neanderthalensis', 'subspecies'),
    rawChild(741158, "Homo sapiens subsp. 'Denisova'", 'subspecies'),
    rawChild(2813598, 'Homo sp.'),
  ];

  it("returns a small taxon's children with the true total and no cursor or truncation fields (characterization)", async () => {
    const fetchStub = upstreamTaxon(rawTaxon(9605, 'Homo', 'genus'), {
      '': () => childrenPage(9605, homoChildren, 4),
    });

    const result = await runToolContract(getTaxonomy, { taxon_id: 9605, include_children: true });
    expect(result.isError).toBeFalsy();
    const out = result.structuredContent as { children: TaxonChild[] } & Record<string, unknown>;
    expect(out.children).toEqual([
      { taxonId: 9606, scientificName: 'Homo sapiens', rank: 'species' },
      { taxonId: 63221, scientificName: 'Homo sapiens neanderthalensis', rank: 'subspecies' },
      { taxonId: 741158, scientificName: "Homo sapiens subsp. 'Denisova'", rank: 'subspecies' },
      { taxonId: 2813598, scientificName: 'Homo sp.', rank: 'no rank' },
    ]);
    expect(out).toMatchObject({ childCount: 4, totalChildren: 4 });
    for (const key of ['cursor', 'truncated', 'shown', 'cap', 'notice']) {
      expect(out).not.toHaveProperty(key);
    }
    const text = contentText(result);
    expect(text).toContain('## Children (4)');
    for (const c of out.children)
      expect(text).toContain(`- ${c.scientificName} [${c.taxonId}] (${c.rank})`);
    expect(text).toContain('**totalChildren:** 4');
    expect(text).not.toMatch(/cursor|truncated/i);
    const search = requestedUrls(fetchStub).find((u) => u.pathname === '/taxonomy/search');
    expect(search?.searchParams.get('query')).toBe('parent:9605');
    expect(search?.searchParams.get('size')).toBe('100');
  });

  /** Streptomyces (1883): 1181 children over 12 pages of 100; one row per page has no rank. */
  const streptomycesPage = (page: number, count: number) =>
    Array.from({ length: count }, (_, i) => {
      const id = 1885 + page * 100 + i;
      return rawChild(id, `Streptomyces sp. ${id}`, i === 7 ? undefined : 'species');
    });

  it("walks a large taxon's children page by page with the cursor, disclosing the total each time", async () => {
    // The emitted cursor names its taxon ("1883.c2"); UniProt receives only its own part.
    const fetchStub = upstreamTaxon(rawTaxon(1883, 'Streptomyces', 'genus'), {
      '': () => childrenPage(1883, streptomycesPage(0, 100), 1181, 'c2'),
      c2: () => childrenPage(1883, streptomycesPage(1, 100), 1181, 'c3'),
      c12: () => childrenPage(1883, streptomycesPage(11, 81), 1181),
    });

    // First page: capped, with the cursor to the second.
    const first = await runToolContract(getTaxonomy, { taxon_id: 1883, include_children: true });
    expect(first.isError).toBeFalsy();
    const firstOut = first.structuredContent as { children: TaxonChild[] } & Record<
      string,
      unknown
    >;
    expect(firstOut.children).toHaveLength(100);
    expect(firstOut).toMatchObject({
      childCount: 100,
      totalChildren: 1181,
      cursor: '1883.c2',
      truncated: true,
      shown: 100,
      cap: 100,
    });
    expect(firstOut.notice).toBe(
      'This page lists 100 of 1181 immediate children. Pass cursor to fetch the next page.',
    );
    const firstText = contentText(first);
    expect(firstText).toContain('## Children (100)');
    // Every child on the page reaches content[], not a 50-row slice of it.
    for (const c of firstOut.children)
      expect(firstText).toContain(`- ${c.scientificName} [${c.taxonId}] (${c.rank})`);
    expect(firstText).toContain('- Streptomyces sp. 1892 [1892] (no rank)');
    expect(firstText).toContain('1883.c2');
    expect(firstText).toContain('This page lists 100 of 1181 immediate children.');

    // Second page: the cursor reaches UniProt and the next one comes back.
    const second = await runToolContract(getTaxonomy, {
      taxon_id: 1883,
      include_children: true,
      cursor: '1883.c2',
    });
    const secondOut = second.structuredContent as { children: TaxonChild[] } & Record<
      string,
      unknown
    >;
    expect(secondOut.children[0]).toEqual({
      taxonId: 1985,
      scientificName: 'Streptomyces sp. 1985',
      rank: 'species',
    });
    expect(secondOut).toMatchObject({
      childCount: 100,
      totalChildren: 1181,
      cursor: '1883.c3',
      truncated: true,
    });
    expect(contentText(second)).toContain('- Streptomyces sp. 2084 [2084] (species)');

    // Last page: 81 children, the total still reported, no cursor and no truncation.
    const last = await runToolContract(getTaxonomy, {
      taxon_id: 1883,
      include_children: true,
      cursor: '1883.c12',
    });
    const lastOut = last.structuredContent as { children: TaxonChild[] } & Record<string, unknown>;
    expect(lastOut.children).toHaveLength(81);
    expect(lastOut).toMatchObject({ childCount: 81, totalChildren: 1181 });
    for (const key of ['cursor', 'truncated', 'shown', 'cap', 'notice']) {
      expect(lastOut).not.toHaveProperty(key);
    }
    expect(contentText(last)).toContain('## Children (81)');
    expect(contentText(last)).toContain('- Streptomyces sp. 3065 [3065] (species)');

    const searches = requestedUrls(fetchStub).filter((u) => u.pathname === '/taxonomy/search');
    expect(searches.map((u) => u.searchParams.get('cursor'))).toEqual([null, 'c2', 'c12']);
    for (const u of searches) {
      expect(u.searchParams.get('query')).toBe('parent:1883');
      expect(u.searchParams.get('size')).toBe('100');
    }
  });

  it("reports a leaf taxon's empty child list with a zero total", async () => {
    upstreamTaxon(rawTaxon(63221, 'Homo sapiens neanderthalensis', 'subspecies'), {
      '': () => childrenPage(63221, [], 0),
    });

    const result = await runToolContract(getTaxonomy, { taxon_id: 63221, include_children: true });
    expect(result.isError).toBeFalsy();
    const out = result.structuredContent as Record<string, unknown>;
    expect(out).toMatchObject({ children: [], childCount: 0, totalChildren: 0 });
    expect(out).not.toHaveProperty('cursor');
    expect(contentText(result)).toContain('## Children (0)');
    expect(contentText(result)).toContain('No immediate child taxa.');
  });

  it.each([
    // Issued for Streptomyces (1883), sent with Bacillus (1386): UniProt would answer it with
    // a page from the middle of 1386's list and no next link, so it never reaches UniProt.
    [{ taxon_id: 1386 }, '1883.c2', 'The cursor was not issued for the children of taxon 1386.'],
    // A bare upstream cursor, with no taxon in front.
    [{ taxon_id: 1386 }, 'c2', 'The cursor was not issued for the children of taxon 1386.'],
    // A taxon with nothing after it.
    [{ taxon_id: 1386 }, '1386.', 'The cursor was not issued for the children of taxon 1386.'],
    // Resolved by name, the cursor is checked against the taxon the name resolved to.
    [{ name: 'Bacillus' }, '1883.c2', 'The cursor was not issued for the children of taxon 1386.'],
  ])(
    'rejects %j with cursor %j as invalid_cursor before any children request',
    async (identifier, cursor, message) => {
      // Any children page UniProt is asked for answers, so a request that went out would show.
      const page = () => childrenPage(1386, streptomycesPage(1, 100), 1181, 'c3');
      const fetchStub = upstreamTaxon(rawTaxon(1386, 'Bacillus', 'genus'), {
        '': page,
        c2: page,
        '1883.c2': page,
        '1386.': page,
      });
      getTaxonByNameMock.mockResolvedValue({
        taxonId: 1386,
        scientificName: 'Bacillus',
        rank: 'genus',
        lineage: [],
      } satisfies Taxon);
      const result = await runToolContract(getTaxonomy, {
        ...identifier,
        include_children: true,
        cursor,
      });
      const envelope = errorEnvelope(result);
      expect(result.isError).toBe(true);
      expect(envelope.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(envelope.message).toBe(message);
      expect(envelope.data).toMatchObject({ reason: 'invalid_cursor' });
      const hint = (envelope.data?.recovery as { hint?: string } | undefined)?.hint;
      expect(hint).toContain('no cursor');
      const text = contentText(result);
      expect(text).toContain(message);
      expect(text).toContain('(reason invalid_cursor');
      expect(requestedUrls(fetchStub).map((u) => u.pathname)).not.toContain('/taxonomy/search');
      expect(getChildrenMock).not.toHaveBeenCalled();
    },
  );

  it('sends everything after the first "." to UniProt, so an upstream cursor may hold a dot', async () => {
    const fetchStub = upstreamTaxon(rawTaxon(1883, 'Streptomyces', 'genus'), {
      'a.b': () => childrenPage(1883, streptomycesPage(11, 81), 1181),
      '1883.a.b': () => childrenPage(1883, [], 1181),
    });
    const result = await runToolContract(getTaxonomy, {
      taxon_id: 1883,
      include_children: true,
      cursor: '1883.a.b',
    });
    expect(result.isError).toBeFalsy();
    const searches = requestedUrls(fetchStub).filter((u) => u.pathname === '/taxonomy/search');
    expect(searches.map((u) => u.searchParams.get('cursor'))).toEqual(['a.b']);
  });

  it('a cursor UniProt cannot continue from (its 500) fails invalid_cursor, not a generic upstream error', async () => {
    // Real service, retry included, so the backoff runs on fake timers.
    upstreamTaxon(rawTaxon(1883, 'Streptomyces', 'genus'), {
      garbage: () =>
        upstreamResponse(500, { messages: ['Internal server error'] }, 'Internal Server Error'),
    });
    vi.useFakeTimers();
    try {
      const pending = runToolContract(getTaxonomy, {
        taxon_id: 1883,
        include_children: true,
        cursor: '1883.garbage',
      });
      await vi.runAllTimersAsync();
      const result = await pending;
      const envelope = errorEnvelope(result);
      expect(envelope.code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(envelope.message).toContain('UniProt could not continue from the cursor');
      expect(envelope.data).toMatchObject({ reason: 'invalid_cursor' });
      expect(contentText(result)).toContain('(reason invalid_cursor');
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores a cursor when include_children is false — no children lookup is made', async () => {
    const fetchStub = upstreamTaxon(rawTaxon(1883, 'Streptomyces', 'genus'), {});
    const result = await runToolContract(getTaxonomy, { taxon_id: 1883, cursor: 'c2' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).not.toHaveProperty('children');
    expect(requestedUrls(fetchStub).map((u) => u.pathname)).toEqual(['/taxonomy/1883']);
  });
});

describe('getTaxonomy inactive taxa (real service, through runToolContract) (#55)', () => {
  /** A taxonomy/search page of children: x-total-results plus a Link cursor when more remain. */
  const childPage = (rows: object[], total: number, next?: string) => {
    const response = upstreamResponse(200, { results: rows });
    response.headers.set('x-total-results', String(total));
    if (next) {
      response.headers.set(
        'link',
        `<https://rest.uniprot.org/taxonomy/search?format=json&query=parent%3A74109&cursor=${next}&size=100>; rel="next"`,
      );
    }
    return response;
  };

  /**
   * UniProt as it answers the inactive IDs: `/taxonomy/12` 303s to its successor 74109,
   * `/taxonomy/3` is the deleted stub, and a search answers `search` (children by cursor,
   * '' for the first page, or the name candidates).
   */
  function upstreamTaxa(search: (url: URL) => Response | undefined = () => undefined) {
    const fetchStub = routeUpstream((url) => {
      if (url.pathname === '/taxonomy/12')
        return upstreamRedirect(INACTIVE_TAXA.mergedLocation, INACTIVE_TAXA.merged);
      if (url.pathname === '/taxonomy/74109') return upstreamResponse(200, INACTIVE_TAXA.successor);
      if (url.pathname === '/taxonomy/3') return upstreamResponse(200, INACTIVE_TAXA.deleted);
      if (url.pathname === '/taxonomy/search') return search(url);
      return;
    });
    vi.stubGlobal('fetch', fetchStub);
    getTaxonByIdMock.mockImplementation(realService.getTaxonById.bind(realService));
    getTaxonByNameMock.mockImplementation(realService.getTaxonByName.bind(realService));
    getChildrenMock.mockImplementation(realService.getChildren.bind(realService));
    return fetchStub;
  }

  it("returns a merged ID's successor with mergedFrom on both surfaces", async () => {
    upstreamTaxa();
    const result = await runToolContract(getTaxonomy, { taxon_id: 12 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      taxon: { taxonId: 74109, scientificName: 'Photobacterium profundum', mergedFrom: 12 },
    });
    const lines = contentText(result).split('\n');
    expect(lines[0]).toBe('# Photobacterium profundum — taxon 74109');
    expect(lines[1]).toBe(
      "**Merged from:** Taxon 12 was merged into 74109; this is taxon 74109's record.",
    );
    expect(lines[2]).toBe(
      '**Rank:** species · **Mnemonic:** 9GAMM · **Parent:** Photobacterium [657]',
    );
  });

  it('gives an active ID no mergedFrom and no merge line (characterization)', async () => {
    upstreamTaxa();
    const result = await runToolContract(getTaxonomy, { taxon_id: 74109 });
    expect(result.isError).toBeFalsy();
    expect((result.structuredContent as { taxon: object }).taxon).not.toHaveProperty('mergedFrom');
    expect(contentText(result)).not.toContain('Merged from');
  });

  it('fails a deleted ID as not_found naming the deletion, with no placeholder record', async () => {
    upstreamTaxa();
    const result = await runToolContract(getTaxonomy, { taxon_id: 3 });
    const envelope = errorEnvelope(result);
    expect(result.isError).toBe(true);
    expect(envelope.code).toBe(JsonRpcErrorCode.NotFound);
    expect(envelope.message).toBe('Taxon 3 was deleted from UniProt taxonomy.');
    expect(envelope.data).toMatchObject({ reason: 'not_found' });
    const text = contentText(result);
    expect(text).toContain('Taxon 3 was deleted from UniProt taxonomy.');
    expect(text).toContain('(reason not_found');
    expect(text).not.toContain('no rank');
  });

  it('fails a numeric name whose only candidate is a stub as not_found, not an internal error', async () => {
    upstreamTaxa(() => upstreamResponse(200, { results: [INACTIVE_TAXA.projected] }));
    const result = await runToolContract(getTaxonomy, { name: '12' });
    const envelope = errorEnvelope(result);
    expect(envelope.code).toBe(JsonRpcErrorCode.NotFound);
    expect(envelope.message).toBe('No taxonomy record matched the name "12".');
    expect(envelope.data).toMatchObject({ reason: 'not_found' });
    expect(contentText(result)).toContain('(reason not_found');
  });

  it("lists a merged ID's successor's children, and accepts the cursor re-sent with the merged ID", async () => {
    const children = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        taxonId: from + i,
        scientificName: `Photobacterium profundum strain ${from + i}`,
        rank: 'strain',
      }));
    const fetchStub = upstreamTaxa((url) => {
      const cursor = url.searchParams.get('cursor') ?? '';
      if (cursor === '') return childPage(children(300000, 100), 150, 'c2');
      if (cursor === 'c2') return childPage(children(300100, 50), 150);
      return;
    });

    const first = await runToolContract(getTaxonomy, { taxon_id: 12, include_children: true });
    expect(first.isError).toBeFalsy();
    expect(first.structuredContent).toMatchObject({
      taxon: { taxonId: 74109, mergedFrom: 12 },
      childCount: 100,
      totalChildren: 150,
      cursor: '74109.c2',
      truncated: true,
    });
    expect(contentText(first)).toContain('**Merged from:** Taxon 12 was merged into 74109');

    const second = await runToolContract(getTaxonomy, {
      taxon_id: 12,
      include_children: true,
      cursor: '74109.c2',
    });
    expect(second.isError).toBeFalsy();
    const out = second.structuredContent as { children: TaxonChild[] } & Record<string, unknown>;
    expect(out).toMatchObject({ taxon: { mergedFrom: 12 }, childCount: 50, totalChildren: 150 });
    expect(out.children[0]).toEqual({
      taxonId: 300100,
      scientificName: 'Photobacterium profundum strain 300100',
      rank: 'strain',
    });
    expect(out).not.toHaveProperty('cursor');

    const searches = requestedUrls(fetchStub).filter((u) => u.pathname === '/taxonomy/search');
    expect(searches.map((u) => u.searchParams.get('query'))).toEqual([
      'parent:74109',
      'parent:74109',
    ]);
    expect(searches.map((u) => u.searchParams.get('cursor'))).toEqual([null, 'c2']);
  });
});

describe('getTaxonomy bounded candidate lists (real service, through runToolContract)', () => {
  it('lists the first 25 of a broad name, states the total, and sends the narrowing hint on both surfaces', async () => {
    const results = Array.from({ length: 30 }, (_, i) => ({
      taxonId: 40001 + i,
      scientificName: `Bluetongue virus ${i + 1}`,
    }));
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) =>
        url.pathname === '/taxonomy/search' ? upstreamResponse(200, { results }) : undefined,
      ),
    );
    getTaxonByNameMock.mockImplementation(realService.getTaxonByName.bind(realService));
    const result = await runToolContract(getTaxonomy, { name: 'Bluetongue virus' });
    const envelope = errorEnvelope(result);
    const narrow = 'Narrow the name, or pass one of the listed taxon_ids.';
    expect(envelope.code).toBe(JsonRpcErrorCode.NotFound);
    expect(envelope.data).toMatchObject({ reason: 'no_exact_match', recovery: { hint: narrow } });
    expect(envelope.message).toContain('30 taxa match it in part; the first 25 (use taxon_id):');
    const text = contentText(result);
    expect(text).toContain('40025: Bluetongue virus 25');
    expect(text).not.toContain('40026:');
    expect(text).toContain(narrow);
    expect(text).toContain('(reason no_exact_match');
  });
});

describe('getTaxonomy UniProt release (#62, real service, through runToolContract)', () => {
  /** The taxon record, with or without the release headers rest.uniprot.org sends. */
  function upstream(withRelease: boolean) {
    vi.stubGlobal(
      'fetch',
      routeUpstream((url) => {
        if (url.pathname !== '/taxonomy/9606') return;
        const response = upstreamResponse(200, {
          taxonId: 9606,
          scientificName: 'Homo sapiens',
          rank: 'species',
          lineage: [{ taxonId: 2759, scientificName: 'Eukaryota', rank: 'superkingdom' }],
        });
        return withRelease ? released(response) : response;
      }),
    );
    getTaxonByIdMock.mockImplementation(realService.getTaxonById.bind(realService));
  }

  it('reports the release the taxonomy response named, on both surfaces', async () => {
    upstream(true);
    const result = await runToolContract(getTaxonomy, { taxon_id: 9606 });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      uniprotReleases: [{ release: '2026_04', date: '2026-11-04' }],
    });
    expect(contentText(result)).toContain('**UniProt release:** 2026_04 (2026-11-04)');
  });

  it('leaves the release off both surfaces when the response names none', async () => {
    upstream(false);
    const result = await runToolContract(getTaxonomy, { taxon_id: 9606 });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).not.toHaveProperty('uniprotReleases');
    expect(contentText(result)).not.toContain('UniProt release');
  });
});

/**
 * UniProt text renders as itself in content[] (#59): every upstream name and rank the
 * record, its lineage, and its children carry is escaped where format() places it — the
 * heading included — other names stay code spans, taxon IDs stay as written, and
 * structuredContent keeps every value raw. The escaping rule itself is tabled in
 * protein-format.test.ts.
 */
describe('getTaxonomy Markdown-shaped upstream text (#59, through runToolContract)', () => {
  /** A record whose every upstream string is `text(field)`; taxon IDs are identifiers. */
  const taxon = (text: (field: number) => string): Taxon => ({
    taxonId: 29347,
    scientificName: text(0),
    commonName: text(1),
    mnemonic: text(2),
    rank: text(3),
    parent: { taxonId: 1730, scientificName: text(4) },
    lineage: [
      { taxonId: 2, scientificName: text(5), commonName: text(6), rank: text(7) },
      { taxonId: 1730, scientificName: text(8), rank: text(9) },
    ],
    otherNames: [text(10), text(11)],
  });
  const children = (text: (field: number) => string): TaxonChild[] => [
    { taxonId: 411468, scientificName: text(12), rank: text(13) },
    { taxonId: 411469, scientificName: text(14), rank: text(15) },
  ];

  async function render(text: (field: number) => string) {
    getTaxonByIdMock.mockResolvedValue(taxon(text));
    getChildrenMock.mockResolvedValue({ children: children(text), totalChildren: 2 });
    const result = await runToolContract(getTaxonomy, { taxon_id: 29347, include_children: true });
    expect(result.isError).toBeFalsy();
    return result;
  }

  it('renders an emphasis- or link-shaped name and rank as text, the heading included (reproduction)', async () => {
    getTaxonByIdMock.mockResolvedValue({
      ...human,
      scientificName: '[Clostridium](n) *scindens*',
      rank: '_species_',
    });
    const text = contentText(await runToolContract(getTaxonomy, { taxon_id: 9606 }));

    expect(markupIn(text)).not.toContain('link_open');
    expect(markupIn(text)).not.toContain('em_open');
    expect(readBack(text)).toContain('[Clostridium](n) *scindens* (Human) — taxon 9606');
    expect(readBack(text)).toContain('Rank: _species_');
  });

  it.each(MARKDOWN_SHAPED)('renders %j in every upstream field as text', async (value) => {
    const plain = contentText(await render(placeholder));
    const shapedResult = await render(() => value);
    const shaped = contentText(shapedResult);

    expectReadsBackAsValues(
      plain,
      shaped,
      new Map(Array.from({ length: 16 }, (_, field) => [placeholder(field), value])),
    );
    // Other names stay code spans; taxon IDs are interpolated as written.
    expect(markupIn(shaped).filter((type) => type === 'code_inline')).toHaveLength(2);
    for (const id of ['— taxon 29347', '[1730]', '[2, ', '[411468]', '[411469]']) {
      expect(shaped).toContain(id);
    }
    // structuredContent carries every value raw.
    const out = shapedResult.structuredContent as { taxon: Taxon; lineage: Taxon['lineage'] };
    expect(out.taxon).toMatchObject({
      scientificName: value,
      rank: value,
      otherNames: [value, value],
    });
    expect(out.lineage[0]).toMatchObject({ scientificName: value, commonName: value });
  });

  it('escapes the notice at render time, keeping structuredContent.notice raw', async () => {
    getTaxonByIdMock.mockResolvedValue(human);
    getChildrenMock.mockResolvedValue({
      children: [
        { taxonId: 63221, scientificName: 'Homo sapiens neanderthalensis', rank: 'subspecies' },
      ],
      totalChildren: 2,
      cursor: 'next',
    });
    const result = await runToolContract(getTaxonomy, { taxon_id: 9606, include_children: true });
    const notice = (result.structuredContent as { notice?: string }).notice ?? '';
    expect(notice).toBe(
      'This page lists 1 of 2 immediate children. Pass cursor to fetch the next page.',
    );
    expect(contentText(result)).toContain(`\n> ${notice}`);

    // No upstream text reaches this tool's notice; the render is driven directly with some to
    // show the trailer escapes whatever a notice carries.
    const render = required(getTaxonomy.enrichmentTrailer?.notice?.render, 'notice render');
    const quoted = render('*x* [a](b) <b> | &amp;\n- y');
    expect(markupIn(quoted)).toEqual([]);
    expect(readBack(quoted)).toBe('*x* [a](b) <b> | &amp;\n- y');
  });
});
