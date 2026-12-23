import type { RunOptions } from '../types.ts'
import { runInRepo } from '../utils.ts'

export const skip = {
  5: 'its tests expect the TypeScript errors of a Nuxt 4 project',
}

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'nuxt/module-builder',
    build: ['pnpm -r dev:prepare'],
    test: ['test'],
  })
}
