# Governance

## Roles

- **Maintainer:** [@nascosto](https://github.com/nascosto). The maintainer
  reviews and merges pull requests, approves each release in the `npm`
  environment, answers security reports (see [SECURITY.md](SECURITY.md)),
  and enforces the [code of conduct](CODE_OF_CONDUCT.md).
- **Contributor:** anyone who opens an issue or a pull request. A contributor
  follows [CONTRIBUTING.md](CONTRIBUTING.md).

## Decisions

The maintainer decides, in the open: in an issue or a pull request, with the
reasons written there. A change to the public API or the commands waits for
comments in its pull request before it merges. The [roadmap](ROADMAP.md) says
what the project intends to do and not do.

## New maintainers

A contributor who has made several accepted changes and has reviewed pull
requests can ask to become a maintainer. The maintainers decide in an issue.
A new maintainer gets write access to the repository, a seat as a reviewer of
the `npm` environment, and owner rights on the npm package.

## Continuity

Each permission is in an account, not on a machine: the repository on GitHub,
the package on npm, and the release through npm trusted publishing with no
stored token. The release process is in the repository
(`.github/workflows/release.yml`, and "Releasing" in CONTRIBUTING.md). Until
there is a second maintainer, the project has one person with these rights.
