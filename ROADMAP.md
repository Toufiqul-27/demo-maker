# Roadmap

What the project intends to do, and not do, in the next year. The maintainer
updates it when a plan changes.

## Will do

- **A stable API, then 1.0.0.** The commands (`record`, `try`, `shot`,
  `review`, `gallery`, `share`) and the script API keep their shape; 1.0.0
  comes when they have not changed for several releases. After 1.0.0, a
  change that breaks a script needs a major version.
- **Clips that more browsers play.** AV1 stays the default; H.264 stays the
  option for a wide audience.
- **Comparisons that explain more.** Pixel and ARIA diffs for each stop, with
  less noise from content that changes on its own.
- **Supply chain and security.** Signed provenance on each release, a
  reproducible tarball, pinned actions, and the OpenSSF Best Practices
  criteria.

## Will not do

- A test runner or assertions about the app: use Playwright Test for that.
- A hosted service or an upload: `share` writes a folder that you host.
- A video editor: a clip is the walk that the script records.
- Browsers other than Chromium for recording.
