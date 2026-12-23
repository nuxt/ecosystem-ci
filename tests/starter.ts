import type { RunOptions } from '../types.d.ts'
import { runInRepo } from '../utils.ts'

export async function test(options: RunOptions) {
  const branches: Record<number, string> = { 3: 'v3', 4: 'v4', 5: 'v5-nightly' }
  await runInRepo({
    ...options,
    agent: 'pnpm',
    repo: 'nuxt/starter',
    branch: branches[options.nuxtMajor],
    build: ['build'],
    test: [],
  })
}
