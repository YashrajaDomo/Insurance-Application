import { defineConfig } from 'vitest/config';

// Test layers are selected by file suffix so every workspace follows one convention:
//   *.unit.test.ts         -> pure logic, no I/O
//   *.contract.test.ts     -> OpenAPI / event-schema producer & consumer drift checks
//   *.integration.test.ts  -> one service + real Postgres engine (PGlite) + in-memory bus
//   *.e2e.test.ts          -> all six services + gateway wired together in-process
// Test names reference acceptance criteria IDs from docs/requirements.md (e.g. "[AC-CLM-02]").
const shared = { environment: 'node' as const, testTimeout: 30_000, hookTimeout: 60_000 };
const exclude = ['**/node_modules/**', '**/dist/**'];

export default defineConfig({
  test: {
    projects: [
      { test: { ...shared, name: 'unit', include: ['**/*.unit.test.ts'], exclude } },
      { test: { ...shared, name: 'contract', include: ['**/*.contract.test.ts'], exclude } },
      { test: { ...shared, name: 'integration', include: ['**/*.integration.test.ts'], exclude } },
      {
        test: {
          ...shared,
          name: 'e2e',
          include: ['tests/e2e/**/*.e2e.test.ts'],
          exclude,
          fileParallelism: false,
        },
      },
      // React component tests (jsdom); project name "frontend".
      'frontend/vitest.config.ts',
    ],
  },
});
