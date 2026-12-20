import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      reporter: ['text', ['lcov', { projectRoot: '../..' }]],
      allowExternal: true,
      // The integration suite exercises the shared SQL binding through its built entry point.
      include: ['src/**/*.ts', '**/sql/dist/tasks/entity-persistence.js'],
      exclude: ['src/**/*.test.ts', 'src/**/*.test-support.ts'],
    },
  },
});
