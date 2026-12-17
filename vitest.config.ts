import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // node:sqlite is experimental in Node 24; keep its warning out of test output.
    execArgv: ['--disable-warning=ExperimentalWarning'],
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          // The listening models are a 250 MB download; tests cover everything around them.
          env: { DC_SOUND_LISTEN: 'off' },
          include: ['tests/**/*.test.{ts,tsx}'],
          exclude: ['tests/smoke/**', 'tests/web/**', 'tests/extension/**', '**/node_modules/**'],
        },
      },
      {
        test: {
          name: 'smoke',
          environment: 'node',
          env: { DC_SOUND_LISTEN: 'off' },
          include: ['tests/smoke/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'web',
          environment: 'jsdom',
          include: ['tests/web/**/*.test.{ts,tsx}', 'tests/extension/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
});
