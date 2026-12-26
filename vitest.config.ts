import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// Unit tests run in plain Node, so only modules that don't import electron are
// testable here.
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared') } },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts']
  }
})
