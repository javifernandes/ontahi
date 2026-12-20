import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: [
        'text',
        ['lcov', { projectRoot: fileURLToPath(new URL('../../', import.meta.url)) }],
      ],
      reportsDirectory: './coverage',
      // Integration tests execute the built workspace dependencies. V8 remaps them to source.
      allowExternal: true,
      include: [
        'src/**/*.ts',
        '**/core/dist/runtime/server/tasks/durable-operation-conformance.js',
        '**/core/dist/runtime/server/tasks/event-waits.js',
        '**/core/dist/runtime/server/events/atomic-publication.js',
        '**/core/dist/runtime/server/events/application.js',
        '**/core/dist/runtime/server/ontahi.js',
        '**/sql/dist/tasks/entity-storage.js',
        '**/sql/dist/tasks/entity-persistence.js',
      ],
      exclude: ['src/**/*.test.ts', 'src/**/*.test-support.ts'],
    },
    reporters: ['default', ['junit', { outputFile: './coverage/junit.xml' }]],
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
