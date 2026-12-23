# nuxt-ecosystem-ci

This repository is used to run integration tests for Nuxt ecosystem projects

## via github workflow

### scheduled

Workflows are scheduled to run automatically every Monday, Wednesday and Friday, against `4.x` and `main`

### manually

- open [workflow](../../actions/workflows/ecosystem-ci-selected.yml)
- click 'Run workflow' button on top right of the list
- select suite to run in dropdown
- start workflow

## via shell script

- clone this repo
- run `pnpm i`
- run `pnpm test` to run all suites
- or `pnpm test <suitename>` to select a suite

You can pass `--tag v3.4.0-beta.1`, `--branch somebranch` or `--commit abcd1234` option to select a specific nuxt version to build.
If you pass `--release 3.4.1`, Nuxt build will be skipped and Nuxt is fetched from the registry instead

You can also test against a specific nitro or h3 ref with `--nitro-ref <ref>` / `--h3-ref <ref>`, e.g. `pnpm test --nitro-ref main <suitename>`. This builds the companion repo from that branch/commit and injects its packages across the dependency tree. It differs from the `nitro` workflow input (or the `NITRO_VERSION` env var), which selects a published nightly; if both are set, the ref wins.

The repositories are checked out into `workspace` subdirectory as shallow clones

## via comment on PR

- comment `/ecosystem-ci run` on a PR
- or `/ecosystem-ci run <suitename>` to select a suite

Users with triage permission to nuxt/nuxt repository can only use this.

See [docs/pr-comment-setup.md](./docs/pr-comment-setup.md) for how to setup this feature.

# how to add a new integration test

- check out the existing [tests](./tests) and add one yourself. Thanks to some utilities it is really easy
- once you are confident the suite works, add it to the `suite` input of the [workflows](../../actions/) that run a single suite

## Nuxt majors

A suite runs against every Nuxt major unless it exports a reason to skip one. `pnpm test plan --branch main` lists what runs and what is skipped.

```ts
export const skip = {
  4: 'npmx.dev only runs on Nuxt 5',
}
```

Use `options.nuxtMajor` to test a different branch, playground or command on one major:

```ts
await runInRepo({
  ...options,
  repo: 'nuxt/icon',
  build: ['dev:prepare', 'build'],
  test: ['typecheck', 'test'],
  ...options.nuxtMajor >= 5 && {
    test: ['pnpm vitest run nuxt5'],
  },
})
```

- `installDirs` lists directories with their own lockfile, such as a Nuxt 5 fixture outside the workspace, so that the overrides reach them too.
- `overrides: { nitro: true }` installs `nitro` in a repository that does not declare it, which Nuxt 5 needs to build.

# reporting results

## Discord

Results are posted automatically to `#ecosystem-ci` on [Nuxt discord](https://discord.nuxtjs.org/)

### on your own server

- Go to `Server settings > Integrations > Webhooks` and click `New Webhook`
- Give it a name, icon and a channel to post to
- copy the webhook url
- get in touch with admins of this repo so they can add the webhook

#### how to add a discord webhook here

- Go to `<github repo>/settings/secrets/actions` and click on `New repository secret`
- set `Name` as `DISCORD_WEBHOOK_URL`
- paste the discord webhook url you copied from above into `Value`
- Click `Add secret`
