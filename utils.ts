import type {
  CommandOptions,
  EnvironmentData,
  Overrides,
  ProcessEnv,
  RepoOptions,
  RunOptions,
  Task,
} from './types.d.ts'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as actionsCore from '@actions/core'
// eslint-disable-next-line node/no-unpublished-import
import { AGENTS, detect, getCommand, serializeCommand } from '@antfu/ni'
import { execaCommand } from 'execa'
import { $fetch } from 'ofetch'
import { isCI } from 'std-env'
// eslint-disable-next-line node/no-unpublished-import
import { findMaxSatisfying, getMajor, isEqual, isValid, satisfies } from 'verkit'
import YAML from 'yaml'

const isGitHubActions = !!process.env.GITHUB_ACTIONS

let nuxtPath: string
let cwd: string
let env: ProcessEnv

function cd(dir: string) {
  cwd = path.resolve(cwd, dir)
}

export async function $(literals: TemplateStringsArray, ...values: any[]) {
  const cmd = literals.reduce(
    (result, current, i) =>
      result + current + (values?.[i] != null ? `${values[i]}` : ''),
    '',
  )

  if (isGitHubActions) {
    actionsCore.startGroup(`${cwd} $> ${cmd}`)
  }
  else {
    console.log(`${cwd} $> ${cmd}`)
  }

  const proc = execaCommand(cmd, {
    env,
    stdio: 'pipe',
    cwd,
  })
  if (proc.stdin) {
    process.stdin.pipe(proc.stdin)
  }
  if (proc.stdout) {
    proc.stdout.pipe(process.stdout)
  }
  if (proc.stderr) {
    proc.stderr.pipe(process.stderr)
  }
  let result
  try {
    result = await proc
  }
  catch (error) {
    // Since we already piped the io to the parent process, we remove the duplicated
    // messages here so it's easier to read the error message.
    if (error.stdout)
      error.stdout = 'value removed by nuxt/ecosystem-ci'
    if (error.stderr)
      error.stderr = 'value removed by nuxt/ecosystem-ci'
    if (error.stdio)
      error.stdio = ['value removed by nuxt/ecosystem-ci']
    throw error
  }

  if (isGitHubActions) {
    actionsCore.endGroup()
  }

  return result.stdout
}

export async function setupEnvironment(): Promise<EnvironmentData> {
  const root = dirnameFrom(import.meta.url)
  const workspace = isCI ? path.resolve(os.tmpdir(), 'workspace') : path.resolve(root, 'workspace')
  nuxtPath = path.resolve(workspace, 'nuxt')
  cwd = process.cwd()
  env = {
    ...process.env,
    CI: 'true',
    TURBO_FORCE: 'true', // disable turbo caching, ecosystem-ci modifies things and we don't want replays
    YARN_ENABLE_IMMUTABLE_INSTALLS: 'false', // to avoid errors with mutated lockfile due to overrides
    NODE_OPTIONS: '--max-old-space-size=6144', // GITHUB CI has 7GB max, stay below
    ECOSYSTEM_CI: 'true', // flag for tests, can be used to conditionally skip irrelevant tests.
  }
  initWorkspace(workspace)
  return { root, workspace, nuxtPath, cwd, env }
}

function initWorkspace(workspace: string) {
  if (!fs.existsSync(workspace)) {
    fs.mkdirSync(workspace, { recursive: true })
  }
  const eslintrc = path.join(workspace, '.eslintrc.json')
  if (!fs.existsSync(eslintrc)) {
    fs.writeFileSync(eslintrc, '{"root":true}\n', 'utf-8')
  }
  const editorconfig = path.join(workspace, '.editorconfig')
  if (!fs.existsSync(editorconfig)) {
    fs.writeFileSync(editorconfig, 'root = true\n', 'utf-8')
  }
  const tsconfig = path.join(workspace, 'tsconfig.json')
  if (!fs.existsSync(tsconfig)) {
    fs.writeFileSync(tsconfig, '{}\n', 'utf-8')
  }
}

export async function setupRepo(options: RepoOptions) {
  if (options.branch == null) {
    options.branch = 'main'
  }
  if (options.shallow == null) {
    options.shallow = isCI
  }

  let { repo, commit, branch, tag, dir, shallow } = options
  if (!dir) {
    throw new Error('setupRepo must be called with options.dir')
  }
  if (!repo.includes(':')) {
    repo = `https://github.com/${repo}.git`
  }

  let needClone = true
  if (fs.existsSync(dir)) {
    const _cwd = cwd
    cd(dir)
    let currentClonedRepo: string | undefined
    try {
      currentClonedRepo = await $`git ls-remote --get-url`
    }
    catch {
      // when not a git repo
    }
    if (repo === currentClonedRepo) {
      const isShallow = (await $`git rev-parse --is-shallow-repository`).trim() === 'true'
      if (isShallow === shallow) {
        needClone = false
      }
    }
    cd(_cwd)

    if (needClone) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  if (needClone) {
    await $`git -c advice.detachedHead=false clone ${
      shallow ? '--depth=1 --no-tags' : ''
    } --branch ${tag || branch} ${repo} ${dir}`
  }
  cd(dir)
  await $`git clean -fdxq`
  if (!needClone && shallow && !commit) {
    await $`git remote set-branches origin ${branch}`
  }
  await $`git fetch ${shallow ? '--depth=1 --no-tags' : '--tags'} origin ${
    tag ? `tag ${tag}` : `${commit || branch}`
  }`
  if (shallow) {
    await $`git -c advice.detachedHead=false checkout ${
      tag ? `tags/${tag}` : `${commit || branch}`
    }`
  }
  else {
    await $`git checkout ${branch}`
    await $`git merge FETCH_HEAD`
    if (tag || commit) {
      await $`git reset --hard ${tag || commit}`
    }
  }
}

function toCommand(
  task: Task | Task[] | void,
  agent: (typeof AGENTS)[number],
): ((scripts: any) => Promise<any>) | void {
  return async (scripts: any) => {
    const tasks = Array.isArray(task) ? task : [task]
    for (const task of tasks) {
      if (task == null || task === '') {
        continue
      }
      else if (typeof task === 'string') {
        if (scripts[task] != null) {
          const runTaskWithAgent = getCommand(agent, 'run', [task])
          await $`${serializeCommand(runTaskWithAgent)}`
        }
        else {
          await $`${task}`
        }
      }
      else if (typeof task === 'function') {
        await task()
      }
      else if (task?.script) {
        if (scripts[task.script] != null) {
          const runTaskWithAgent = getCommand(agent, 'run', [
            task.script,
            ...(task.args ?? []),
          ])
          await $`${serializeCommand(runTaskWithAgent)}`
        }
        else {
          throw new Error(
            `invalid task, script "${task.script}" does not exist in package.json`,
          )
        }
      }
      else {
        throw new Error(
          `invalid task, expected string or function but got ${typeof task}: ${task}`,
        )
      }
    }
  }
}

// nuxt publishes a continuous release for every commit and PR head to pkg.pr.new
const PKG_PR_NEW_BASE = 'https://pkg.pr.new/nuxt/nuxt'

// packages published from the nuxt/nuxt monorepo, with their directories in it
const NUXT_PACKAGES: Record<string, string> = {
  'nuxt': 'packages/nuxt',
  '@nuxt/kit': 'packages/kit',
  '@nuxt/nitro-server': 'packages/nitro-server',
  '@nuxt/schema': 'packages/schema',
  '@nuxt/vite-builder': 'packages/vite',
  '@nuxt/webpack-builder': 'packages/webpack',
  '@nuxt/rspack-builder': 'packages/rspack',
}

// packages that only some nuxt majors publish, overridden wherever a project uses them but not
// installed into every project
const NUXT_OPTIONAL_PACKAGES: Record<string, string> = {
  '@nuxt/nitro-compat': 'packages/nitro-compat',
  '@nuxt/nitro-v3-server': 'packages/nitro-v3-server',
  '@nuxt/nitropack-server': 'packages/nitropack-server',
  '@nuxt/rsbuild-builder': 'packages/rsbuild',
  '@nuxt/vite-server': 'packages/vite-server',
}

/**
 * Resolve the commit sha a build-from-source run targets without cloning: an
 * explicit `--commit` wins, otherwise the current HEAD of `--branch` is looked
 * up via the GitHub API (falling back to `git ls-remote`). Returns null when
 * neither is available.
 */
async function resolveCommitSha(options: CommandOptions): Promise<string | null> {
  if (options.commit) {
    return options.commit
  }
  const repo = options.repo || 'nuxt/nuxt'
  const branch = options.branch || '4.x'
  try {
    const { stdout } = await execaCommand(
      `gh api repos/${repo}/commits/${branch} --jq .sha`,
      { env },
    )
    const sha = stdout.trim()
    if (sha) {
      return sha
    }
  }
  catch {
    // gh unavailable or unauthenticated, fall back to git ls-remote
  }
  try {
    const url = repo.includes(':') ? repo : `https://github.com/${repo}.git`
    const { stdout } = await execaCommand(`git ls-remote ${url} ${branch}`, { env })
    const sha = stdout.split(/\s/, 1)[0]?.trim()
    if (sha) {
      return sha
    }
  }
  catch {
    // network or ref resolution failure
  }
  return null
}

async function isAvailable(url: string): Promise<boolean> {
  try {
    await $fetch(url, { method: 'HEAD' })
    return true
  }
  catch {
    return false
  }
}

async function fetchNuxtMajor(repo: string, ref: string): Promise<number> {
  // raw.githubusercontent serves package.json as text/plain, so parse it
  // ourselves rather than relying on ofetch's content-type detection
  const { version } = await $fetch<{ version: string }>(
    `https://raw.githubusercontent.com/${repo}/${ref}/packages/nuxt/package.json`,
    { responseType: 'json' },
  )
  return parseMajorVersion(version)
}

/** Look up the nuxt major a run targets without cloning or building nuxt. */
export async function resolveNuxtMajor(options: CommandOptions): Promise<number> {
  if (options.release) {
    return parseMajorVersion(options.release)
  }
  return fetchNuxtMajor(
    options.repo || 'nuxt/nuxt',
    options.commit || options.tag || options.branch || '4.x',
  )
}

/**
 * Probe pkg.pr.new for a continuous release matching the resolved commit and,
 * if present, return the sha and nuxt major to use as overrides. Returns null
 * when no sha can be resolved or no build has been published, so callers fall
 * back to building from source.
 *
 * Whether a build has been published varies per commit, so a run silently uses
 * either mechanism. Set `SKIP_PKG_PR_NEW` to force the build-from-source path
 * when comparing the two.
 */
export async function resolvePkgPrNew(
  options: CommandOptions,
): Promise<{ sha: string, nuxtMajor: number } | null> {
  if (process.env.SKIP_PKG_PR_NEW) {
    console.log('SKIP_PKG_PR_NEW is set, building nuxt from source')
    return null
  }
  const sha = await resolveCommitSha(options)
  if (!sha) {
    return null
  }
  const url = `${PKG_PR_NEW_BASE}/nuxt@${sha}`
  if (!await isAvailable(url)) {
    return null
  }
  const repo = options.repo || 'nuxt/nuxt'
  let nuxtMajor: number
  try {
    nuxtMajor = await fetchNuxtMajor(repo, sha)
  }
  catch {
    return null
  }
  console.log(`continuous release available on ${url}`)
  actionsCore.exportVariable('PR_NEW', sha)
  return { sha, nuxtMajor }
}

export async function getNuxtNightlyVersion(): Promise<string | null> {
  const commit = execSync('git rev-parse --short HEAD', { cwd: nuxtPath }).toString('utf-8').trim().slice(0, 8)
  try {
    const { versions } = await $fetch('https://registry.npmjs.org/nuxt-nightly') as { versions: Record<string, any> }
    return Object.keys(versions).find(v => v.endsWith(`.${commit}`)) ?? null
  }
  catch (error) {
    console.warn(`Failed to get Nuxt nightly version for commit ${commit}:`, error)
  }
  return null
}

/**
 * Load nuxt's root manifest (for `resolutions`/`devDependencies` pins) and its
 * pnpm-workspace config. When a pkg.pr.new build is used there is no local
 * checkout, so fetch both from GitHub at the resolved commit instead.
 */
async function loadNuxtManifests(options: RunOptions): Promise<{
  resolutions?: Record<string, string>
  devDependencies?: Record<string, string>
  workspaceConfig: PnpmWorkspaceConfig
}> {
  if (options.prNew) {
    const repo = options.nuxtRepo || 'nuxt/nuxt'
    const base = `https://raw.githubusercontent.com/${repo}/${options.prNew}`
    const { resolutions, devDependencies } = await $fetch<{
      resolutions?: Record<string, string>
      devDependencies?: Record<string, string>
    }>(`${base}/package.json`, { responseType: 'json' })
    const workspaceYaml = (await $fetch(`${base}/pnpm-workspace.yaml`, {
      responseType: 'text',
    })) as string
    return {
      resolutions,
      devDependencies,
      workspaceConfig: parsePnpmWorkspaceConfig(workspaceYaml),
    }
  }
  const { resolutions, devDependencies } = JSON.parse(
    await fs.promises.readFile(
      path.join(options.nuxtPath, 'package.json'),
      'utf-8',
    ),
  )
  return {
    resolutions,
    devDependencies,
    workspaceConfig: readPnpmWorkspaceConfig(options.nuxtPath),
  }
}

export async function runInRepo(options: RunOptions & RepoOptions) {
  if (options.verify == null) {
    options.verify = true
  }
  if (options.skipGit == null) {
    options.skipGit = false
  }
  if (options.branch == null) {
    options.branch = 'main'
  }

  const {
    build,
    test,
    repo,
    branch,
    tag,
    commit,
    shallow,
    skipGit,
    verify,
    beforeInstall,
    beforeBuild,
    beforeTest,
  } = options

  const dir = path.resolve(
    options.workspace,
    options.dir || repo.substring(repo.lastIndexOf('/') + 1),
  )

  if (!skipGit) {
    await setupRepo({ repo, dir, branch, tag, commit, shallow })
  }
  else {
    cd(dir)
  }
  if (options.agent == null) {
    const detectedAgent = await detect({ cwd: dir, autoInstall: false })
    if (detectedAgent == null) {
      throw new Error(`Failed to detect packagemanager in ${dir}`)
    }
    options.agent = detectedAgent
  }
  if (!AGENTS.includes(options.agent)) {
    throw new Error(
      `Invalid agent ${options.agent}. Allowed values: ${AGENTS.join(', ')}`,
    )
  }
  const agent = options.agent
  const beforeInstallCommand = toCommand(beforeInstall, agent)
  const beforeBuildCommand = toCommand(beforeBuild, agent)
  const beforeTestCommand = toCommand(beforeTest, agent)
  const buildCommand = toCommand(build, agent)
  const testCommand = toCommand(test, agent)

  const pkgFile = path.join(dir, 'package.json')
  const pkg = JSON.parse(await fs.promises.readFile(pkgFile, 'utf-8'))

  await beforeInstallCommand?.(pkg.scripts)

  if (verify && test) {
    const frozenInstall = getCommand(agent, 'frozen')
    await $`${serializeCommand(frozenInstall)}`
    await beforeBuildCommand?.(pkg.scripts)
    await buildCommand?.(pkg.scripts)
    await beforeTestCommand?.(pkg.scripts)
    await testCommand?.(pkg.scripts)
  }
  const overrides = options.overrides || {}
  // A pin only steers the resolution of an edge that is already in the repo's graph. Tracking the
  // names separately keeps them out of the repo's own manifest, where they would show up as direct
  // dependencies the repo never declared.
  const resolutionPins = new Set<string>()
  const pinOverride = (name: string, value: string) => {
    overrides[name] ??= value
    resolutionPins.add(name)
  }
  const { resolutions, devDependencies, workspaceConfig: nuxtWorkspaceConfig }
    = await loadNuxtManifests(options)
  const resolveCatalogRef = (name: string, value?: string) => {
    if (!value?.startsWith('catalog:')) {
      return value
    }
    const catalogName = value.slice('catalog:'.length) || 'default'
    const catalog = catalogName === 'default'
      ? nuxtWorkspaceConfig.catalog
      : nuxtWorkspaceConfig.catalogs[catalogName]
    const resolved = catalog?.[name]
    if (!resolved) {
      throw new Error(
        `could not resolve ${value} for ${name} from nuxt pnpm-workspace.yaml catalogs`,
      )
    }
    return resolved
  }
  const pin = (name: string) =>
    resolveCatalogRef(
      name,
      devDependencies?.[name]
      || resolutions?.[name]
      || nuxtWorkspaceConfig.overrides[name],
    )

  const ecosystemPackages = [
    // 'ufo',
    // 'ofetch',
    // 'unstorage',
    'rollup',
    // 'consola',
    // 'vue-router',
  ]
  if (options.nuxtMajor >= 4) {
    ecosystemPackages.push(
      'vite',
      '@vitejs/plugin-vue',
      '@vitejs/plugin-vue-jsx',
    )
  }
  for (const ecosystemPackage of ecosystemPackages) {
    pinOverride(
      ecosystemPackage,
      await resolveEcosystemPackageVersion(ecosystemPackage, pin(ecosystemPackage)),
    )
  }
  if (options.release) {
    if (overrides.nuxt && overrides.nuxt !== options.release) {
      throw new Error(
        `conflicting overrides.nuxt=${overrides.nuxt} and --release=${options.release} config. Use either one or the other`,
      )
    }
    else {
      overrides.nuxt = options.release
    }
  }
  else if (options.prNew) {
    for (const name in NUXT_PACKAGES) {
      overrides[name] ??= `${PKG_PR_NEW_BASE}/${name}@${options.prNew}`
    }
    for (const name in NUXT_OPTIONAL_PACKAGES) {
      const url = `${PKG_PR_NEW_BASE}/${name}@${options.prNew}`
      if (await isAvailable(url)) {
        pinOverride(name, url)
      }
    }
  }
  else if (options.nightly) {
    for (const name in NUXT_PACKAGES) {
      overrides[name] ??= `npm:${name}-nightly@${options.nightly}`
    }
    for (const name in NUXT_OPTIONAL_PACKAGES) {
      if (await isAvailable(`https://registry.npmjs.org/${name}-nightly/${options.nightly}`)) {
        pinOverride(name, `npm:${name}-nightly@${options.nightly}`)
      }
    }
  }
  else {
    // if (pkg.name !== 'nuxi') {
    //   overrides.nuxi ??= `npm:nuxi-nightly`
    // }
    // if (pkg.name !== '@nuxt/test-utils') {
    //   overrides['@nuxt/test-utils'] ??= `npm:@nuxt/test-utils-nightly`
    // }

    const packed = await packNuxtPackages(options.nuxtPath, {
      ...NUXT_PACKAGES,
      ...NUXT_OPTIONAL_PACKAGES,
    })
    for (const [name, tarball] of Object.entries(packed)) {
      if (name in NUXT_PACKAGES) {
        overrides[name] ??= `file:${tarball}`
      }
      else {
        pinOverride(name, `file:${tarball}`)
      }
    }
  }

  if (options.nuxtMajor >= 5) {
    const nitroVersion = process.env.NITRO_VERSION === 'v3 nightly'
      ? 'npm:nitro-nightly@latest'
      : pin('nitro')
    if (nitroVersion) {
      if (overrides.nitro === true) {
        overrides.nitro = nitroVersion
      }
      else {
        pinOverride('nitro', nitroVersion)
      }
    }
    // `nitropack` in a Nuxt 5 project selects `@nuxt/nitropack-server`, which nuxt does not ship
    if (pkg.dependencies?.nitropack || pkg.devDependencies?.nitropack) {
      if (options.release) {
        overrides['@nuxt/nitropack-server'] ??= options.release
      }
      resolutionPins.delete('@nuxt/nitropack-server')
    }
  }

  if (!options.release) {
    const localOverrides = await buildOverrides(pkg, options, overrides)
    cd(dir) // buildOverrides changed dir, change it back
    Object.assign(overrides, localOverrides)
  }

  if (process.env.NITRO_VERSION === 'v3 nightly' && options.nuxtMajor < 5) {
    pinOverride('nitro', `npm:nitro-nightly@3x`)
    pinOverride('nitropack', `npm:nitro-nightly@3x`)
    pinOverride('h3', `npm:h3-nightly@2.0.0-1718872656.6765a6e`)
  }
  else if (process.env.NITRO_VERSION === 'v2 nightly') {
    pinOverride('nitropack', `npm:nitropack-nightly@latest`)
    if (options.nuxtMajor < 5) {
      pinOverride('h3', `npm:h3-nightly@latest`)
    }
  }
  else {
    const nitropackVersion = pin('nitropack')
    if (nitropackVersion) {
      pinOverride('nitropack', nitropackVersion)
    }
  }

  const unheadVersion = pin('@unhead/vue')
  if (unheadVersion) {
    pinOverride('@unhead/vue', unheadVersion)
    pinOverride('unhead', unheadVersion)
  }

  const vueResolution
    = overrides.vue === false ? false : overrides.vue || pin('vue')
  if (typeof vueResolution === 'string') {
    pinOverride('vue', vueResolution)
    pinOverride('@vue/compiler-sfc', vueResolution)
    if (vueResolution.match(/^[~^]?3/)) {
      pinOverride('@vue/compiler-ssr', vueResolution)
      pinOverride('@vue/runtime-dom', vueResolution)
      pinOverride('@vue/server-renderer', vueResolution)
      pinOverride('@vue/compiler-core', vueResolution)
      pinOverride('@vue/reactivity', vueResolution)
      pinOverride('@vue/shared', vueResolution)
      pinOverride('@vue/compiler-dom', vueResolution)
      pinOverride('@vue/runtime-core', vueResolution)
    }
  }
  await applyPackageOverrides(dir, pkg, overrides, options.agent, resolutionPins, options.nuxtMajor)
  for (const installDir of options.installDirs ?? []) {
    const nestedDir = path.join(dir, installDir)
    const nestedPkg = JSON.parse(await fs.promises.readFile(path.join(nestedDir, 'package.json'), 'utf-8'))
    cd(nestedDir)
    await applyPackageOverrides(nestedDir, nestedPkg, overrides, options.agent, resolutionPins, options.nuxtMajor)
    cd(dir)
  }
  // TODO: temporary workaround for type failures for stricter nuxt v4 options
  if (options.nuxtMajor === 4) {
    const nuxtrc = path.join(dir, '.nuxtrc')
    fs.appendFileSync(nuxtrc, '\ntypescript.tsConfig.compilerOptions.noUncheckedIndexedAccess=false\n', 'utf-8')
  }
  await beforeBuildCommand?.(pkg.scripts)
  await buildCommand?.(pkg.scripts)
  if (test) {
    await beforeTestCommand?.(pkg.scripts)
    await testCommand?.(pkg.scripts)
  }
  return { dir }
}

export async function setupNuxtRepo(options: Partial<RepoOptions>) {
  const repo = options.repo || 'nuxt/nuxt'
  await setupRepo({
    repo,
    dir: nuxtPath,
    branch: '4.x',
    ...options,
  })

  try {
    const rootPackageJsonFile = path.join(nuxtPath, 'package.json')
    const rootPackageJson = JSON.parse(
      await fs.promises.readFile(rootPackageJsonFile, 'utf-8'),
    )
    const nuxtMonoRepoNames = ['nuxt-framework']
    const { name } = rootPackageJson
    if (!nuxtMonoRepoNames.includes(name)) {
      throw new Error(
        `expected  "name" field of ${repo}/package.json to indicate nuxt monorepo, but got ${name}.`,
      )
    }
    const needsWrite = await overridePackageManagerVersion(
      rootPackageJson,
      'pnpm',
    )
    if (needsWrite) {
      fs.writeFileSync(
        rootPackageJsonFile,
        JSON.stringify(rootPackageJson, null, 2),
        'utf-8',
      )
      if (rootPackageJson.devDependencies?.pnpm) {
        await $`pnpm install -Dw pnpm --lockfile-only`
      }
    }
  }
  catch (e) {
    throw new Error(`Failed to setup nuxt repo`, { cause: e })
  }
}

export async function getPermanentRef() {
  if (!fs.existsSync(nuxtPath)) {
    return undefined
  }
  cd(nuxtPath)
  try {
    const ref = await $`git log -1 --pretty=format:%h`
    return ref
  }
  catch (e) {
    console.warn(`Failed to obtain perm ref. ${e}`)
    return undefined
  }
}

export async function buildNuxt({ verify = false }) {
  cd(nuxtPath)
  const frozenInstall = getCommand('pnpm', 'frozen')
  const runPrepare = getCommand('pnpm', 'run', ['dev:prepare'])
  const runBuild = getCommand('pnpm', 'run', ['build'])
  const runTest = getCommand('pnpm', 'run', ['test'])
  await $`${serializeCommand(frozenInstall)}`
  await $`${serializeCommand(runPrepare)}`
  await $`${serializeCommand(runBuild)}`
  if (verify) {
    await $`${serializeCommand(runTest)}`
  }
}

export async function bisectNuxt(
  good: string,
  runSuite: () => Promise<Error | void>,
) {
  // sometimes nuxt build modifies files in git, e.g. LICENSE.md
  // this would stop bisect, so to reset those changes
  const resetChanges = async () => $`git reset --hard HEAD`

  try {
    cd(nuxtPath)
    await resetChanges()
    await $`git bisect start`
    await $`git bisect bad`
    await $`git bisect good ${good}`
    let bisecting = true
    while (bisecting) {
      const commitMsg = await $`git log -1 --format=%s`
      const isNonCodeCommit = commitMsg.match(/^(?:release|docs)[:(]/)
      if (isNonCodeCommit) {
        await $`git bisect skip`
        continue // see if next commit can be skipped too
      }
      const error = await runSuite()
      cd(nuxtPath)
      await resetChanges()
      const bisectOut = await $`git bisect ${error ? 'bad' : 'good'}`
      bisecting = bisectOut.substring(0, 10).toLowerCase() === 'bisecting:' // as long as git prints 'bisecting: ' there are more revisions to test
    }
  }
  catch (e) {
    console.log('error while bisecting', e)
  }
  finally {
    try {
      cd(nuxtPath)
      await $`git bisect reset`
    }
    catch (e) {
      console.log('Error while resetting bisect', e)
    }
  }
}

function isLocalOverride(v: string): boolean {
  if (!v.includes('/') || v.startsWith('@')) {
    // not path-like (either a version number or a package name)
    return false
  }
  try {
    return !!fs.lstatSync(v)?.isDirectory()
  }
  catch (e) {
    if (e.code !== 'ENOENT') {
      throw e
    }
    return false
  }
}

/**
 * utility to override packageManager version
 *
 * @param pkg parsed package.json
 * @param pm package manager to override eg. `pnpm`
 * @returns {boolean} true if pkg was updated, caller is responsible for writing it to disk
 */
async function overridePackageManagerVersion(
  pkg: { [key: string]: any },
  pm: string,
): Promise<boolean> {
  const versionInUse = pkg.packageManager?.startsWith(`${pm}@`)
    ? pkg.packageManager.substring(pm.length + 1)
    : await $`${pm} --version`
  let overrideWithVersion: string | null = null
  if (pm === 'pnpm') {
    if (isEqual(versionInUse, '7.18.0')) {
      // avoid bug with absolute overrides in pnpm 7.18.0
      overrideWithVersion = '7.18.1'
    }
  }
  if (overrideWithVersion) {
    console.warn(
      `detected ${pm}@${versionInUse} used in ${pkg.name}, changing pkg.packageManager and pkg.engines.${pm} to enforce use of ${pm}@${overrideWithVersion}`,
    )
    // corepack reads this and uses pnpm @ newVersion then
    pkg.packageManager = `${pm}@${overrideWithVersion}`
    if (!pkg.engines) {
      pkg.engines = {}
    }
    pkg.engines[pm] = overrideWithVersion

    if (pkg.devDependencies?.[pm]) {
      // if for some reason the pm is in devDependencies, that would be a local version that'd be preferred over our forced global
      // so ensure it here too.
      pkg.devDependencies[pm] = overrideWithVersion
    }

    return true
  }
  return false
}

/**
 * Align `packageManager` pins in nested package.json files with the version we actually run.
 *
 * Suites often install inside their own fixtures (e.g. `pnpm install --dir test/fixtures/x`),
 * and those fixtures can pin a different package manager version than the repo root. pnpm
 * refuses to run on a mismatch and cannot switch versions while invoked through corepack, so
 * the install fails before the suite gets a chance to run.
 */
async function alignNestedPackageManagerPins(
  dir: string,
  pm: string,
  versionInUse: string,
) {
  const pin = `${pm}@${versionInUse}`
  const queue = [dir]
  if (!isValid(versionInUse)) {
    return
  }
  while (queue.length) {
    const current = queue.pop()!
    for (const entry of await fs.promises.readdir(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') {
          continue
        }
        queue.push(path.join(current, entry.name))
        continue
      }
      if (entry.name !== 'package.json' || current === dir) {
        continue
      }
      const file = path.join(current, entry.name)
      let nested: Record<string, any>
      try {
        nested = JSON.parse(await fs.promises.readFile(file, 'utf-8'))
      }
      catch {
        continue
      }
      let changed = false
      if (typeof nested.packageManager === 'string' && nested.packageManager.startsWith(`${pm}@`) && nested.packageManager !== pin) {
        nested.packageManager = pin
        changed = true
      }
      const devEnginesPm = nested.devEngines?.packageManager
      for (const declared of Array.isArray(devEnginesPm) ? devEnginesPm : [devEnginesPm]) {
        if (declared?.name === pm && typeof declared.version === 'string' && !satisfies(versionInUse, declared.version)) {
          declared.version = versionInUse
          changed = true
        }
      }
      if (changed) {
        console.warn(`aligned ${pm} pin in ${path.relative(dir, file)} with ${pin}`)
        await fs.promises.writeFile(file, `${JSON.stringify(nested, null, 2)}\n`, 'utf-8')
      }
    }
  }
}

async function relaxPnpmInstallPolicy(dir: string) {
  const workspaceFile = path.join(dir, 'pnpm-workspace.yaml')
  const doc = fs.existsSync(workspaceFile)
    ? YAML.parseDocument(await fs.promises.readFile(workspaceFile, 'utf-8'))
    : new YAML.Document({})
  doc.set('trustPolicy', 'off')
  // pnpm >=10 blocks dependency build scripts by default and fails the install
  // with ERR_PNPM_IGNORED_BUILDS. We install whatever the tested project needs,
  // so allow all builds rather than curate onlyBuiltDependencies per repo.
  doc.set('dangerouslyAllowAllBuilds', true)
  doc.delete('onlyBuiltDependencies')
  doc.delete('neverBuiltDependencies')
  // Our overrides pull in freshly-published versions and file: tarballs that
  // pnpm's install gates would otherwise reject, so disable them outright.
  doc.set('minimumReleaseAge', 0)
  doc.set('blockExoticSubdeps', false)
  doc.set('strictDepBuilds', false)
  // the manifests written here are newer than the lockfile, which pnpm would reject before a script
  doc.set('verifyDepsBeforeRun', false)
  // `patchedDependencies` keys pin an exact version, so overriding first-party
  // packages can move a transitive dependency off the patched version and make
  // pnpm fail the install with ERR_PNPM_UNUSED_PATCH.
  doc.set('allowUnusedPatches', true)
  await fs.promises.writeFile(workspaceFile, doc.toString(), 'utf-8')
}

interface PnpmWorkspaceConfig {
  overrides: Record<string, string>
  patchedDependencies: Record<string, string>
  catalog: Record<string, string>
  catalogs: Record<string, Record<string, string>>
}

function parsePnpmWorkspaceConfig(content: string): PnpmWorkspaceConfig {
  const parsed = YAML.parse(content) ?? {}
  return {
    overrides: parsed.overrides ?? {},
    patchedDependencies: parsed.patchedDependencies ?? {},
    catalog: parsed.catalog ?? {},
    catalogs: parsed.catalogs ?? {},
  }
}

function readPnpmWorkspaceConfig(dir: string): PnpmWorkspaceConfig {
  const workspaceFile = path.join(dir, 'pnpm-workspace.yaml')
  if (!fs.existsSync(workspaceFile)) {
    return { overrides: {}, patchedDependencies: {}, catalog: {}, catalogs: {} }
  }
  const parsed = YAML.parse(fs.readFileSync(workspaceFile, 'utf-8')) ?? {}
  return {
    overrides: parsed.overrides ?? {},
    patchedDependencies: parsed.patchedDependencies ?? {},
    catalog: parsed.catalog ?? {},
    catalogs: parsed.catalogs ?? {},
  }
}

const FIRST_PARTY_RE = /^(?:nuxt|@nuxt\/[a-z0-9-]+)$/

/**
 * Drop repo overrides that pnpm would prefer over ours: version-ranged selectors (`unhead@>=3`)
 * for any package we override, and parent-scoped selectors (`somePkg>@nuxt/kit`) for first-party
 * packages. `npm:` aliases (e.g. a playground on `nuxt-nightly@5x`) are kept.
 */
function stripCompetingOverrides(
  target: Record<string, string>,
  overrides: Record<string, string>,
) {
  const removed: string[] = []
  for (const [key, value] of Object.entries(target)) {
    if (key in overrides || String(value).startsWith('npm:')) {
      continue
    }
    // a `>` after a space, `|` or `@` is part of a version range
    const delimiter = key.search(/[^ |@]>/)
    const selector = delimiter === -1 ? key : key.slice(delimiter + 2)
    const versionAt = selector.indexOf('@', 1)
    const dependency = versionAt === -1 ? selector : selector.slice(0, versionAt)
    if ((delimiter === -1 || FIRST_PARTY_RE.test(dependency)) && dependency in overrides) {
      delete target[key]
      removed.push(key)
    }
  }
  return removed
}

function parseAliasSpecifier(name: string, specifier: unknown) {
  if (typeof specifier !== 'string' || !specifier.startsWith('npm:')) {
    return null
  }
  const target = specifier.slice('npm:'.length)
  const versionAt = target.indexOf('@', 1)
  const targetName = versionAt === -1 ? target : target.slice(0, versionAt)
  if (targetName === name) {
    return null
  }
  return { name: targetName, range: versionAt === -1 ? 'latest' : target.slice(versionAt + 1) }
}

async function resolveRegistryVersion(name: string, range: string) {
  if (isValid(range)) {
    return range
  }
  const packument = await $fetch<{ 'dist-tags': Record<string, string>, 'versions': Record<string, unknown> }>(
    `https://registry.npmjs.org/${name}`,
    { headers: { accept: 'application/vnd.npm.install-v1+json' } },
  )
  const version = packument['dist-tags'][range] ?? findMaxSatisfying(Object.keys(packument.versions), range)
  if (!version) {
    throw new Error(`could not resolve ${name}@${range} from the registry`)
  }
  return version
}

/**
 * Pin to the latest release within the major pinned by the Nuxt checkout, so a new major of an
 * ecosystem package is not forced onto a toolchain (for example Nitro's Rollup integration) that
 * does not support it yet. Falls back to the latest release when Nuxt does not pin the package.
 */
async function resolveEcosystemPackageVersion(name: string, pinned?: string) {
  if (!pinned) {
    return (await $fetch<{ version: string }>(
      `https://registry.npmjs.org/${name}/latest`,
    )).version
  }
  const current = await resolveRegistryVersion(name, pinned)
  return resolveRegistryVersion(name, `^${getMajor(current)}`)
}

function parseLockedAlias(dependency: string, locked: unknown) {
  if (typeof locked !== 'string') {
    return null
  }
  const reference = locked.replace(/\(.*$/, '')
  const versionAt = reference.indexOf('@', 1)
  if (versionAt === -1) {
    return null
  }
  const name = reference.slice(0, versionAt)
  const version = reference.slice(versionAt + 1)
  return name !== dependency && isValid(version) ? { name, version } : null
}

/**
 * Pin first-party dependencies aliased to another package (`nuxt: npm:nuxt-nightly@5x`), and the
 * first-party aliases within that package's subtree, to the versions in the repo's lockfile
 * (falling back to the registry) with `parent>dependency` overrides. pnpm applies a bare
 * override to aliased dependencies too; a parent selector takes precedence and matches the
 * parent's real package name. Unversioned parent selectors replace any the repo declares for the
 * same dependency. Aliases on the major under test are overridden like any other dependency.
 */
async function preserveAliasedDependencies(
  dir: string,
  overrides: Record<string, string>,
  nuxtMajor?: number,
) {
  const lockfile = path.join(dir, 'pnpm-lock.yaml')
  if (!fs.existsSync(lockfile)) {
    return {}
  }
  const isOverridden = (name: string) => FIRST_PARTY_RE.test(name) && name in overrides
  const isFirstParty = (name: string) => FIRST_PARTY_RE.test(name)
  const lock = parseLockfile(await fs.promises.readFile(lockfile, 'utf-8'))
  const preserved: Record<string, string> = {}
  const queue: { name: string, version: string }[] = []

  for (const [importer, entry] of Object.entries<any>(lock.importers ?? {})) {
    const manifestFile = path.join(dir, importer, 'package.json')
    if (!fs.existsSync(manifestFile)) {
      continue
    }
    const manifest = JSON.parse(await fs.promises.readFile(manifestFile, 'utf-8'))
    if (!manifest.name) {
      continue
    }
    const locked = { ...entry?.dependencies, ...entry?.devDependencies, ...entry?.optionalDependencies }
    const declared = { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies }
    for (const [name, specifier] of Object.entries(declared)) {
      const alias = isFirstParty(name) && parseAliasSpecifier(name, specifier)
      if (!alias) {
        continue
      }
      const lockedAlias = locked[name]?.specifier === specifier
        ? parseLockedAlias(name, locked[name].version)
        : null
      const version = lockedAlias?.name === alias.name
        ? lockedAlias.version
        : await resolveRegistryVersion(alias.name, alias.range)
      if (getMajor(version) === nuxtMajor) {
        continue
      }
      if (isOverridden(name)) {
        preserved[`${manifest.name}>${name}`] = `npm:${alias.name}@${version}`
      }
      queue.push({ name: alias.name, version })
    }
  }

  const snapshots = new Map<string, Record<string, unknown>>()
  for (const [key, entry] of Object.entries<any>({ ...lock.packages, ...lock.snapshots })) {
    const id = key.replace(/^\//, '').replace(/\(.*$/, '')
    snapshots.set(id, { ...entry?.dependencies, ...entry?.optionalDependencies, ...snapshots.get(id) })
  }

  const visited = new Set<string>()
  while (queue.length) {
    const { name, version } = queue.shift()!
    if (visited.has(`${name}@${version}`)) {
      continue
    }
    visited.add(`${name}@${version}`)
    const aliases: { dependency: string, name: string, version: string }[] = []
    const snapshot = snapshots.get(`${name}@${version}`)
    if (snapshot) {
      for (const [dependency, reference] of Object.entries(snapshot)) {
        const alias = isFirstParty(dependency) && parseLockedAlias(dependency, reference)
        if (alias) {
          aliases.push({ dependency, ...alias })
        }
      }
    }
    else {
      const manifest = await $fetch<Record<string, any>>(`https://registry.npmjs.org/${name}/${version}`)
      for (const [dependency, specifier] of Object.entries({ ...manifest.peerDependencies, ...manifest.dependencies, ...manifest.optionalDependencies })) {
        const alias = isFirstParty(dependency) && parseAliasSpecifier(dependency, specifier)
        if (alias) {
          aliases.push({ dependency, name: alias.name, version: await resolveRegistryVersion(alias.name, alias.range) })
        }
      }
    }
    for (const alias of aliases) {
      if (isOverridden(alias.dependency)) {
        preserved[`${name}>${alias.dependency}`] ??= `npm:${alias.name}@${alias.version}`
      }
      queue.push({ name: alias.name, version: alias.version })
    }
  }

  if (Object.keys(preserved).length) {
    console.log(
      `[resolution] keeping aliased first-party dependencies:\n${Object.entries(preserved).map(([key, value]) => `  ${key}: ${value}`).join('\n')}`,
    )
  }
  return preserved
}

async function mirrorOverridesToPnpmWorkspace(
  dir: string,
  overrides: Record<string, string>,
  patchedDependencies: Record<string, string>,
  removedOverrides: string[] = [],
) {
  const workspaceFile = path.join(dir, 'pnpm-workspace.yaml')
  // pnpm 12 reads `overrides` from pnpm-workspace.yaml only, and a workspace file without a
  // `packages` field installs just the root, so a repo without one can be given this file safely.
  const doc = fs.existsSync(workspaceFile)
    ? YAML.parseDocument(await fs.promises.readFile(workspaceFile, 'utf-8'))
    : new YAML.Document({})
  for (const [name, value] of Object.entries(overrides)) {
    doc.setIn(['overrides', name], value)
  }
  for (const name of removedOverrides) {
    doc.deleteIn(['overrides', name])
  }
  const existingPatches = doc.get('patchedDependencies') as YAML.YAMLMap | undefined
  if (existingPatches?.items) {
    for (const item of [...existingPatches.items]) {
      const key = String((item.key as { value?: unknown })?.value ?? item.key)
      const bareName = key.includes('@', 1) ? key.slice(0, key.lastIndexOf('@')) : key
      if (overrides[bareName] || overrides[key]) {
        doc.deleteIn(['patchedDependencies', key])
      }
    }
  }
  for (const [name, value] of Object.entries(patchedDependencies)) {
    if (!doc.hasIn(['patchedDependencies', name])) {
      doc.setIn(['patchedDependencies', name], value)
    }
  }
  const pd = doc.get('patchedDependencies') as YAML.YAMLMap | undefined
  if (pd?.items?.length === 0) {
    doc.delete('patchedDependencies')
  }
  await fs.promises.writeFile(workspaceFile, doc.toString(), 'utf-8')
}

export async function applyPackageOverrides(
  dir: string,
  pkg: any,
  overrides: Overrides = {},
  agent?: string,
  resolutionPins: Set<string> = new Set(),
  nuxtMajor?: number,
) {
  const useFileProtocol = (v: string) =>
    isLocalOverride(v) ? `file:${path.resolve(v)}` : v
  // remove boolean flags
  overrides = Object.fromEntries(
    Object.entries(overrides)
      .filter(([_key, value]) => typeof value === 'string')
      .map(([key, value]) => [key, useFileProtocol(value as string)]),
  )
  await $`git clean -fdxq` // remove current install

  agent ||= await detect({ cwd: dir, autoInstall: false })
  if (!agent) {
    throw new Error(`failed to detect packageManager in ${dir}`)
  }
  // Remove version from agent string:
  // yarn@berry => yarn
  // pnpm@6, pnpm@7 => pnpm
  const pm = agent?.split('@')[0]

  await overridePackageManagerVersion(pkg, pm)

  const versionInUse = pkg.packageManager?.startsWith(`${pm}@`)
    ? pkg.packageManager.slice(pm.length + 1)
    : await $`${pm} --version`
  // `packageManager` may carry an integrity hash (`pnpm@1.2.3+sha512...`)
  await alignNestedPackageManagerPins(dir, pm, versionInUse.trim().split('+')[0])

  if (pm === 'pnpm') {
    if (!pkg.devDependencies) {
      pkg.devDependencies = {}
    }
    // What the suite exists to exercise has to be a declared dependency for pnpm to install it. A
    // resolution pin does not: the overrides reach pnpm-workspace.yaml, which applies them to every
    // edge pnpm matches, so installing the pin as a dependency only changes the repo's own install.
    const missingDeps = Object.fromEntries(
      Object.entries(overrides).filter(
        ([name]) =>
          !resolutionPins.has(name)
          && !pkg.devDependencies[name]
          && !pkg.dependencies?.[name],
      ),
    )
    pkg.devDependencies = {
      ...pkg.devDependencies,
      ...missingDeps,
    }
    if (!pkg.pnpm) {
      pkg.pnpm = {}
    }
    if (pkg.pnpm.patchedDependencies) {
      for (const item of Object.keys(pkg.pnpm.patchedDependencies)) {
        for (const override in overrides) {
          if (item.startsWith(`${override}@`) || item === override) {
            delete pkg.pnpm.patchedDependencies[item]
          }
        }
      }
    }
    const workspaceConfig = readPnpmWorkspaceConfig(dir)
    pkg.pnpm.overrides = {
      ...pkg.resolutions,
      ...workspaceConfig.overrides,
      ...pkg.pnpm.overrides,
      ...overrides,
    }
    const strippedOverrides = stripCompetingOverrides(
      pkg.pnpm.overrides,
      overrides as Record<string, string>,
    )
    const preservedAliases = await preserveAliasedDependencies(
      dir,
      overrides as Record<string, string>,
      nuxtMajor,
    )
    Object.assign(pkg.pnpm.overrides, preservedAliases)
    const removedOverrides = strippedOverrides.filter(key => !(key in preservedAliases))
    pkg.pnpm.patchedDependencies = {
      ...workspaceConfig.patchedDependencies,
      ...pkg.pnpm.patchedDependencies,
    }
    for (const item of Object.keys(pkg.pnpm.patchedDependencies)) {
      for (const override in overrides) {
        if (item.startsWith(`${override}@`) || item === override) {
          delete pkg.pnpm.patchedDependencies[item]
        }
      }
    }
    if (pkg.resolutions) {
      pkg.resolutions = {
        ...pkg.resolutions,
        ...overrides,
      }
    }
    delete pkg.pnpm.onlyBuiltDependencies
    delete pkg.pnpm.neverBuiltDependencies
    await mirrorOverridesToPnpmWorkspace(
      dir,
      pkg.pnpm.overrides,
      pkg.pnpm.patchedDependencies,
      removedOverrides,
    )
    await relaxPnpmInstallPolicy(dir)
  }
  else if (pm === 'yarn') {
    // Yarn's `file:` protocol copies the referenced directory verbatim,
    // ignoring the package's `files` field, which can drag src/fixtures into
    // the install and break it. Pack local overrides into tarballs instead.
    const yarnOverrides: Record<string, string> = {}
    for (const [name, value] of Object.entries(overrides)) {
      yarnOverrides[name]
        = typeof value === 'string' && value.startsWith('file:')
          ? `file:${await packLocalOverride(value.slice('file:'.length))}`
          : (value as string)
    }
    pkg.resolutions = {
      ...pkg.resolutions,
      ...yarnOverrides,
    }
  }
  else if (pm === 'npm') {
    pkg.overrides = {
      ...pkg.overrides,
      ...overrides,
    }
    // npm does not allow overriding direct dependencies, force it by updating the blocks themselves
    for (const [name, version] of Object.entries(overrides)) {
      if (pkg.dependencies?.[name]) {
        pkg.dependencies[name] = version
      }
      if (pkg.devDependencies?.[name]) {
        pkg.devDependencies[name] = version
      }
    }
  }
  else {
    throw new Error(`unsupported package manager detected: ${pm}`)
  }
  const pkgFile = path.join(dir, 'package.json')
  await fs.promises.writeFile(pkgFile, JSON.stringify(pkg, null, 2), 'utf-8')

  // use of `ni` command here could cause lockfile violation errors so fall back to native commands that avoid these
  if (pm === 'pnpm') {
    await $`pnpm install --no-frozen-lockfile --strict-peer-dependencies false`
  }
  else if (pm === 'yarn') {
    await $`yarn install`
  }
  else if (pm === 'npm') {
    await $`npm install`
  }

  if (pm === 'pnpm') {
    await reportFirstPartyResolution(
      dir,
      overrides as Record<string, string>,
    ).catch((error) => {
      console.warn(`[resolution] check failed: ${error}`)
    })
  }
}

/**
 * Describe what an override is expected to resolve to in `pnpm-lock.yaml`.
 *
 * Lockfile entries record a `file:`/`https:` prefix verbatim for tarball and pkg.pr.new
 * overrides, and the aliased name for `npm:` overrides, so each override kind has a distinct
 * fingerprint. A plain version override is the ambiguous case: it looks identical to a registry
 * release, which is exactly the state we cannot otherwise detect.
 */
function describeExpectedResolution(override: string) {
  if (override.startsWith('file:')) {
    return { fingerprint: path.basename(override), ambiguous: false }
  }
  if (override.startsWith('npm:')) {
    return { fingerprint: override.slice('npm:'.length), ambiguous: false }
  }
  if (/^https?:/.test(override)) {
    return { fingerprint: override, ambiguous: false }
  }
  return { fingerprint: override, ambiguous: true }
}

function parseLockfile(source: string): Record<string, any> {
  const docs = YAML.parseAllDocuments(source)
  return Object.assign({}, ...docs.map(doc => doc.toJS() ?? {}))
}

/**
 * Report, per workspace project, whether each first-party dependency actually resolved to the
 * build under test.
 *
 * A suite can install cleanly while silently testing a published release: pnpm resolves the more
 * specific selector first, so a repo-declared `somePkg>@nuxt/kit` pin, a catalog entry or an
 * aliased dependency can outrank the override. Because `4.x` carries the same version string as
 * the latest release, that substitution is invisible in install output.
 *
 * `overrides` do not rewrite `peerDependencies`, so a second copy of a first-party package can also
 * stay in the graph through a peer edge, where no project declares it. Every resolved entry in the
 * lockfile is checked for that reason, not just the ones a project declares.
 */
async function reportFirstPartyResolution(
  dir: string,
  overrides: Record<string, string>,
) {
  const expected = Object.entries(overrides).filter(([name]) =>
    FIRST_PARTY_RE.test(name),
  )
  if (!expected.length) {
    return
  }

  const lockfile = path.join(dir, 'pnpm-lock.yaml')
  if (!fs.existsSync(lockfile)) {
    console.warn('[resolution] no pnpm-lock.yaml after install, skipping check')
    return
  }

  const lock = parseLockfile(await fs.promises.readFile(lockfile, 'utf-8'))
  const importers: Record<string, any> = lock.importers ?? {}
  const mismatches: string[] = []
  const unverifiable: string[] = []
  const aliased: string[] = []
  const reported = new Set<string>()

  for (const [importer, entry] of Object.entries(importers)) {
    const declared = {
      ...entry?.dependencies,
      ...entry?.devDependencies,
      ...entry?.optionalDependencies,
    }
    for (const [name, override] of expected) {
      const resolved = declared[name]?.version
      if (!resolved) {
        continue
      }
      const location = `${importer} > ${name}`
      // A dependency aliased to another package (`nuxt: npm:nuxt-nightly@5x`) asks for a
      // different major on purpose, so the build under test is not meant to reach it.
      const specifier = String(declared[name]?.specifier ?? '')
      if (specifier.startsWith('npm:') && !specifier.startsWith(`npm:${name}@`)) {
        aliased.push(`${location} = ${resolved} (declared ${specifier})`)
        continue
      }
      const { fingerprint, ambiguous } = describeExpectedResolution(override)
      if (ambiguous) {
        unverifiable.push(`${location} = ${resolved} (override ${override})`)
      }
      else if (!String(resolved).includes(fingerprint)) {
        reported.add(`${name}@${resolved}`)
        mismatches.push(
          `${location} = ${resolved}, expected to contain ${fingerprint}`,
        )
      }
    }
  }

  const lockEntries = Object.keys({ ...lock.packages, ...lock.snapshots })
  for (const [name, override] of expected) {
    const { fingerprint, ambiguous } = describeExpectedResolution(override)
    if (ambiguous) {
      continue
    }
    const copies = new Set(
      lockEntries
        .filter(key => key.startsWith(`${name}@`))
        .map(key => key.slice(name.length + 1).replace(/\(.*$/, ''))
        // An alias to another package (`nuxt@npm:nuxt-nightly@5x`) asks for a different package.
        .filter(resolved =>
          !resolved.startsWith('npm:') || resolved.startsWith(`npm:${name}@`),
        ),
    )
    for (const resolved of copies) {
      if (resolved.includes(fingerprint) || reported.has(`${name}@${resolved}`)) {
        continue
      }
      mismatches.push(
        `${name} = ${resolved}, expected to contain ${fingerprint} (reached without being declared)`,
      )
    }
  }

  const indent = (lines: string[]) => lines.map(line => `  ${line}`).join('\n')
  if (mismatches.length) {
    console.warn(
      `::warning::${mismatches.length} first-party dependencies did not resolve to the build under test:\n${indent(mismatches)}`,
    )
  }
  else {
    console.log('[resolution] all first-party dependencies resolved to the build under test')
  }
  if (unverifiable.length) {
    console.log(
      `[resolution] ${unverifiable.length} resolutions cannot be verified from a plain version override:\n${indent(unverifiable)}`,
    )
  }
  if (aliased.length) {
    console.log(
      `[resolution] ${aliased.length} dependencies are aliased to another package and left alone:\n${indent(aliased)}`,
    )
  }
}

/**
 * Pack a local package directory into a tarball (honouring its `files` field)
 * and return the tarball path. `--ignore-scripts` skips lifecycle scripts
 * since the package is already built.
 */
async function packLocalOverride(packageDir: string): Promise<string> {
  const destDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'nuxt-ecosystem-ci-pack-'),
  )
  const { stdout } = await execaCommand(
    `npm pack --json --ignore-scripts --pack-destination ${destDir}`,
    { cwd: packageDir, env },
  )
  const filename = JSON.parse(stdout)[0].filename
  return path.join(destDir, filename)
}

/**
 * Build companion repos from source via `builds/*.ts` definitions and return
 * `file:`-style overrides for their published packages.
 *
 * A build definition runs when its optional `enabled(options)` export returns
 * true (e.g. a `--nitro-ref` was given) and the suite either depends on one of
 * its packages or explicitly opts in with `overrides: { '<pkg>': true }`.
 */
async function buildOverrides(
  pkg: any,
  options: RunOptions,
  repoOverrides: Overrides,
) {
  const { root } = options
  const buildsPath = path.join(root, 'builds')
  const buildFiles: string[] = fs
    .readdirSync(buildsPath)
    .filter((f: string) => !f.startsWith('_') && f.endsWith('.ts'))
    .map(f => path.join(buildsPath, f))
  const buildDefinitions: {
    packages: { [key: string]: string }
    build: (options: RunOptions) => Promise<{ dir: string }>
    enabled?: (options: RunOptions) => boolean
  }[] = await Promise.all(buildFiles.map(f => import(pathToFileURL(f).href)))
  const deps = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
    ...Object.keys(pkg.peerDependencies ?? {}),
  ])

  const needsOverride = (p: string) =>
    repoOverrides[p] === true || (deps.has(p) && repoOverrides[p] == null)
  // a build explicitly enabled via its ref option injects its packages
  // unconditionally (pnpm overrides apply to transitive deps too), unless the
  // suite opts out with `overrides: { '<pkg>': false }`
  const buildsToRun = buildDefinitions
    .map(buildDef => ({
      ...buildDef,
      force: buildDef.enabled?.(options) === true,
    }))
    .filter(
      ({ packages, enabled, force }) =>
        (enabled?.(options) ?? true)
        && (force || Object.keys(packages).some(needsOverride)),
    )
  const overrides: Overrides = {}
  for (const buildDef of buildsToRun) {
    const { dir } = await buildDef.build({
      root: options.root,
      workspace: options.workspace,
      nuxtPath: options.nuxtPath,
      nuxtMajor: options.nuxtMajor,
      skipGit: options.skipGit,
      release: options.release,
      verify: options.verify,
      nitroRef: options.nitroRef,
      h3Ref: options.h3Ref,
      // do not pass along scripts
    })
    for (const [name, packageDir] of Object.entries(buildDef.packages)) {
      if (
        buildDef.force
          ? repoOverrides[name] !== false
          : needsOverride(name)
      ) {
        overrides[name] = `${dir}/${packageDir}`
      }
    }
  }
  return overrides
}

export function dirnameFrom(url: string) {
  return path.dirname(fileURLToPath(url))
}

/**
 * Pack local Nuxt packages with `pnpm pack` so their `publishConfig` (dist
 * entrypoints) and `files` field are applied exactly as at publish time.
 *
 * @param nuxtRoot absolute path to the nuxt monorepo checkout
 * @param packages map of package name to its dir relative to `nuxtRoot`
 * @returns map of package name to the absolute path of its `.tgz` tarball
 */
async function packNuxtPackages(
  nuxtRoot: string,
  packages: Record<string, string>,
): Promise<Record<string, string>> {
  const destination = path.join(nuxtRoot, '.ecosystem-ci-pack')
  await fs.promises.rm(destination, { recursive: true, force: true })
  await fs.promises.mkdir(destination, { recursive: true })

  const previousCwd = cwd
  const tarballs: Record<string, string> = {}
  try {
    for (const [name, relativeDir] of Object.entries(packages)) {
      const packageDir = path.join(nuxtRoot, relativeDir)
      if (!fs.existsSync(packageDir)) {
        continue
      }
      cd(packageDir)
      const stdout = await $`pnpm pack --pack-destination ${destination}`
      const printed = stdout
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .at(-1)
      if (!printed) {
        throw new Error(`pnpm pack produced no tarball for ${name}`)
      }
      tarballs[name] = path.isAbsolute(printed)
        ? printed
        : path.join(destination, path.basename(printed))
    }
  }
  finally {
    cwd = previousCwd
  }
  return tarballs
}

export function parseNuxtMajor(nuxtPath: string): number {
  const content = fs.readFileSync(
    path.join(nuxtPath, 'packages', 'nuxt', 'package.json'),
    'utf-8',
  )
  const pkg = JSON.parse(content)
  return parseMajorVersion(pkg.version)
}

export function parseMajorVersion(version: string) {
  return Number.parseInt(version.split('.', 1)[0], 10)
}
