# Contributing

## Report a bug

Open an issue at <https://github.com/nascosto/demo-maker/issues>. Give the
version, the steps that show the problem, what you expected and what you got.
A security problem goes to [SECURITY.md](SECURITY.md) instead.

## Set up

You need Node 26 or later, pnpm (Corepack gives the version that
`package.json` names), and `ffmpeg` with `libsvtav1`, `libwebp` and `libx264`,
with `ffprobe`. Node 26 no longer bundles Corepack, so install it once.

```bash
npm install --global corepack
corepack enable
pnpm install
pnpm exec playwright install chromium
```

## Check a change

```bash
pnpm check   # format, lint, types, skills, tests and the package that npm gets
```

Each step also runs alone: `pnpm fmt`, `pnpm lint`, `pnpm typecheck`,
`pnpm skills:check`, `pnpm test`, `pnpm pack:check`. The tests record real
clips with Chromium and ffmpeg, so they take about a minute.

Send a change as a pull request to `main`. A change that adds a behavior adds
a test that shows it. A fix adds a test that fails without the fix. CI runs the
checks, the tests, CodeQL and the dependency review on each pull request, and a
pull request merges only when they pass. The maintainer reviews each pull
request from another person before it merges.

`pnpm smoke` installs the packed tarball with npm in a temporary folder,
records a clip with the `demo-maker` command, and plays the share page to the
end. CI runs it too. `--keep` keeps the folder.

`pnpm coverage` runs the tests with coverage, the player in the pages
included, and fails below 90% of the statements or 80% of the branches. CI
runs it.

## Coding standards

- The format and the lint rules are in `vite.config.ts`, and `pnpm fmt` and
  `pnpm lint` apply them. A lint warning is an error.
- TypeScript is strict. The source keeps to erasable TypeScript (Node strips
  the types), and a relative import names its `.ts` extension.
- Run a program with an argument list (`execFile`, `spawn`), never through a
  shell. Escape every text that goes into a page with `escapeHtml`.
- A run folder, a share folder or the store can come from someone else. Read
  them through `readRunInfo`, `readTimelineFile` and `fileIn`, and delete a
  folder beside them only through `removeOwn` (see
  [docs/assurance-case.md](docs/assurance-case.md)).
- Each source file starts with its license and copyright lines:
  `// SPDX-License-Identifier: MIT` and
  `// Copyright (c) 2026 nascosto and the demo-maker contributors`. A test
  checks this.
- Comments say why, not what. Docs and messages use short sentences.

## Code review

Each pull request is reviewed before it merges. The reviewer checks:

- **Purpose:** the change does what its description says, and it belongs in
  the library (see [ROADMAP.md](ROADMAP.md)).
- **Tests:** a new behavior has a test, and a fix has a test that fails
  without it. CI passes, coverage included.
- **Security:** input from a page, a file or a flag is checked or escaped; no
  shell; nothing internal reaches the share page; workflows keep the least
  permissions and pinned actions.
- **API:** a change to a command, a flag or the script API is in the README,
  and a breaking change is called out for the release notes.
- **Docs:** the README, the skills and this file still say what the code does.

A change is accepted when the reviewer approves it and every required check
passes. The reviewer asks for changes in the pull request, with the reasons.

## Small tasks for new contributors

Issues labeled
[`good first issue`](https://github.com/nascosto/demo-maker/labels/good%20first%20issue)
are small and self-contained. Ask in the issue if something is not clear.

## Update dependencies

`pnpm deps:newest` shows, for each dependency, pnpm and each pinned action,
the newest stable version that is at least 7 days old. `pnpm-workspace.yaml`
refuses a younger npm version. Pin an action to the commit that the list
shows, with its version in a comment. The actions need the GitHub CLI, signed
in.

The source runs directly with Node's type stripping, so it keeps to erasable
TypeScript, and a relative import names its `.ts` extension. `pnpm build`
writes JavaScript and declarations to `dist/`, because Node does not strip
types from a file under `node_modules`.

The skills in `skills/` ship with the package. Keep them about this library
only: a project's own commands, data and traps belong in that project's skill
(see `skills/demo-setup`).

## Releasing

Versions follow [Semantic Versioning](https://semver.org). Before 1.0.0, a
minor version can change the API. Each release has notes, made from its
merged pull requests; a release that fixes a vulnerability names it there.

`.github/workflows/release.yml` publishes to npm with npm trusted publishing
(no token) and provenance.

1. Set `version` in `package.json`, and merge that to `main`.
2. Approve the run in the `npm` environment. When npm does not have the
   version yet, the workflow publishes it, and then makes the GitHub release
   `v<version>` with notes from the merged pull requests. The release is a
   draft until `release-assets.yml` attaches the tarball and its signed
   provenance, because a published release is immutable. A push that does not
   change the version publishes nothing.
3. If the run fails after the npm publish, run the workflow again (any re-run,
   or a later push): it finds the release pending and finishes it. A
   prerelease version (`1.0.0-rc.1`) goes to npm under the tag `next`.

### Reproduce a release

`scripts/reproduce.sh <version>` builds the tag `v<version>` again in a
temporary worktree and checks that the tarball is the same, bit for bit, as
the one npm serves.

### One-time setup

- On npmjs.com, in the settings of `@slickrock/demo-maker`, add a trusted
  publisher: GitHub Actions, repository `nascosto/demo-maker`, workflow
  `release.yml`, environment `npm`. If npm does not let you add one before the
  package exists, publish the first version by hand (`pnpm build`, then
  `npm publish --access public`), add the trusted publisher, and then turn on
  "Require two-factor authentication and disallow tokens".
- In the GitHub repository settings, create the environment `npm`. Limit its
  deployment to the branch `main`, and add yourself as a required reviewer.
