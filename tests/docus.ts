import type { RunOptions } from '../types.d.ts'
import { runInRepo } from '../utils.ts'

export const skip = {
  5: 'Docus only allows Nuxt 4 as its `nuxt` peer dependency',
}

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'nuxt-themes/docus',
    build: ['dev:prepare'],
    test: ['docs:build'],
  })
}
