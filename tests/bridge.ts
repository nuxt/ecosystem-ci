import type { RunOptions } from '../types.ts'
import { runInRepo } from '../utils.ts'

const reason = 'Nuxt Bridge runs on Nuxt 2 with `@nuxt/kit` v3'

export const skip = {
  4: reason,
  5: reason,
}

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'nuxt/bridge',
    build: ['pnpm playwright-core install chromium', 'dev:prepare', 'build'],
    test: [
      'test:fixtures',
      'test:fixtures:dev',
      'test:fixtures:webpack',
      'test:fixtures:webpack:dev',
    ],
    overrides: {
      'nuxt': '^2.17.1',
      'vue': '^2.7.14',
      'vue-router': false,
      '@unhead/vue': false,
      '@vue/compiler-sfc': '^2.7.14',
      '@nuxt/webpack-builder': false,
      '@nuxt/vite-builder': false,
    },
  })
}
