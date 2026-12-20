import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/core/test/**/*.test.ts',
      'cli/**/*.test.ts',
      'apps/web/src/**/*.test.{ts,tsx}',
      'apps/server/**/*.test.ts',
    ],
    environment: 'node',
  },
});
