import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      reporter: ['text', ['lcov', { projectRoot: '../..' }]],
      allowExternal: true,
      // The integration suite exercises the shared binding and host runtime through built entry points.
      include: [
        'src/**/*.ts',
        '**/sql/dist/tasks/entity-persistence.js',
        '**/sql/dist/tasks/entity-storage.js',
        '**/core/dist/runtime/server/tasks/in-process-adapter.js',
      ],
      exclude: ['src/**/*.test.ts', 'src/**/*.test-support.ts'],
    },
  },
});
