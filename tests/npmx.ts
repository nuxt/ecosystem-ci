import type { RunOptions } from '../types.ts'
import { runInRepo } from '../utils.ts'

export const skip = {
  4: 'npmx.dev only runs on Nuxt 5',
}

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'npmx-dev/npmx.dev',
    shallow: false,
    build: [],
    test: ['build:test'],
  })
}
