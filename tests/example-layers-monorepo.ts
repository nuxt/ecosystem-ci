import type { RunOptions } from '../types.d.ts'
import { runInRepo } from '../utils.ts'

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'nuxt/example-layers-monorepo',
    build: ['prepare'],
    test: ['pnpm run -r typecheck'],
    ...options.nuxtMajor >= 5 && { overrides: { nitro: true } },
  })
}
