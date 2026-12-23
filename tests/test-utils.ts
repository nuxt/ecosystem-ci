import type { RunOptions } from '../types.ts'
import { runInRepo } from '../utils.ts'

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    overrides: {
      'nitropack': false,
      'h3': false,
      'nitro': false,
      'vitest-environment-nuxt': false,
    },
    repo: 'nuxt/test-utils',
    build: ['pnpm playwright-core install chromium', 'dev:prepare', 'prepack'],
    test: [
      'pnpm --fail-if-no-match --filter !@nuxt/test-utils --filter !example-app-cucumber --filter !example-app-jest --filter !example-app-bun --filter !example-nitro-* -r test',
      'pnpm --fail-if-no-match --filter example-app-cucumber -r test',
    ],
    ...options.nuxtMajor >= 5 && {
      test: ['pnpm --fail-if-no-match --filter example-nitro-* -r test'],
    },
  })
}
