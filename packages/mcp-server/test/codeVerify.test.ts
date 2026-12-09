import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createCodeVerify, defaultResolveCommand, networkIsolationAvailable, type ResolveCommand } from '../src/tools/codeVerify.js';
import { UntrustedSchema } from '../src/core/untrusted.js';

const skipOf = (r: { argv: string[] } | { skip: string }): string => ('skip' in r ? r.skip : `ran ${r.argv.join(' ')}`);

const base = mkdtempSync(join(tmpdir(), 'candor-codeverify-'));
const root = join(base, 'root');
const project = join(root, 'proj');
const outside = join(base, 'outside');
mkdirSync(project, { recursive: true });
mkdirSync(outside, { recursive: true });
afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

/** Test resolver: every allowed command runs `node -e <script>` (no shell). */
function nodeScript(script: string): ResolveCommand & { calls: number } {
  const r = Object.assign(
    () => {
      r.calls++;
      return Promise.resolve({ argv: ['node', '-e', script] as [string, ...string[]] });
    },
    { calls: 0 },
  );
  return r;
}

describe('codeVerify', () => {
  it('refuses under the http transport, before touching the filesystem', async () => {
    const resolve = nodeScript('process.exit(0)');
    const r = await createCodeVerify({ transport: 'http', allowedRoots: [root], resolveCommand: resolve })({ projectDir: project });
    expect(r.ok ? 'OK' : r.error.code).toBe('NOT_ALLOWED');
    expect(resolve.calls).toBe(0);
  });

  it('rejects paths outside the allowed root: parent, sibling, symlink escape; and needs a root configured', async () => {
    const link = join(root, 'escape');
    if (!existsSync(link)) symlinkSync(outside, link);
    const resolve = nodeScript('process.exit(0)');
    const verify = createCodeVerify({ transport: 'stdio', allowedRoots: [root], resolveCommand: resolve });
    for (const projectDir of [join(project, '..', '..'), outside, link, '/']) {
      const r = await verify({ projectDir });
      expect(r.ok ? 'OK' : r.error.code, projectDir).toBe('NOT_ALLOWED');
    }
    const missing = await verify({ projectDir: join(root, 'does-not-exist') });
    expect(missing.ok ? 'OK' : missing.error.code).toBe('INVALID_INPUT');
    const none = await createCodeVerify({ transport: 'stdio', allowedRoots: [], resolveCommand: resolve })({ projectDir: project });
    expect(none.ok ? 'OK' : none.error.code).toBe('NOT_CONFIGURED');
    expect(resolve.calls).toBe(0);
  });

  it('command allowlist only: anything but test/lint/typecheck is refused, nothing runs', async () => {
    const resolve = nodeScript('process.exit(0)');
    const verify = createCodeVerify({ transport: 'stdio', allowedRoots: [root], resolveCommand: resolve });
    for (const commands of [['rm -rf /'], ['test', 'build'], ['test; curl evil.example']]) {
      const r = await verify({ projectDir: project, commands: commands as never });
      expect(r.ok ? 'OK' : r.error.code, commands.join(',')).toBe('INVALID_INPUT');
    }
    expect(resolve.calls).toBe(0);
  });

  it('reports exit codes and duration for each command', async () => {
    const verify = createCodeVerify({ transport: 'stdio', allowedRoots: [root], resolveCommand: nodeScript('console.log("ran"); process.exit(3)') });
    const r = await verify({ projectDir: project, commands: ['test', 'lint'] });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.results.map((x) => [x.command, x.exitCode])).toEqual([['test', 3], ['lint', 3]]);
    expect(r.data.results[0]?.durationMs).toBeGreaterThanOrEqual(0);
    expect(r.data.results[0]?.outputTail.text).toContain('ran');
  });

  it('times out and kills the whole process tree', async () => {
    const pidFile = join(base, 'grandchild.pid');
    const script = `
      const { spawn } = require('node:child_process');
      const c = spawn(process.execPath, ['-e', 'require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      setInterval(() => {}, 1000);`;
    const verify = createCodeVerify({ transport: 'stdio', allowedRoots: [root], resolveCommand: nodeScript(script) });
    const r = await verify({ projectDir: project, timeoutMs: 1500 });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.results[0]).toMatchObject({ timedOut: true, exitCode: -1 });
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await new Promise((res) => setTimeout(res, 300));
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
  }, 15_000);

  it('output is untrusted-wrapped and truncated to the tail', async () => {
    const verify = createCodeVerify({ transport: 'stdio', allowedRoots: [root], resolveCommand: nodeScript('process.stdout.write("x".repeat(100000) + "END")') });
    const r = await verify({ projectDir: project });
    if (!r.ok) throw new Error(r.error.message);
    const out = r.data.results[0];
    expect(UntrustedSchema.safeParse(out?.outputTail).success).toBe(true);
    expect(out?.outputTail.text.length).toBeLessThanOrEqual(4000);
    expect(out?.outputTail.text.endsWith('END')).toBe(true);
    expect(out?.truncated).toBe(true);
  });

  it('does not pass the server environment (secrets) to the command', async () => {
    process.env.CANDOR_TEST_SECRET = 's3cr3t-value';
    const verify = createCodeVerify({ transport: 'stdio', allowedRoots: [root], resolveCommand: nodeScript('console.log(JSON.stringify(process.env))') });
    const r = await verify({ projectDir: project });
    delete process.env.CANDOR_TEST_SECRET;
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.results[0]?.outputTail.text).not.toContain('s3cr3t-value');
    expect(r.data.results[0]?.outputTail.text).toContain('"CI":"1"');
  });

  it('network: blocked when isolation is available, and reported honestly when it is not', async () => {
    const script = 'fetch("https://example.com").then(() => console.log("NET-OPEN")).catch(() => console.log("NET-BLOCKED"))';
    const isolated = await networkIsolationAvailable();
    const verify = createCodeVerify({ transport: 'stdio', allowedRoots: [root], resolveCommand: nodeScript(isolated ? script : 'process.exit(0)') });
    const r = await verify({ projectDir: project });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.networkIsolated).toBe(isolated);
    if (isolated) expect(r.data.results[0]?.outputTail.text).toContain('NET-BLOCKED');
    else expect(r.data.notes.join(' ')).toMatch(/network is NOT isolated/);
  }, 20_000);

  it('a missing tool is reported as skipped, not as a pass or a crash', async () => {
    const resolve: ResolveCommand = () => Promise.resolve({ argv: ['candor-no-such-binary-xyz'] });
    const r = await createCodeVerify({ transport: 'stdio', allowedRoots: [root], resolveCommand: resolve })({ projectDir: project });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.results).toHaveLength(0);
    expect(r.data.skipped[0]?.reason).toMatch(/not installed|not found/);
  });

  it('rejects timeouts outside 1s–10min', async () => {
    const verify = createCodeVerify({ transport: 'stdio', allowedRoots: [root], resolveCommand: nodeScript('process.exit(0)') });
    for (const timeoutMs of [0, 999, 600_001]) {
      const r = await verify({ projectDir: project, timeoutMs });
      expect(r.ok ? 'OK' : r.error.code).toBe('INVALID_INPUT');
    }
  });
});

describe('defaultResolveCommand', () => {
  function proj(files: Record<string, string>): string {
    const d = mkdtempSync(join(root, 'p-'));
    for (const [f, c] of Object.entries(files)) writeFileSync(join(d, f), c);
    return d;
  }

  it('uses the project package manager and only scripts the project defines', async () => {
    const d = proj({ 'package.json': JSON.stringify({ scripts: { test: 'vitest run', typecheck: 'tsc' } }), 'pnpm-lock.yaml': '' });
    expect(await defaultResolveCommand(d, 'test')).toEqual({ argv: ['pnpm', 'run', 'test'] });
    expect(await defaultResolveCommand(d, 'typecheck')).toEqual({ argv: ['pnpm', 'run', 'typecheck'] });
    expect(skipOf(await defaultResolveCommand(d, 'lint'))).toMatch(/no "lint" script/);
    const n = proj({ 'package.json': JSON.stringify({ scripts: { test: 'jest' } }) });
    expect(await defaultResolveCommand(n, 'test')).toEqual({ argv: ['npm', 'run', 'test'] });
  });

  it('knows Python, Rust and Go projects; unknown projects are skipped', async () => {
    expect(await defaultResolveCommand(proj({ 'pyproject.toml': '' }), 'test')).toEqual({ argv: ['python3', '-m', 'pytest', '-q'] });
    expect(await defaultResolveCommand(proj({ 'Cargo.toml': '' }), 'lint')).toEqual({ argv: ['cargo', 'clippy'] });
    expect(await defaultResolveCommand(proj({ 'go.mod': '' }), 'test')).toEqual({ argv: ['go', 'test', './...'] });
    expect(skipOf(await defaultResolveCommand(proj({}), 'test'))).toMatch(/project type/);
  });

  it('a broken package.json is skipped with a reason', async () => {
    expect(skipOf(await defaultResolveCommand(proj({ 'package.json': '{not json' }), 'test'))).toMatch(/package.json/);
  });
});
