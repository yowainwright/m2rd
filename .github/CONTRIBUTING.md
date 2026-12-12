# Contributing to m2rd

## Setup

Use Node 26 and the pnpm version in [package.json](../package.json).

```sh
pnpm install --frozen-lockfile
pnpm run lint/setup
pnpm run dev
```

Pre-commit runs Pastoralist (`deps:security`). Pre-push runs `deps:audit`. Both need network access.

## Checks

Before opening a PR, run:

```sh
pnpm run validate
```

This runs lint, type checks, builds, unit tests, and integration tests. Run `pnpm run test:e2e` separately for browser tests.

Mirror source paths under `tests/unit/`, dropping the `app/` prefix but keeping `scripts/`. Use `tests/integration/` for workflows and `tests/e2e/*.spec.ts` for browser tests.

## Changes and issues

Follow the existing code and [project rules](../AGENTS.md). Keep changes focused and update docs when needed. In your PR, explain what changed and how you tested it.

For bugs, include your m2rd version, browser if relevant, steps to reproduce, and error output.

## Releases

Pushes to `main` run the existing checks and deploy the website through the **Release m2rd** workflow, including `/m2rd/cli.json`. Package publishing and version bumps require a manual release. Website deployment waits for successful checks and any release commit, independently of npm and Homebrew publishing.

To publish only the CLI using your npm login:

```sh
pnpm run cli:publish:dry
pnpm run cli:publish
```

Both commands build a standalone package in `packages/cli/dist`. Release-it publishes the current root package version, with an interactive confirmation and npm authentication. This does not bump versions, create Git commits or tags, update Homebrew, or deploy the website. Choose a new root version before publishing changes to an already published version. The dry run previews npm publication without uploading.

Use a clean `main` checkout. Preview with `pnpm run release:dry`, then choose:

- `pnpm run release:patch` for a bug fix
- `pnpm run release:minor` for a backward-compatible feature
- `pnpm run release:major` for a breaking change

The [release workflow](workflows/release.yml) tests and publishes to GitHub Releases and npm, opens a Homebrew formula PR, and deploys the website. Merge the tap PR to update Homebrew.

Publishing needs ownership of `@yowainwright/m2rd`, a GitHub environment named `npm` restricted to `main`, and [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/). Require two-factor authentication and disallow tokens. `HOMEBREW_TAP_TOKEN` needs contents and pull-request write access to the tap.

```sh
npm trust github @yowainwright/m2rd --repo yowainwright/m2rd --file release.yml --env npm --allow-publish
npm trust list @yowainwright/m2rd
```

## Run the API

Configure a GitHub OAuth app with callback `https://m2rd-api.jeffry.in/api/auth/callback/github`. Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `BETTER_AUTH_SECRET` in the service manager.

Using the server-only Better Auth API, create a confidential OAuth client with `client_secret_post` and link it to the registered MCP resource. Set `MCP_VERIFIER_CLIENT_ID` and `MCP_VERIFIER_CLIENT_SECRET`. See [resource verification](https://better-auth.com/docs/plugins/oauth-provider/resource-server).

Prepare the database directory and file permissions, then run:

```sh
sqlite3 /var/lib/m2rd/auth.sqlite < packages/server/schema.sql
sqlite3 /var/lib/m2rd/auth.sqlite < packages/server/usage.sql
pnpm run server:build
pnpm run server:start
```

The API defaults to loopback port 3000. See [server configuration](../packages/server/src/index.ts) for URL, database, and proxy settings. Set `NEXT_PUBLIC_M2RD_API_ORIGIN` when building the frontend for a different API.

Keep authorization and callback URLs reachable through the [exe.dev proxy](https://exe.dev/docs/proxy). Use SQLite's [backup API](https://www.sqlite.org/backup.html) and verify restore before deployment.

For `jeffry.in`, [rewrite](https://developers.cloudflare.com/rules/transform/url-rewrite/) paths matching `^/m2rd/[0-9a-fA-F]+-[0-9a-fA-F]{40}$` to `/m2rd/`, preserving query strings.

For local browser tests, build with `NEXT_PUBLIC_M2RD_API_ORIGIN=http://127.0.0.1:54785`, then run `pnpm run test:e2e`.
