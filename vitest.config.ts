import { defineConfig } from 'vitest/config'

// Fast unit tests of pure logic: Node, no DOM, no rendering, no audio / video export.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
  },
})
