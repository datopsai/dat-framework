// ============================================================================
// DAT Platform - Vitest Configuration
// ============================================================================

import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    // Global test settings
    globals: true,
    environment: 'node',

    // Include patterns
    include: ['tests/**/*.test.ts', 'tests/**/*.spec.ts'],

    // Exclude patterns
    exclude: ['node_modules', 'dist', '**/e2e/**'],

    // Setup files
    setupFiles: ['./tests/setup.ts'],

    // Coverage configuration
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      reportsDirectory: './coverage',
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/**/*.spec.ts',
        'src/**/index.ts',
        'node_modules',
      ],
      thresholds: {
        lines: 60,
        branches: 60,
        functions: 60,
        statements: 60,
      },
    },

    // Timeouts
    testTimeout: 10000,
    hookTimeout: 10000,

    // Reporter configuration
    reporters: ['default', 'html'],
    outputFile: {
      html: './test-results/index.html',
    },

    // Pool configuration for parallel execution
    pool: 'threads',
    poolOptions: {
      threads: {
        singleThread: false,
        maxThreads: 4,
        minThreads: 1,
      },
    },

    // Watch mode configuration
    watch: false,
    watchExclude: ['node_modules', 'dist', 'coverage'],

    // Resolve aliases
    alias: {
      '@dat/types': path.resolve(__dirname, 'src/shared/types/src'),
      '@dat/crypto': path.resolve(__dirname, 'src/shared/crypto/src'),
      '@dat/agent-sdk': path.resolve(__dirname, 'packages/agent-sdk/src'),
    },
  },

  // Define configuration
  define: {
    'process.env.NODE_ENV': JSON.stringify('test'),
  },
});
