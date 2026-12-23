import type { RunOptions } from '../types.d.ts'
import { runInRepo } from '../utils.ts'

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'nuxt-modules/sitemap',
    branch: 'main',
    build: ['build'],
    test: 'test',
    ...options.nuxtMajor >= 5 && {
      installDirs: ['test/fixtures/nuxt5'],
      build: [],
      test: ['test:nuxt5'],
      overrides: { nitro: true },
    },
  })
}
