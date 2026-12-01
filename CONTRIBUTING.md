# Contributing

## Set up

You need Node 26 or later, pnpm (Corepack gives the version that
`package.json` names), and `ffmpeg` with `libsvtav1` and `libwebp`.

```bash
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

The source runs directly with Node's type stripping, so it keeps to erasable
TypeScript, and a relative import names its `.ts` extension. `pnpm build`
writes JavaScript and declarations to `dist/`, because Node does not strip
types from a file under `node_modules`.

The skills in `skills/` ship with the package. Keep them about this library
only: a project's own commands, data and traps belong in that project's skill
(see `skills/demo-setup`).

## Releasing

A GitHub release stages the version on npm through
`.github/workflows/release.yml`, with npm trusted publishing (no token) and
provenance. A staged version is not public until a maintainer approves it with
2FA.

1. Set `version` in `package.json`, and merge that to `main`.
2. Create a GitHub release on `main` with the tag `v<version>`, for example
   `v0.2.0`. The workflow fails when the tag and the version differ.
3. Approve the staged version: on npmjs.com, or with
   `npm stage list @slickrock/demo-maker` and `npm stage approve <stage id>`.
   `npm stage download <stage id>` gets the tarball to check first.

### One-time setup

- On npmjs.com, in the settings of `@slickrock/demo-maker`, the trusted
  publisher is GitHub Actions, repository `nascosto/demo-maker`, workflow
  `release.yml`, environment `npm`, with only "stage publish" allowed. npm adds
  a trusted publisher only to a package that exists, so 0.1.0 was published by
  hand.
- Publishing access: "Require two-factor authentication and disallow tokens".
- In the GitHub repository settings, the environment `npm` accepts only tags
  that match `v*`.
