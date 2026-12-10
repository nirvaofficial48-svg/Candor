import { defineConfig } from 'vitest/config';

// Live API smoke run: manual only, never in CI.
export default defineConfig({
  test: {
    include: ['test/live/**/*.live.ts'],
  },
});
