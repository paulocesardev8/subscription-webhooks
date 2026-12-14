import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/global-setup.ts'],
    // Test files share one database, so they run one after another.
    fileParallelism: false,
    hookTimeout: 120_000,
  },
});
