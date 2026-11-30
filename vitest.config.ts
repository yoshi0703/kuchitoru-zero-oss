import { defineConfig } from 'vitest/config'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    clearMocks: true,
    coverage: {
      enabled: process.env.KUCHITORU_TEST_COVERAGE === '1',
      exclude: [
        'e2e/**',
        'scripts/test/**',
        '**/*.config.*',
        '**/*.d.ts',
      ],
      provider: 'v8',
      reportOnFailure: true,
      reporter: ['text', 'json-summary', 'html'],
      reportsDirectory: 'coverage',
      // Leave about one percentage point of headroom below the measured suite baseline.
      thresholds: {
        statements: 73,
        branches: 61,
        functions: 66,
        lines: 78,
      },
    },
    environment: 'jsdom',
    exclude: ['e2e/**', 'dist/**', 'node_modules/**', 'supabase/**'],
    include: [
      'src/**/*.{test,spec}.{ts,tsx}',
      'scripts/**/*.{test,spec}.{js,mjs,ts}',
    ],
    mockReset: true,
    passWithNoTests: false,
    restoreMocks: true,
    setupFiles: ['./scripts/test/setup.ts'],
    unstubEnvs: true,
    unstubGlobals: true,
  },
})
