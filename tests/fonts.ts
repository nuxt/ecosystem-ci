import type { RunOptions } from '../types.js'
import { runInRepo } from '../utils.ts'

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'nuxt/fonts',
    build: ['dev:prepare'],
    test: ['test'],
    overrides: {
      esbuild: 'latest',
    },
    ...options.nuxtMajor >= 5 && {
      build: ['pnpm nuxt-module-build build --stub', 'pnpm nuxt-module-build prepare', 'pnpm -C playgrounds/nuxt5 exec nuxt prepare'],
      test: ['pnpm vitest run nuxt5'],
    },
  })
}
