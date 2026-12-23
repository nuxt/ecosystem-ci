import type { RunOptions } from '../types.ts'
import { runInRepo } from '../utils.ts'

export const skip = {
  5: 'Elk uses `vue-router` v4, which Nuxt 5 does not support',
}

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'elk-zone/elk',
    build: ['pnpm nuxi prepare'],
    test: ['test', 'test:typecheck'],
  })
}
