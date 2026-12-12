import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'bench/**/*.test.ts'],
    // Tests that read Intel's multi-gigabyte files skip themselves when the source is absent.
    testTimeout: 120_000,
  },
})
