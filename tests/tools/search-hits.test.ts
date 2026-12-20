/**
 * @fileoverview UniProtKB search contracts shared by discovery and proteome pages.
 * @module tests/tools/search-hits.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as settings from '@/config/server-config.js';
import { getEntry } from '@/mcp-server/tools/definitions/uniprot-get-entry.tool.js';
import { getProteome } from '@/mcp-server/tools/definitions/uniprot-get-proteome.tool.js';
import { searchProteins } from '@/mcp-server/tools/definitions/uniprot-search-proteins.tool.js';
import { getUniProtService, initUniProtService } from '@/services/uniprot/uniprot-service.js';
import {
  activeRawEntry,
  contentText,
  errorEnvelope,
  RAW_HUMAN_PROTEOME,
  requestedUrls,
  routeUpstream,
  upstreamResponse,
} from '../helpers.js';

const p53 = activeRawEntry('P04637', 'P53_HUMAN');
const query = 'accession:P04637';
const upid = 'UP000005640';
const identity =
  'accession,id,protein_name,gene_names,organism_name,organism_id,length,reviewed,annotation_score,protein_existence';

const configPath = '/configure/uniprotkb/search-fields';
const config = [
  {
    items: [
      {
        siblings: [
          { term: 'date_created' },
          { term: 'date_created' },
          { term: 'date_modified' },
          { items: [{ term: 'organism_name', autoCompleteQueryTerm: 'organism_id' }] },
        ],
      },
    ],
  },
];
const rejected = (field: string) =>
  upstreamResponse(400, {
    url: 'https://private.invalid',
    messages: [`'${field}' is not a valid search field`],
  });

function upstream(page: () => Response, vocabulary?: () => Response) {
  const stub = routeUpstream((url) => {
    if (url.pathname === '/proteomes/search')
      return upstreamResponse(200, { results: [RAW_HUMAN_PROTEOME] });
    if (url.pathname === '/uniprotkb/search') return page();
    return url.pathname === configPath ? vocabulary?.() : undefined;
  });
  vi.stubGlobal('fetch', stub);
  return stub;
}

beforeEach(() => initUniProtService({} as never, {} as never));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps entry mnemonic and audit with projected genes and ancestors', async () => {
  const stub = upstream(() =>
    upstreamResponse(200, {
      results: [
        {
          ...p53,
          entryAudit: { entryVersion: 7 },
          genes: [{ geneName: { value: 'TP53' }, synonyms: [{ value: 'P53' }] }],
          lineages: [{ taxonId: 2759, scientificName: 'Eukaryota', rank: 'domain', hidden: false }],
        },
      ],
    }),
  );
  const result = await runToolContract(getEntry, {
    accessions: ['P04637'],
    fields: 'LINEAGE,gene_synonym,unknown_field',
  });
  expect(result.structuredContent).toMatchObject({
    succeeded: [
      {
        genes: ['P53'],
        organism: {
          mnemonic: 'HUMAN',
          lineage: [{ taxonId: 2759, scientificName: 'Eukaryota', rank: 'domain' }],
        },
        entryAudit: { entryVersion: 7 },
      },
    ],
    ignoredFields: ['unknown_field'],
  });
  expect(contentText(result)).toContain('**Genes:** P53');
  expect(contentText(result)).toContain('**Lineage:** Eukaryota [taxon 2759, domain]');
  expect(stub).toHaveBeenCalledTimes(1);
});

it('ignores fields entirely on metadata-only calls', async () => {
  const stub = upstream(() => upstreamResponse(200, { results: [] }));
  const result = await runToolContract(getProteome, { upid, fields: 'xref_go,go,lineage' });
  expect(result.structuredContent).toMatchObject({ proteome: { upid } });
  expect(JSON.stringify(result)).not.toMatch(/ignoredFields|Ignored fields/);
  expect(stub).toHaveBeenCalledTimes(1);
});

it.each([
  'query parameter has an invalid syntax',
  "Invalid fields parameter value 'created'",
  "Invalid facets parameter value 'organism'",
  "'created' is not a valid search field; appended text",
  "'created' is not a valid search field\n",
  "'cre…[345 bytes elided]…ated' is not a valid search field",
  "'x' is not a valid search field",
])('keeps generic guidance without fetching configuration for %j', async (message) => {
  const stub = upstream(() => upstreamResponse(400, { messages: [message] }));
  const result = await runToolContract(searchProteins, { query });
  expect(errorEnvelope(result).data).toMatchObject({ reason: 'invalid_query' });
  expect(contentText(result)).not.toContain('Try ');
  expect(stub).toHaveBeenCalledTimes(1);
});

it.each([
  ['unrelated_field', false],
  ['date_create', true],
  ['date_createdd', true],
  ['date_creatad', true],
  ['date_created', false],
] as const)('only suggests close alternatives for %s', async (field, match) => {
  upstream(
    () => rejected(field),
    () => upstreamResponse(200, config),
  );
  const result = await runToolContract(searchProteins, { query });
  expect(contentText(result).includes('Try date_created.')).toBe(match);
});

it.each([
  [503, 'private.invalid'],
  [200, '<html>'],
  [200, []],
  [200, [{ items: 42 }]],
  [200, [{ term: 'date_created', siblings: [{ term: 'https://private.invalid' }] }]],
] as const)('does not cache or relay unusable configuration %i %j', async (status, body) => {
  let failed = false;
  upstream(
    () => rejected('created'),
    () => {
      if (failed) return upstreamResponse(200, config);
      failed = true;
      return upstreamResponse(status, body);
    },
  );
  const result = await runToolContract(searchProteins, { query });
  expect(errorEnvelope(result).data).toMatchObject({ reason: 'invalid_query' });
  expect(JSON.stringify(result)).not.toMatch(/private.invalid|Try date_created/);
  expect(contentText(await runToolContract(searchProteins, { query }))).toContain(
    'Try date_created.',
  );
});

it('keeps network errors out of recovery and retries configuration on the next rejection', async () => {
  const stub = vi
    .fn()
    .mockResolvedValueOnce(rejected('created'))
    .mockRejectedValueOnce(new TypeError('ECONNREFUSED private.invalid'))
    .mockResolvedValueOnce(rejected('created'))
    .mockResolvedValueOnce(upstreamResponse(200, config));
  vi.stubGlobal('fetch', stub);
  const first = await runToolContract(searchProteins, { query });
  expect(errorEnvelope(first).data).toMatchObject({ reason: 'invalid_query' });
  expect(JSON.stringify(first)).not.toMatch(/private.invalid|Try date_created/);
  expect(contentText(await runToolContract(searchProteins, { query }))).toContain(
    'Try date_created.',
  );
});

it('shares the configured lookup without letting a cancelled caller abort its peer', async () => {
  const baseUrl = 'https://mirror.invalid/api';
  vi.spyOn(settings, 'getServerConfig').mockReturnValue({ ...settings.getServerConfig(), baseUrl });
  initUniProtService({} as never, {} as never);
  const started = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<Response>();
  const stub = vi.fn(async (input: unknown) => {
    if (String(input) === baseUrl + configPath) {
      started.resolve();
      return pending.promise;
    }
    return rejected('created');
  });
  vi.stubGlobal('fetch', stub);
  const controller = new AbortController();
  const first = runToolContract(
    searchProteins,
    { query },
    { context: { signal: controller.signal } },
  );
  const second = runToolContract(searchProteins, { query });
  await started.promise;
  controller.abort(new DOMException('cancel lookup', 'AbortError'));
  expect(errorEnvelope(await first)).toMatchObject({
    code: JsonRpcErrorCode.RequestCancelled,
    message: expect.stringContaining('cancel lookup'),
  });
  pending.resolve(upstreamResponse(200, config));
  expect(contentText(await second)).toContain('Try date_created.');
  expect(stub).toHaveBeenCalledTimes(3);
});

it('skips the optional read when the primary request spent the available minute', async () => {
  const stub = upstream(() => rejected('created'));
  const ctx = { ...createMockContext(), timestamp: '2000-01-01T00:00:00Z' };
  await expect(getUniProtService().search(query, {}, ctx)).rejects.toMatchObject({
    code: JsonRpcErrorCode.InvalidParams,
  });
  expect(stub).toHaveBeenCalledTimes(1);
});

it('bounds the response body, retaining the original recovery on timeout', async () => {
  const timeout = new AbortController();
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
    ms === 2000 ? timeout.signal : realTimeout(ms),
  );
  const stub = vi.fn(async (input: unknown, options: RequestInit) => {
    if (!String(input).endsWith(configPath)) return rejected('created');
    const response = upstreamResponse(200, config);
    vi.spyOn(response, 'json').mockImplementation(async () => {
      timeout.abort(new DOMException('private.invalid', 'TimeoutError'));
      options.signal?.throwIfAborted();
      return config;
    });
    return response;
  });
  vi.stubGlobal('fetch', stub);
  const result = await runToolContract(searchProteins, { query });
  expect(errorEnvelope(result).data).toMatchObject({ reason: 'invalid_query' });
  expect(JSON.stringify(result)).not.toMatch(/private.invalid|Try date_created/);
  expect(timeout.signal.aborted).toBe(true);
});

describe.each(['results', 'proteins'] as const)('%s page', (key) => {
  function call(args: { query: string; fields?: string; size?: number; cursor?: string }) {
    return key === 'results'
      ? runToolContract(searchProteins, args)
      : runToolContract(getProteome, { upid, include_proteins: true, ...args });
  }

  it.each([
    ['created', 'date_created'],
    ['organism', 'organism_name, organism_id'],
    ['date', 'date_created, date_modified'],
  ])('extends only the recovery for %s', async (field, expected) => {
    const stub = upstream(
      () => rejected(field),
      () => upstreamResponse(200, config),
    );
    const result = await call({ query: `${field}:human` });
    expect(errorEnvelope(result)).toMatchObject({
      message: `UniProt rejected the request: '${field}' is not a valid search field`,
      data: {
        reason: 'invalid_query',
        recovery: { hint: expect.stringContaining(`Try ${expected}.`) },
      },
    });
    expect(contentText(result)).toContain(`Try ${expected}.`);
    expect(contentText(result)).toContain('(reason invalid_query');
    expect(JSON.stringify(result)).not.toContain('private.invalid');
    expect(
      requestedUrls(stub)
        .find((u) => u.pathname === '/uniprotkb/search')
        ?.searchParams.get('query'),
    ).toContain(`${field}:human`);
    await call({ query: `${field}:human` });
    expect(requestedUrls(stub).filter((u) => u.pathname === configPath)).toHaveLength(1);
  });

  it('keeps malformed return-field errors distinct from rejected search fields', async () => {
    const stub = upstream(() =>
      upstreamResponse(400, { messages: ["Invalid fields parameter value 'not-a-field'"] }),
    );
    const result = await call({ query, fields: 'not-a-field' });
    expect(errorEnvelope(result).data).toMatchObject({ reason: 'invalid_query' });
    const text = contentText(result);
    expect(text).toContain("Invalid fields parameter value 'not-a-field'");
    if (key === 'proteins') expect(text).toContain('omit fields');
    expect(stub).toHaveBeenCalledTimes(key === 'proteins' ? 2 : 1);
  });

  it('requests only identity and function by default, with no annotation keys', async () => {
    const stub = upstream(() => upstreamResponse(200, { results: [p53] }));
    const result = await call({ query });
    expect(result.isError).toBeFalsy();
    expect(requestedUrls(stub).at(-1)?.searchParams.get('fields')).toBe(`${identity},cc_function`);
    expect(result.structuredContent).toMatchObject({ [key]: [{ accession: 'P04637' }] });
    expect(JSON.stringify(result)).not.toMatch(/goTerms|xrefs|Ignored fields|Cross-references/);
    expect(stub).toHaveBeenCalledTimes(key === 'results' ? 1 : 2);
  });

  it('selects gene categories in gene order even when UniProt returns extra names', async () => {
    const genes = [
      {
        geneName: { value: 'gyrA' },
        synonyms: [{ value: 'hisW' }],
        orderedLocusNames: [{ value: 'b2231' }, { value: 'JW2225' }],
      },
      { geneName: { value: 'nextGene' } },
    ];
    const stub = upstream(() => upstreamResponse(200, { results: [{ ...p53, genes }] }));
    const result = await call({ query, fields: 'gene_oln,GENE_PRIMARY' });
    expect(requestedUrls(stub).at(-1)?.searchParams.get('fields')).toBe(
      `${identity.replace(',gene_names', '')},gene_oln,gene_primary`,
    );
    expect(result.structuredContent).toMatchObject({
      [key]: [{ geneNames: ['gyrA', 'b2231', 'JW2225', 'nextGene'] }],
    });
    expect(contentText(result)).toContain('gyrA, b2231, JW2225, nextGene');
    expect(contentText(result)).not.toContain('hisW');
  });

  it('keeps hidden ancestors and sparse ranks only on request', async () => {
    const lineage = [
      { taxonId: 131567, scientificName: 'cellular organisms', rank: 'no rank' },
      { taxonId: 2759, scientificName: 'Eukaryota', commonName: 'eukaryotes', rank: 'domain' },
      { taxonId: 9605, scientificName: 'Homo' },
    ];
    const row = {
      ...p53,
      lineages: lineage.map((node, i) => ({ ...node, hidden: i === 0 })),
      organism: { ...p53.organism, lineage: ['Eukaryota', 'Homo'] },
    };
    const stub = upstream(() =>
      upstreamResponse(200, { results: [row, activeRawEntry('P00533', 'EGFR_HUMAN')] }),
    );
    const result = await call({ query, fields: 'LiNeAge,unknown_field' });
    expect(requestedUrls(stub).at(-1)?.searchParams.get('fields')).toBe(`${identity},lineage`);
    expect(result.structuredContent).toMatchObject({ ignoredFields: ['unknown_field'] });
    expect(result.structuredContent).toHaveProperty([key, '0', 'organism', 'lineage'], lineage);
    expect(result.structuredContent).not.toHaveProperty([key, '1', 'organism', 'lineage']);
    expect(contentText(result)).toContain(
      '**Lineage:** cellular organisms [taxon 131567, no rank] → Eukaryota (eukaryotes) [taxon 2759, domain] → Homo [taxon 9605]',
    );
    expect(stub).toHaveBeenCalledTimes(key === 'results' ? 1 : 2);
    const defaults = await call({ query });
    expect(defaults.structuredContent).not.toHaveProperty([key, '0', 'organism', 'lineage']);
    expect(contentText(defaults)).not.toContain('**Lineage:**');
  });

  it('keeps all requested annotations together with a cap and ignored-field notice', async () => {
    const stub = upstream(() => {
      const row = {
        ...p53,
        uniProtKBCrossReferences: [
          {
            database: 'GO',
            id: 'GO:0006915',
            properties: [
              { key: 'GoTerm', value: 'P:apoptotic process' },
              { key: 'GoEvidenceType', value: 'IDA:UniProtKB' },
            ],
          },
          { database: 'InterPro', id: 'IPR001' },
          { database: 'GO', id: 'GO:0005634', properties: [{ key: 'GoTerm', value: 'C:nucleus' }] },
          { database: 'InterPro', id: 'IPR002' },
          { database: 'MANE-Select', id: 'ENST00000269305' },
        ],
      };
      const response = upstreamResponse(200, {
        results: [row, activeRawEntry('P00533', 'EGFR_HUMAN')],
      });
      response.headers.set(
        'link',
        '<https://rest.uniprot.org/uniprotkb/search?cursor=abc>; rel="next"',
      );
      response.headers.set('x-total-results', '501');
      return response;
    });
    const result = await call({
      query,
      size: 501,
      fields: 'GO_P,xref_InterPro,XREF_MANE-SELECT,xref_go,XREF_NOTADB,xref_pcddb',
    });
    expect(result.structuredContent).toMatchObject({
      [key]: [
        {
          goTerms: [
            {
              id: 'GO:0006915',
              aspect: 'P',
              term: 'apoptotic process',
              evidenceType: 'IDA:UniProtKB',
            },
            { id: 'GO:0005634', aspect: 'C', term: 'nucleus' },
          ],
          xrefs: { InterPro: ['IPR001', 'IPR002'], 'MANE-Select': ['ENST00000269305'] },
        },
        { accession: 'P00533' },
      ],
      ignoredFields: ['xref_go', 'xref_notadb', 'xref_pcddb'],
      cursor: expect.any(String),
    });
    const page = result.structuredContent as { cursor: string } & Record<
      typeof key,
      { goTerms?: unknown[]; xrefs?: object }[]
    >;
    const rows = page[key];
    expect(rows[0]?.xrefs).not.toHaveProperty('GO');
    expect(rows[0]?.goTerms?.[1]).not.toHaveProperty('evidenceType');
    expect(rows[1]).not.toHaveProperty('goTerms');
    expect(rows[1]).not.toHaveProperty('xrefs');
    const text = contentText(result);
    for (const value of [
      'GO:0006915 [P] apoptotic process (IDA:UniProtKB)',
      'GO:0005634 [C] nucleus',
      'InterPro',
      'IPR001',
      'IPR002',
      'MANE-Select',
      'ENST00000269305',
      'Ignored fields: xref_go, xref_notadb, xref_pcddb',
      '500',
      '501',
    ])
      expect(text).toContain(value);
    expect(text).not.toContain('uniprot_get_entry');
    expect(stub).toHaveBeenCalledTimes(key === 'results' ? 1 : 2);
    expect(requestedUrls(stub).at(-1)?.searchParams.get('fields')).toBe(
      `${identity},go_p,xref_interpro,xref_mane-select`,
    );
    await call({ query, cursor: page.cursor, fields: 'go_id' });
    const next = requestedUrls(stub).at(-1)?.searchParams;
    expect(next?.get('fields')).toBe(`${identity},go_id`);
    expect(next?.get('cursor')).toBe('abc');
  });

  it('keeps GO IDs and unprefixed labels when UniProt omits the aspect or label', async () => {
    upstream(() =>
      upstreamResponse(200, {
        results: [
          {
            ...p53,
            uniProtKBCrossReferences: [
              { database: 'GO', id: 'GO:0000001' },
              {
                database: 'GO',
                id: 'GO:0000002',
                properties: [{ key: 'GoTerm', value: 'mitochondrion inheritance' }],
              },
              { database: 'GO', id: 'GO:0000003', properties: [{ key: 'GoTerm', value: 'F:' }] },
            ],
          },
        ],
      }),
    );
    const result = await call({ query, fields: 'go' });
    expect(result.structuredContent).toMatchObject({
      [key]: [
        {
          goTerms: [
            { id: 'GO:0000001', aspect: 'unknown', term: 'unknown' },
            { id: 'GO:0000002', aspect: 'unknown', term: 'mitochondrion inheritance' },
            { id: 'GO:0000003', aspect: 'F', term: 'unknown' },
          ],
        },
      ],
    });
    expect(contentText(result)).toContain('GO:0000002 [unknown] mitochondrion inheritance');
  });

  it('combines empty-page and ignored-field guidance without suggesting invalid xrefs', async () => {
    upstream(() => upstreamResponse(200, { results: [] }));
    const result = await call({ query, fields: 'xref_notadb' });
    expect(result.structuredContent).toMatchObject({ [key]: [], ignoredFields: ['xref_notadb'] });
    expect(contentText(result)).toContain('No proteins matched');
    expect(contentText(result)).not.toContain('uniprot_get_entry');
  });
});
