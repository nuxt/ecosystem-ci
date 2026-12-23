import type { RunOptions } from '../types.ts'
import { runInRepo } from '../utils.ts'

export const skip = {
  5: 'the examples do not declare `nitro` and `vue-router`, which Nuxt 5 requires',
}

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'nuxt/examples',
    build: [],
    test: ['build'],
  })
}
