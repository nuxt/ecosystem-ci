import type { RunOptions } from '../types.ts'
import { runInRepo } from '../utils.ts'

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'nuxt-modules/storybook',
    build: ['dev:prepare', 'build', 'dev:build', 'example:showcase:build', 'example:showcase:storybook:build'],
    test: ['test'],
    overrides: {
      'pkg-types': '^2.3.1',
      ...options.nuxtMajor >= 5 && { nitro: true },
    },
  })
}
