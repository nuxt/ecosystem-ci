import type { RunOptions } from '../types.ts'
import { runInRepo } from '../utils.ts'

export const skip = 'it pins `@nuxt/image@^1`, which does not typecheck against current unhead'

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'antoinezanardi/antoinezanardi.fr',
    branch: 'master',
    build: ['build'],
    test: [
      'test:unit:cov',
      'test:cucumber:prepare',
      'test:cucumber',
    ],
  })
}
