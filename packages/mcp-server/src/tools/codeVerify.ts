import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readFile, realpath, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join, relative, sep } from 'node:path';
import { fail, ok, type ToolResult } from '../core/errors.js';
import { wrapUntrusted, type Untrusted } from '../core/untrusted.js';

export const VERIFY_COMMANDS = ['test', 'lint', 'typecheck'] as const;
export type VerifyCommand = (typeof VERIFY_COMMANDS)[number];

export type ResolveCommand = (dir: string, command: VerifyCommand) => Promise<{ argv: [string, ...string[]] } | { skip: string }>;

export interface CodeVerifyOptions {
  transport: 'stdio' | 'http';
  /** Directories the user confirmed; projects must be inside one (after resolving symlinks). */
  allowedRoots: string[];
  resolveCommand?: ResolveCommand;
  /** Run inside a network namespace when the OS allows it. Default true. */
  isolateNetwork?: boolean;
}

export interface CodeVerifyRequest {
  projectDir: string;
  commands?: VerifyCommand[];
  timeoutMs?: number;
}

export interface CommandResult {
  command: VerifyCommand;
  /** Process exit code; -1 when killed (timeout or signal). */
  exitCode: number;
  durationMs: number;
  timedOut: boolean;
  /** Last part of combined stdout/stderr: the project's own text, untrusted. */
  outputTail: Untrusted;
  truncated: boolean;
}

export interface CodeVerifyResult {
  results: CommandResult[];
  skipped: { command: VerifyCommand; reason: string }[];
  networkIsolated: boolean;
  notes: string[];
}

const TAIL_CHARS = 4000;
const CAPTURE_CHARS = 64_000;
const DEFAULT_TIMEOUT_MS = 120_000;
const ENV_ALLOW = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'USER'];

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch (e: unknown) {
    if (e instanceof Error && 'code' in e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return false;
    throw e;
  }
}

/** Default mapping from the three allowed commands to the project's own tooling. No shell is ever involved. */
export const defaultResolveCommand: ResolveCommand = async (dir, command) => {
  if (await exists(join(dir, 'package.json'))) {
    let scripts: Record<string, unknown> = {};
    try {
      const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as unknown;
      if (typeof pkg === 'object' && pkg !== null && 'scripts' in pkg && typeof pkg.scripts === 'object' && pkg.scripts !== null) {
        scripts = pkg.scripts as Record<string, unknown>;
      }
    } catch (e: unknown) {
      // The parser's message quotes file content (project text), so it is not echoed.
      return { skip: `package.json could not be read (${e instanceof SyntaxError ? 'not valid JSON' : 'read error'})` };
    }
    if (typeof scripts[command] !== 'string') return { skip: `no "${command}" script in package.json` };
    const pm = (await exists(join(dir, 'pnpm-lock.yaml')))
      ? 'pnpm'
      : (await exists(join(dir, 'yarn.lock')))
        ? 'yarn'
        : (await exists(join(dir, 'bun.lock'))) || (await exists(join(dir, 'bun.lockb')))
          ? 'bun'
          : 'npm';
    return { argv: [pm, 'run', command] };
  }
  if (await exists(join(dir, 'Cargo.toml'))) {
    return { argv: command === 'test' ? ['cargo', 'test'] : command === 'lint' ? ['cargo', 'clippy'] : ['cargo', 'check'] };
  }
  if (await exists(join(dir, 'go.mod'))) {
    return { argv: command === 'test' ? ['go', 'test', './...'] : command === 'lint' ? ['go', 'vet', './...'] : ['go', 'build', './...'] };
  }
  for (const f of ['pyproject.toml', 'pytest.ini', 'setup.cfg', 'tox.ini']) {
    if (await exists(join(dir, f))) {
      return command === 'test' ? { argv: ['python3', '-m', 'pytest', '-q'] } : { skip: `no standard ${command} command for a Python project` };
    }
  }
  return { skip: 'unknown project type (no package.json, Cargo.toml, go.mod or pyproject.toml)' };
};

async function findExecutable(name: string, pathVar: string): Promise<string | null> {
  const candidates = name.includes('/') ? [name] : pathVar.split(delimiter).filter(Boolean).map((d) => join(d, name));
  for (const c of candidates) {
    try {
      await access(c, constants.X_OK);
      const s = await stat(c);
      if (s.isFile()) return c;
    } catch (e: unknown) {
      if (!(e instanceof Error && 'code' in e && (e.code === 'ENOENT' || e.code === 'EACCES' || e.code === 'ENOTDIR'))) throw e;
    }
  }
  return null;
}

let isolationProbe: Promise<boolean> | null = null;

/** Whether `unshare -rn` (unprivileged user + network namespace) works on this machine. Probed once. */
export function networkIsolationAvailable(): Promise<boolean> {
  isolationProbe ??= (async () => {
    const unshare = await findExecutable('unshare', process.env.PATH ?? '');
    const truth = await findExecutable('true', process.env.PATH ?? '');
    if (!unshare || !truth) return false;
    return new Promise<boolean>((resolve) => {
      const p = spawn(unshare, ['-rn', truth], { stdio: 'ignore' });
      p.on('error', () => {
        resolve(false);
      });
      p.on('exit', (code) => {
        resolve(code === 0);
      });
    });
  })();
  return isolationProbe;
}

function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (e: unknown) {
    if (!(e instanceof Error && 'code' in e && e.code === 'ESRCH')) throw e; // ESRCH: the group is already gone
  }
}

function run(argv: [string, ...string[]], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ exitCode: number; timedOut: boolean; output: string; total: number; durationMs: number }> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const [cmd, ...args] = argv;
    const child = spawn(cmd, args, { cwd, env, shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let total = 0;
    let timedOut = false;
    let exitCode = -1;
    const take = (chunk: Buffer) => {
      const s = chunk.toString('utf8');
      total += s.length;
      output = (output + s).slice(-CAPTURE_CHARS);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('exit', (code) => {
      exitCode = timedOut || code === null ? -1 : code;
      killGroup(child.pid); // stray background processes must not outlive the check
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve({ exitCode, timedOut, output, total, durationMs: Math.round(performance.now() - started) });
    });
  });
}

/** Run a project's own test / lint / typecheck commands. Local stdio transport only. */
export function createCodeVerify(o: CodeVerifyOptions): (req: CodeVerifyRequest) => Promise<ToolResult<CodeVerifyResult>> {
  const resolveCommand = o.resolveCommand ?? defaultResolveCommand;
  return async (req) => {
    if (o.transport !== 'stdio') return fail('NOT_ALLOWED', 'code verification runs only in the local (stdio) server', false);
    if (o.allowedRoots.length === 0) {
      return fail('NOT_CONFIGURED', 'no project root is configured; the user must confirm which directories may be checked', false);
    }
    const commands = req.commands ?? ['test'];
    const bad = commands.filter((c) => !(VERIFY_COMMANDS as readonly string[]).includes(c));
    if (bad.length || commands.length === 0 || commands.length > VERIFY_COMMANDS.length) {
      return fail('INVALID_INPUT', `commands must be some of: ${VERIFY_COMMANDS.join(', ')}`, false);
    }
    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600_000) {
      return fail('INVALID_INPUT', 'timeoutMs must be between 1000 and 600000', false);
    }

    let dir: string;
    try {
      dir = await realpath(req.projectDir);
      if (!(await stat(dir)).isDirectory()) return fail('INVALID_INPUT', 'projectDir is not a directory', false);
    } catch (e: unknown) {
      if (e instanceof Error && 'code' in e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return fail('INVALID_INPUT', 'projectDir does not exist', false);
      throw e;
    }
    const roots = await Promise.all(o.allowedRoots.map((r) => realpath(r)));
    const inside = roots.some((r) => {
      const rel = relative(r, dir);
      return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    });
    if (!inside) return fail('NOT_ALLOWED', 'projectDir is outside the directories the user allowed', false);

    const env: NodeJS.ProcessEnv = { CI: '1', NO_COLOR: '1', FORCE_COLOR: '0', TERM: 'dumb' };
    for (const k of ENV_ALLOW) {
      const v = process.env[k];
      if (v !== undefined) env[k] = v;
    }
    const isolated = o.isolateNetwork !== false && (await networkIsolationAvailable());
    const unshare = isolated ? await findExecutable('unshare', env.PATH ?? '') : null;
    const notes = [
      isolated
        ? 'network blocked for the commands (Linux network namespace); tests that open network connections, even to localhost, may fail'
        : 'network is NOT isolated: unprivileged network namespaces are unavailable here, so the project commands can reach the network',
      'commands run with a minimal environment (no API keys or other server variables)',
    ];

    const results: CommandResult[] = [];
    const skipped: CodeVerifyResult['skipped'] = [];
    for (const command of commands) {
      const resolved = await resolveCommand(dir, command);
      if ('skip' in resolved) {
        skipped.push({ command, reason: resolved.skip });
        continue;
      }
      const [bin, ...args] = resolved.argv;
      const exe = await findExecutable(bin, env.PATH ?? '');
      if (exe === null) {
        skipped.push({ command, reason: `${bin} is not installed (not found on PATH)` });
        continue;
      }
      const argv: [string, ...string[]] = unshare ? [unshare, '-rn', exe, ...args] : [exe, ...args];
      const r = await run(argv, dir, env, timeoutMs);
      if (r.timedOut) notes.push(`${command} timed out after ${timeoutMs} ms and its process tree was killed`);
      results.push({
        command,
        exitCode: r.exitCode,
        durationMs: r.durationMs,
        timedOut: r.timedOut,
        outputTail: wrapUntrusted(r.output.slice(-TAIL_CHARS), `${command} output`),
        truncated: r.total > TAIL_CHARS,
      });
    }
    return ok({ results, skipped, networkIsolated: isolated, notes });
  };
}
