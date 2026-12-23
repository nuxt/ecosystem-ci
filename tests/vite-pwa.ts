import type { RunOptions } from '../types.d.ts'
import { runInRepo } from '../utils.ts'

export async function test(options: RunOptions) {
  await runInRepo({
    ...options,
    repo: 'vite-pwa/nuxt',
    branch: 'main',
    beforeTest: 'pnpm playwright install chromium',
    build: 'build',
    test: ['test:typecheck', 'test'],
    ...options.nuxtMajor >= 5 && {
      test: [
        'pnpm -C examples/playground-v5 run build',
        'pnpm -C examples/playground-v5 run generate',
        'pnpm -C examples/playground-assets-v5 run build',
      ],
    },
  })
}
