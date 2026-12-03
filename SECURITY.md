# Security

## Report a vulnerability

Report a vulnerability privately at
<https://github.com/nascosto/demo-maker/security/advisories/new> (the
**Security** tab, then **Report a vulnerability**). Do not open a public issue
for it.

Include the version, the steps that show the problem, and what an attacker can
do with it.

## What happens next

- You get an answer within 7 days.
- When the report is confirmed, the fix is made in a private advisory, and you
  can follow and comment on it there.
- The fix is released in a new version. Then the advisory is published, with
  credit to you if you want it. Coordinated disclosure comes after the fix,
  or after 90 days, whichever is first.

## What to expect

demo-maker runs on your machine, as you, with what you give it. In short:

- **Your demo script is code.** `record`, `try` and `shot` run it with the full
  power of Node and Playwright. Run only scripts you trust.
- **The app under recording is not trusted.** Its text, titles and ARIA
  snapshots reach the pages only as escaped text. A page in the app cannot run
  script in a review, gallery or share page. Chromium records without its
  sandbox (Playwright's default), so record apps you trust.
- **Run folders are not trusted.** A run, a demo, a share folder or the store
  can come from someone else. Each command checks the names and paths it reads
  from them, and reads, writes and deletes only inside them. A review page
  also loads the `status.js` beside its run, so open the review pages of runs
  you trust.
- **The pages differ in who may see them.** `review` and `gallery` show
  everything in the runs: stills, diffs, commits and branch names. Keep them
  in the team. `share` writes only the clips, captions and step numbers of good
  runs, and its page runs only its own script (a Content Security Policy with
  the script's hash).
- **A storage state is a sign-in.** `--storage-state` gives Chromium the
  cookies in the file. demo-maker reads the file and does not copy it into a
  run or a page. The stills and clips show what the signed-in app shows, so
  record with test accounts and test data.
- **External programs:** `ffmpeg` and `ffprobe` come from your `PATH`, and run
  with argument lists, never through a shell.
- **Releases** have signed provenance and reproduce bit for bit (see "Verify a
  release" in the README and "Reproduce a release" in CONTRIBUTING.md).

The design and the threats it meets are in
[docs/assurance-case.md](docs/assurance-case.md).

## Supported versions

Fixes go to the newest version only.
