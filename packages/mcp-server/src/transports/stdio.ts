#!/usr/bin/env node
import { delimiter, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createServer, type ServerOptions } from '../server.js';
import { defaultCalibrationFile } from '../tools/calibration.js';

/**
 * Local configuration, from the environment of the user's own MCP client:
 * - CANDOR_CODE_ROOTS: directories code_verify may run in, separated by the OS path delimiter (":" on Linux/macOS).
 * - CANDOR_CALIBRATION_FILE: the calibration log (default: $XDG_DATA_HOME/candor/calibration.jsonl).
 * Relative paths are refused: the meaning would depend on wherever the client starts the server.
 */
export function configFromEnv(env: Record<string, string | undefined>): Pick<ServerOptions, 'codeRoots' | 'calibrationFile'> {
  const roots = (env.CANDOR_CODE_ROOTS ?? '').split(delimiter).filter((r) => r.trim() !== '');
  const bad = roots.find((r) => !isAbsolute(r));
  if (bad !== undefined) throw new Error('CANDOR_CODE_ROOTS must list absolute paths');
  const file = env.CANDOR_CALIBRATION_FILE?.trim();
  if (file && !isAbsolute(file)) throw new Error('CANDOR_CALIBRATION_FILE must be an absolute path');
  return { codeRoots: roots, calibrationFile: file || defaultCalibrationFile() };
}

export async function main(): Promise<void> {
  const server = createServer({ transport: 'stdio', tier: 'local', ...configFromEnv(process.env) });
  await server.connect(new StdioServerTransport());
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e: unknown) => {
    process.stderr.write(`candor: could not start: ${e instanceof Error ? e.message : 'unknown error'}\n`);
    process.exit(1);
  });
}
