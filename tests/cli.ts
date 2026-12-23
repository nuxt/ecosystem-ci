import type { RunOptions } from '../types.d.ts'
import { runInRepo } from '../utils.ts'

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'nuxt/cli',
    build: ['build', 'pnpm nuxt prepare playground'],
    test: ['test:dist', 'test:unit'],
    ...options.nuxtMajor >= 5 && {
      build: ['build'],
      test: ['pnpm --filter nuxt-cli-playground-nightly test'],
    },
    overrides: {
      'pkg-types': '^2.3.1',
    },
  })
}
