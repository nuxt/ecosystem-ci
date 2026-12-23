import type { RunOptions } from '../types.d.ts'
import { runInRepo } from '../utils.ts'

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    shallow: false,
    overrides: {
      'vue-router': 'latest',
    },
    branch: 'main',
    beforeTest: 'pnpm playwright-core install chromium',
    repo: 'nuxt-modules/i18n',
    build: ['build'],
    test: ['test'],
    ...options.nuxtMajor >= 5 && {
      build: ['build', 'pnpm -C playground-v5 exec nuxt prepare'],
      test: ['pnpm vitest run specs/nuxt_v5.spec.ts'],
    },
  })
}
