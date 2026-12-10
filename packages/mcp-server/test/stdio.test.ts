import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, describe, expect, it } from 'vitest';
import { configFromEnv } from '../src/transports/stdio.js';

const dir = mkdtempSync(join(tmpdir(), 'candor-stdio-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('stdio config from the environment', () => {
  it('reads absolute code roots and the calibration file', () => {
    expect(configFromEnv({ CANDOR_CODE_ROOTS: '/a:/b', CANDOR_CALIBRATION_FILE: '/x/c.jsonl' })).toEqual({
      codeRoots: ['/a', '/b'],
      calibrationFile: '/x/c.jsonl',
    });
    expect(configFromEnv({}).codeRoots).toEqual([]);
    expect(configFromEnv({}).calibrationFile).toMatch(/candor[\\/]calibration\.jsonl$/);
  });

  it('refuses relative paths', () => {
    expect(() => configFromEnv({ CANDOR_CODE_ROOTS: 'src' })).toThrow(/absolute/);
    expect(() => configFromEnv({ CANDOR_CALIBRATION_FILE: 'c.jsonl' })).toThrow(/absolute/);
  });
});

describe('built stdio server, run as its own process (as an MCP client starts it)', () => {
  const entry = new URL('../dist/transports/stdio.js', import.meta.url).pathname;

  it('starts, lists all 15 tools, computes, and writes calibration only to the configured file', async () => {
    expect(existsSync(entry), 'run `pnpm build` first (the test script does)').toBe(true);
    const file = join(dir, 'log', 'calibration.jsonl');
    const client = new Client({ name: 'stdio-smoke', version: '0.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [entry],
        env: { PATH: process.env.PATH ?? '', CANDOR_CALIBRATION_FILE: file, CANDOR_CODE_ROOTS: dir },
        stderr: 'pipe',
      }),
    );
    try {
      expect((await client.listTools()).tools).toHaveLength(15);
      const be = await client.callTool({ name: 'break_even', arguments: { fixedCosts: 50000, unitMargin: 25 } });
      expect((be.structuredContent as { data: { value: number } }).data.value).toBe(2000);
      const base = await client.callTool({ name: 'base_rate_get', arguments: { referenceClass: 'restaurant in Germany', metric: 'survival-3y' } });
      expect(be.isError ?? false).toBe(false);
      // The bundled Eurostat data must ship with the build.
      expect((base.structuredContent as { ok: boolean; error?: { code: string } }).error?.code ?? 'OK').not.toBe('INTERNAL');
      const logged = await client.callTool({ name: 'calibration_log', arguments: { question: 'Q?', probability: 0.4, resolveBy: '2027-01-01' } });
      expect(logged.isError ?? false).toBe(false);
      expect(readFileSync(file, 'utf8')).toContain('"probability":0.4');
      expect(statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      await client.close();
    }
  }, 30_000);
});
