// Cross-platform `pnpm golden:update`: rerun the compile tests in update mode.
// Review the resulting diff in test/golden/ before committing it.
import { spawnSync } from 'node:child_process';

if (process.env.CI) {
  console.error('refusing to update goldens in CI');
  process.exit(1);
}

const result = spawnSync('vitest', ['run', 'test/compile.test.ts'], {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, CANDOR_UPDATE_GOLDENS: '1' },
});
if (result.error) {
  console.error(`failed to run vitest: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
