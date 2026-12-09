import { defineConfig } from 'vitest/config';

// Live API smoke run: manual only, never in CI (plan 03 Task 3).
export default defineConfig({
  test: {
    include: ['test/live/**/*.live.ts'],
  },
});
