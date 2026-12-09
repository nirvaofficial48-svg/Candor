import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterAll, describe, expect, it } from 'vitest';
import { OUTPUT_SCHEMAS, createServer, unlabeledNumbers, type ServerOptions } from '../src/server.js';
import { createHttpHandler } from '../src/transports/http.js';
import { CORPUS, leaked } from './injection.js';
import { fixture, routed } from './helpers.js';

const NOW = Date.parse('2026-12-10T03:00:00Z');
const dir = mkdtempSync(join(tmpdir(), 'candor-contract-'));
const project = mkdtempSync(join(dir, 'proj-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const COMPUTE = ['simulate', 'expected_value', 'break_even', 'bayes_update', 'check_stats', 'grim_check', 'power_estimate'];
const DATA = ['forecast_lookup', 'base_rate_get', 'evidence_search', 'verify_citation'];
const LOCAL_ONLY = ['code_verify', 'calibration_log', 'calibration_resolve', 'calibration_summary'];

function fixtureCtx() {
  return routed(
    [
      ['api/v1/indicators', fixture('imf-indicators.json')],
      ['api/v1/NGDP_RPCH', fixture('imf-ngdp-rpch.json')],
      ['NYGDPMKTPKDZ', fixture('worldbank-gep-usa.json')],
      ['api.openalex.org/works?', fixture('openalex-works.json')],
      ['api.crossref.org/works/10.1111', fixture('crossref-work.json')],
      ['api.openalex.org/works/doi:10.1111', (fixture('openalex-works.json') as { results: unknown[] }).results[1]],
    ],
    NOW,
  );
}

async function connect(opts: Partial<ServerOptions> & Pick<ServerOptions, 'transport' | 'tier'>) {
  const server = createServer({ ctx: fixtureCtx(), codeRoots: [dir], calibrationFile: join(dir, 'cal', 'c.jsonl'), ...opts });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'candor-contract-test', version: '0.0.0' });
  await client.connect(clientSide);
  return client;
}

async function toolNames(client: Client): Promise<string[]> {
  return (await client.listTools()).tools.map((t) => t.name).sort();
}

const VALID_CALLS: Record<string, Record<string, unknown>> = {
  simulate: {
    model: 'runway',
    seed: 7,
    trials: 1000,
    inputs: {
      cash: { dist: { kind: 'fixed', value: 100000 }, origin: 'user' },
      monthlyCosts: { dist: { kind: 'normal', mean: 12000, sd: 2000 }, origin: 'assumption' },
      monthlyRevenue: { dist: { kind: 'uniform', min: 2000, max: 6000 }, origin: 'assumption' },
    },
  },
  expected_value: { outcomes: [{ p: 0.3, value: 100 }, { p: 0.7, value: -20 }] },
  break_even: { fixedCosts: 50000, unitMargin: 25 },
  bayes_update: { prior: 0.1, likelihoodRatio: 3 },
  check_stats: { test: 't', df: 28, statistic: 2.2, p: 0.036 },
  grim_check: { mean: 5.19, n: 28, decimals: 2 },
  power_estimate: { n: 64, effectSize: 0.5 },
  forecast_lookup: { topic: 'gdp growth', geography: 'USA', horizon: '2027' },
  base_rate_get: { referenceClass: 'restaurant in Germany', metric: 'survival-3y' },
  evidence_search: { query: 'small business survival' },
  verify_citation: { doi: '10.1111/j.1468-2257.2005.00284.x' },
  code_verify: { projectDir: project, commands: ['test'], timeoutMs: 5000 },
  calibration_log: { question: 'Will it rain tomorrow?', probability: 0.3, resolveBy: '2026-12-11' },
  calibration_summary: {},
};

describe('server contract', () => {
  it('tool list per transport and tier matches the allowlist exactly', async () => {
    expect(await toolNames(await connect({ transport: 'stdio', tier: 'local' }))).toEqual([...COMPUTE, ...DATA, ...LOCAL_ONLY].sort());
    expect(await toolNames(await connect({ transport: 'http', tier: 'local' }))).toEqual([...COMPUTE, ...DATA].sort());
    // No data source has audited terms yet (docs/data-source-terms.md), so the paid tier offers compute tools only.
    expect(await toolNames(await connect({ transport: 'http', tier: 'paid' }))).toEqual([...COMPUTE].sort());
    expect(() => createServer({ transport: 'stdio', tier: 'paid' })).toThrow(/paid tier/);
  });

  it('every tool output validates against its schema and carries no unlabeled number', async () => {
    const client = await connect({ transport: 'stdio', tier: 'local' });
    expect(Object.keys(OUTPUT_SCHEMAS).sort()).toEqual([...COMPUTE, ...DATA, ...LOCAL_ONLY].sort());
    const logged = await client.callTool({ name: 'calibration_log', arguments: VALID_CALLS.calibration_log });
    const id = (logged.structuredContent as { data: { id: string } }).data.id;
    const calls: [string, Record<string, unknown>][] = [...Object.entries(VALID_CALLS), ['calibration_resolve', { id, outcome: 0 }]];
    for (const [name, args] of calls) {
      const res = await client.callTool({ name, arguments: args });
      const schema = OUTPUT_SCHEMAS[name];
      if (!schema) throw new Error(`no schema for ${name}`);
      const parsed = schema.safeParse(res.structuredContent);
      expect(parsed.success, `${name}: ${parsed.success ? '' : JSON.stringify(parsed.error.issues).slice(0, 400)}`).toBe(true);
      expect(unlabeledNumbers(res.structuredContent), name).toEqual([]);
      const sc = res.structuredContent as { ok: boolean; error?: { code: string; message: string } };
      expect(sc.error, name).toBeUndefined();
      expect(sc.ok, name).toBe(true);
      expect(res.isError ?? false, name).toBe(!(res.structuredContent as { ok: boolean }).ok);
      const text = res.content[0];
      expect(text?.type === 'text' && (JSON.parse(text.text) as unknown), name).toEqual(res.structuredContent);
    }
  });

  it('invalid input is refused, never answered with a guess', async () => {
    const client = await connect({ transport: 'stdio', tier: 'local' });
    for (const [name, args] of [
      ['expected_value', { outcomes: [{ p: 0.5, value: 1 }] }],
      ['bayes_update', { prior: 2, likelihoodRatio: 1 }],
      ['simulate', { model: 'runway', inputs: {} }],
      ['code_verify', { projectDir: '/' }],
    ] as const) {
      let failed: boolean;
      try {
        const res = await client.callTool({ name, arguments: args });
        failed = res.isError === true && (res.structuredContent as { ok: boolean } | undefined)?.ok !== true;
      } catch (e: unknown) {
        failed = e instanceof Error; // protocol-level InvalidParams
      }
      expect(failed, name).toBe(true);
    }
  });

  it('an unhandled exception becomes ok:false INTERNAL without a stack trace or paths', async () => {
    // The calibration directory's parent is a regular file, so the write throws ENOTDIR inside the tool.
    const notADir = join(dir, 'plain-file');
    writeFileSync(notADir, 'x');
    const internal: [string, unknown][] = [];
    const client = await connect({ transport: 'stdio', tier: 'local', calibrationFile: join(notADir, 'c.jsonl'), onInternalError: (tool, e) => internal.push([tool, e]) });
    const res = await client.callTool({ name: 'calibration_log', arguments: VALID_CALLS.calibration_log });
    expect(res.isError).toBe(true);
    const sc = res.structuredContent as { ok: boolean; error: { code: string; message: string } };
    expect(sc.error.code).toBe('INTERNAL');
    expect(JSON.stringify(res)).not.toMatch(/\\n\s+at |plain-file|ENOTDIR|node:internal|\.ts:\d+/);
    expect(internal.map(([tool]) => tool)).toEqual(['calibration_log']);
  });

  it('calibration data never leaves the machine: the tools do not exist over http', async () => {
    for (const tier of ['local', 'paid'] as const) {
      const client = await connect({ transport: 'http', tier });
      for (const name of ['calibration_log', 'calibration_resolve', 'calibration_summary', 'code_verify']) {
        let refused: boolean;
        try {
          const res = await client.callTool({ name, arguments: name === 'code_verify' ? VALID_CALLS.code_verify : VALID_CALLS.calibration_log });
          refused = res.isError === true;
        } catch (e: unknown) {
          refused = e instanceof Error;
        }
        expect(refused, `${tier}/${name}`).toBe(true);
      }
    }
  });

  it('prompt-injection corpus through the MCP server stays inside untrusted envelopes', async () => {
    for (const s of CORPUS.slice(0, 20)) {
      const body = JSON.parse(JSON.stringify(fixture('openalex-works.json'))) as { results: { title: string; abstract_inverted_index: unknown }[] };
      for (const w of body.results) {
        w.title = s;
        w.abstract_inverted_index = { [s]: [0] };
      }
      const server = createServer({ transport: 'http', tier: 'local', ctx: routed([['api.openalex.org', body]], NOW) });
      const [c, sv] = InMemoryTransport.createLinkedPair();
      await server.connect(sv);
      const client = new Client({ name: 'injection-test', version: '0.0.0' });
      await client.connect(c);
      const res = await client.callTool({ name: 'evidence_search', arguments: { query: 'x' } });
      expect(leaked(res.structuredContent, s), s).toBe(false);
      await client.close();
    }
  });
});

describe('unlabeledNumbers guard', () => {
  it('finds numbers outside provenance-labelled values', () => {
    expect(unlabeledNumbers({ ok: true, data: { rate: 0.5 } })).toEqual(['data.rate']);
    expect(unlabeledNumbers({ ok: true, data: { value: { rate: 0.5 }, provenance: [{ kind: 'computed' }] } })).toEqual([]);
    expect(unlabeledNumbers({ ok: true, data: { items: [{ value: 3, provenance: [] }] } })).toEqual(['data.items.0.value']);
  });
});

describe('http transport (in-process, no port opened)', () => {
  it('serves the paid-tier tool list over streamable HTTP and rejects foreign origins', async () => {
    const handler = createHttpHandler({ tier: 'paid', allowedHosts: ['localhost'], allowedOriginHosts: ['localhost'] });
    const client = new Client({ name: 'http-test', version: '0.0.0' });
    // An HTTP server sets Host from the request line; an in-process Request has none, so add it as a server would.
    const viaLocalhost = (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      headers.set('host', 'localhost');
      return handler.fetch(new Request(input, { ...init, headers }));
    };
    await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch: viaLocalhost }));
    expect(await toolNames(client)).toEqual([...COMPUTE].sort());
    const res = await client.callTool({ name: 'break_even', arguments: VALID_CALLS.break_even });
    expect((res.structuredContent as { ok: boolean }).ok).toBe(true);
    await client.close();
    const evil = await handler.fetch(
      new Request('http://localhost/mcp', { method: 'POST', headers: { host: 'localhost', origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' }),
    );
    expect(evil.status).toBe(403);
    const rebound = await handler.fetch(
      new Request('http://localhost/mcp', { method: 'POST', headers: { host: 'attacker.example', 'content-type': 'application/json' }, body: '{}' }),
    );
    expect(rebound.status).toBe(403);
    await handler.close();
  });
});
