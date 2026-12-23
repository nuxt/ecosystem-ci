import type { RunOptions } from '../types.d.ts'
import { runInRepo } from '../utils.ts'

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    branch: options.nuxtMajor >= 5 ? 'v4' : 'v3',
    repo: 'vuejs/pinia',
    build: ['pnpm run -r dev:prepare', 'build'],
    test: ['pnpm vitest packages/nuxt'],
    ...options.nuxtMajor >= 5 && { overrides: { nitro: true } },
  })
}
