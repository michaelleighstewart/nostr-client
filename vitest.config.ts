import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'infrastructure/lib/**/*.test.ts'],
    setupFiles: ['src/test/setup.ts']
  }
});
