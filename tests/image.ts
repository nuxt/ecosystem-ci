import type { RunOptions } from '../types.ts'
import { runInRepo } from '../utils.ts'

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'nuxt/image',
    beforeTest: 'pnpm playwright-core install chromium',
    build: ['dev:prepare', 'test:types', 'build'],
    test: ['test', 'test:built:types'],
    ...options.nuxtMajor >= 5 && {
      build: ['dev:prepare', 'build'],
      test: ['pnpm vitest run --project e2e nuxt-v5 vite-server.test vite-server-generate vite-server-external'],
    },
  })
}
