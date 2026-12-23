import type { RunOptions } from '../types.d.ts'
import { runInRepo } from '../utils.ts'

export const skip = {
  5: 'Nuxt UI does not support the `useCookie` types and component names of Nuxt 5 yet',
}

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    branch: 'v4',
    repo: 'nuxt/ui',
    build: ['dev:prepare'],
    test: ['typecheck', 'test', 'build'],
  })
}
