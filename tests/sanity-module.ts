import type { RunOptions } from '../types.ts'
import { runInRepo } from '../utils.ts'

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'nuxt-modules/sanity',
    build: ['dev:prepare', 'build'],
    test: ['test'],
    ...options.nuxtMajor >= 5 && {
      build: ['dev:prepare:v5', 'build'],
      test: ['pnpm vitest run --project e2e v5'],
    },
  })
}
