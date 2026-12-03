# Assurance case

Why we think demo-maker meets its security requirements. It names the
requirements, the trust boundary, the threats, and the design and code that
counter each one. [architecture.md](architecture.md) describes the parts.

## Security requirements

- **R1. The user's machine.** A command writes and deletes only inside the
  folders that the user names, and runs no program that the user did not
  choose.
- **R2. Internal data stays internal.** Stills, ARIA text, diffs, commits,
  branch names, base URLs, failure logs and sign-ins never reach the share
  page.
- **R3. The pages run only their own code.** No text from an app or a run
  folder runs as script in a review, gallery, store index or share page.
- **R4. Releases are what this repository built.** A user can check that a
  tarball came from this repository's release workflow.

## Trust boundary

**Trusted:** the demo script (it is code, and runs as the user), the command
flags, the `--storage-state` file, the environment, and the programs on the
`PATH` (`ffmpeg`, `ffprobe`, `git`, Chromium).

**Not trusted:**

- what the web app under recording shows: text, titles, ARIA, navigation;
- every file that a command reads back from a run folder, a demo folder, a
  share folder or the store (`run.json`, `timeline.json`, `stops.json`,
  `meta.json`, `.demo-share`, stills, clips, symlinks), because such a folder
  can come from another branch, another person or a CI artifact;
- the screenshots given to `gallery`.

**Who sees each output:** the review page, the gallery and the store index are
for the team. The share folder is for the public.

## Threats and countermeasures

| Threat (CWE)                                    | Countermeasure                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Script injection into a page (CWE-79)           | Every text goes into a page through `escapeHtml` (`report.ts`), which escapes `& < > " '`. Page data is JSON in a `type="application/json"` element, with `<` escaped. The player builds the page with `textContent` and `setAttribute`, never `innerHTML`. The share page has a Content Security Policy that lets only the player's script run, by its hash.                                               |
| Paths out of a folder (CWE-22, CWE-73)          | Names that make a folder or a file are checked where they are read, not only where they are written: part and size (`checkRunInfo`, `run.ts`), stop names and the clip, still and ARIA names (`checkTimeline`, `timeline.ts`), store run keys (`store.ts`), and each name in a share mark (`review.ts`). Command flags are checked the same way (`cli.ts`).                                                 |
| Symlinks out of a run (CWE-59)                  | The stills, snapshots and clips that a command reads or copies go through `fileIn` (`run.ts`), which refuses a path whose real location is outside the run and returns that real path. A symlinked timeline, side folder or report folder is refused. Pages, marks and `run.json` are written by a rename over the file (`writeReplacing`), so a symlink in their place is replaced, never written through. |
| Deleting what the tool did not make (CWE-73)    | A run folder must hold only what a run makes (`checkOut`). A share or gallery folder must be empty or hold the tool's mark. A stage, `.old` or `.failed` folder beside a run or a share is deleted only when it holds the tool's mark or nothing (`removeOwn`).                                                                                                                                             |
| Races between check and use (CWE-367)           | A share mark is read once, with no check before it. Runs are built in a stage and renamed into place. The store writes files atomically, and its lock holds a token that each writer checks.                                                                                                                                                                                                                |
| Command and argument injection (CWE-78, CWE-88) | Programs run with argument lists, never a shell. Names in the ffmpeg concat list are quoted, and a line break is refused. An image is read with the image demuxer only, file protocol only, no sequence pattern, and an absolute path. git gets `--end-of-options` before a ref.                                                                                                                            |
| Internal data in the share page (CWE-200)       | `writeShare` takes only the timeline fields that the player needs, drops failure events, reasons, stills, ARIA and the base URL, and names stops by number. A failed run and a try are left out. The storage state goes only to Chromium.                                                                                                                                                                   |
| Supply chain (CWE-1104, CWE-494)                | One runtime dependency (Playwright). Dependencies wait 7 days after release. Actions are pinned to commits. Each workflow job has least permissions. The release builds with no publish rights, and publishes through npm trusted publishing with provenance, after a person approves. Releases reproduce bit for bit.                                                                                      |

## Design principles

- **Least privilege:** each workflow job asks only for the permissions it
  needs; the build job cannot publish; npm needs no stored token.
- **Fail-safe defaults:** a value read from disk that is not what the tool
  writes stops the command, with the file named. A failed run never replaces
  a good one.
- **Complete mediation:** the run data that names files, or that reaches a
  page, is read through one checker for each kind (`readRunInfo`,
  `readTimelineFile`, `fileIn`, the store's `checkRun`).
- **Economy of mechanism:** one escape function, one checker for each file
  kind, no shell, one runtime dependency.
- **Separation of outputs:** the internal pages and the public share page are
  built by different code, and the public one names each field it takes.

## Known limits

- **The demo script and the app's pages are not sandboxed from the user.**
  Playwright starts Chromium without its sandbox by default, as many CI
  machines cannot run it. Record only apps and scripts you trust.
- **A review page loads `status.js` from beside its run**, for the store's
  status banner, and has no Content Security Policy, because a `file://` page
  has no origin for a policy to name. Open the review pages of runs you trust.
- **The `stops.json` of a run** is read from beside the script that
  `source.json` names, as a person edits it there. Only its waits, pauses,
  captions and reasons are used.
- **The share page's policy names only scripts.** Clips and styles load from
  its own folder, and on `file://` a wider policy would block them.

## Security review

**2026-12-02.** A review of the source, the workflows and the docs against
the requirements and the trust boundary above, done with an AI agent (Claude)
and checked by the maintainer. Each finding was reproduced before it was
fixed, and has a test that fails without the fix
(`src/__tests__/untrusted.test.ts`):

1. `share` could delete and write outside `--out` through a part or size in a
   tampered `run.json`. Fixed by `checkRunInfo`.
2. `share` could publish any readable file through the clip name in a
   timeline, or a symlinked clip. Fixed by `checkTimeline` and `fileIn`.
3. A planted `.demo-share` could make `share` delete any path. Fixed: only the
   names that share writes are accepted.
4. `review` could read files outside the run through stop names, still and
   ARIA names or symlinks, and write through a symlinked report folder. Fixed
   by `checkTimeline`, `fileIn` and the symlink check.
5. The store index put a merged pull request number and a run time into the
   page without escaping, and took run keys as paths. Fixed: escaped, and
   checked on read.
6. Stage, `.old` and `.failed` folders beside a run or a share were deleted
   whatever they held. Fixed by `removeOwn`.
7. A second pass found that `review` could still write through a symlinked
   page, review page or `run.json`, and read a symlinked timeline; that event
   fields reached the share page; and that a run with no title made its
   store unreadable. Fixed by `writeReplacing`, the timeline symlink check, a
   field list for each event, and `checkRun`.
8. Hardening: the image reader, git refs and single quotes, as in the table
   above.

The limits above are accepted, and documented for users in
[SECURITY.md](../SECURITY.md).
