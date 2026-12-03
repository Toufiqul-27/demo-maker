# @slickrock/demo-maker

[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/nascosto/demo-maker/badge)](https://scorecard.dev/viewer/?uri=github.com/nascosto/demo-maker)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/17415/badge)](https://www.bestpractices.dev/projects/17415)

Records a scripted walk through a web app as a clip that a person can follow.
A new feature gets one clip. A change gets a before run and an after run of the
same script, compared in one report.

- A visible cursor moves on an eased path, dwells, and shows a ripple at each
  click. An action can carry a caption: playback shows it, outlines the target
  and holds before the action, so the text comes before what it describes. Typing, keys, scrolls and drags run at a pace a person can follow.
- A stop marks a named point. Playback holds it for a wait, or until the
  viewer continues. Each stop keeps a still, an ARIA snapshot and the boxes of
  its highlighted elements.
- The player draws the cursor, highlights, captions and key badges from the
  timeline. They are never in the page, so the stills stay clean.
- Playback skips time when the page only loads, and says how much it skipped.
- A comparison plays before and after side by side, in step at each stop. Each
  stop has a pixel diff, with noise from a second before run masked, and an
  ARIA snapshot diff. A verdict counts unchanged, explained and unexplained
  stops.

Recording and the pages are separate steps. `record` keeps the clips, stills
and timelines. `review` makes the page for the team: every part and size of a
feature on one page, with the diffs. `share` makes the page for the public:
the clips, their captions and nothing internal.

## Install

```bash
npm install --save-dev @slickrock/demo-maker
npx playwright install chromium
```

It needs Node 26 or later, and `ffmpeg` and `ffprobe` on the `PATH`. `ffmpeg`
needs `libsvtav1` (the clips are AV1) and `libwebp` (the stills are WebP). Most
Linux distributions and Homebrew build `ffmpeg` with both, and bring `ffprobe`
with it.

### Verify a release

`npm audit signatures`, run in a project that installed the package, checks
its signature and its provenance. Each GitHub release from v0.4.2 on also
carries the tarball that npm serves and its signed SLSA provenance, so the file
can be checked without npm:

```bash
gh attestation verify demo-maker-1.2.3.tgz \
  --bundle demo-maker-1.2.3.tgz.sigstore.json --digest-alg sha512 \
  --repo nascosto/demo-maker \
  --signer-workflow nascosto/demo-maker/.github/workflows/release.yml
```

### AV1 or H.264

The clips are AV1 by default: the smallest files, about 0.5 MB for a 20 s
clip. Safari plays AV1 only on Apple devices with AV1 hardware (iPhone 15 Pro,
M3 Macs and later). `--codec h264` makes H.264 clips: larger files that every
browser plays. Use it for clips that go to a wide audience. It needs `ffmpeg`
with `libx264`.

## A script

```ts
import type { DemoScript } from '@slickrock/demo-maker/script';

export default {
	title: 'Task priority',
	sizes: ['laptop', 'phone'], // the default when the command names none

	pace: 'normal', // or 'calm', 'brisk'
	wait: 2000, // the default hold of a stop
	async run(demo) {
		await demo.goto('/tasks');
		await demo.stop('list', {
			caption: 'Each task has a priority',
			highlight: demo.page.getByRole('table'),
		});
		await demo.click(demo.page.getByRole('button', { name: 'Edit priority' }));
		await demo.type(demo.page.getByLabel('Priority'), 'High', { clear: true });
		await demo.press('Control+Enter');
		await demo.stop('saved', { reason: 'New column' });
	},
} satisfies DemoScript;
```

A script sets `kind: 'feature'` for something new: it records one clip. The
default, `kind: 'change'`, records before and after. Paths resolve against the
base URL as a link does: `/tasks` goes from the host root, `tasks` from the
base URL's folder. The first `demo.goto` opens the clip, so a caption on it
does not show. `demo.page` is the Playwright page, for
steps the API does not cover. `demo.size` is the size of the run
(`demo.size.touch`, `demo.size.name`), for a step that a touch screen does
another way. `demo.side` names the side that runs, for a
script that must differ between before and after (the noise run is `before`). Stop names are kebab-case
and unique. The script runs as TypeScript with Node's type stripping, so it
keeps to erasable syntax: `import type` and type annotations, no `enum`.

A `stops.json` next to the script changes a stop after a run, with no new
recording:

```json
{ "saved": { "wait": 3000, "caption": "Saved", "reason": "New column" } }
```

## Commands

```bash
# Record: data only, no pages.
npx demo-maker record demo.ts --after http://localhost:3001 --out demos/tasks
npx demo-maker record demo.ts --before http://localhost:3000 --after http://localhost:3001 \
  --out demos/tasks --sizes laptop,phone
npx demo-maker record edit.ts --before … --after … --out demos/tasks --part edit
npx demo-maker try demo.ts --base http://localhost:3001 --out tries/one --size phone
npx demo-maker shot http://localhost:3001/tasks --out tasks.png --size tablet

# Pages.
npx demo-maker review demos/tasks --gallery shots/before:shots/after
npx demo-maker gallery shots/before shots/after --out shots/gallery
npx demo-maker share demos/tasks --out public/tasks --sizes laptop
```

| Command   | What it makes                                                                                                                                                                                                                                                                     |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `record`  | A change: before, `before2` (the noise run; `--no-noise-run` skips it) and after. A feature: one clip of `--after`. One run for each size, in `<out>/<part or main>/<size>/`. No page.                                                                                            |
| `try`     | One side against a running app, a quick check of a script; `--side` sets what the script sees as `demo.side` (default `demo`).                                                                                                                                                    |
| `shot`    | A screenshot and the ARIA snapshot of one page, for writing a script.                                                                                                                                                                                                             |
| `review`  | **For the team.** `<demo>/review.html`: a tab for each part and size, each the full report of its newest run (clips in step, stills, pixel and ARIA diffs, verdict), and a tab for each `--gallery`. It builds the reports again, so an edited `stops.json` shows.                |
| `gallery` | **For the team.** Screenshots of two folders paired by file name: before, after and the comparison, the changed pixels in red, changes first.                                                                                                                                     |
| `share`   | **For the public.** A folder to host: the clips, captions and step numbers of the newest good run of each chosen part (`--parts`, `main` for the main script) and size (`--sizes`). No stills, diffs, verdict, reasons, commits or internal names; a run that failed is left out. |

| Option                        | What it does                                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--sizes <s,s>`, `--size <s>` | `phone`, `tablet`, `laptop`, `desktop`, or `WIDTHxHEIGHT` (`1080x480:touch` for a touch screen). With none, the script's `sizes`, else a laptop. |
| `--part <name>`               | One part of a feature shown in several parts. Each part's runs sit beside the others', and one review shows them all.                            |
| `--storage-state <file>`      | Signs the browser in with a Playwright storage state                                                                                             |
| `--codec av1\|h264`           | The clip codec (default `av1`)                                                                                                                   |
| `--title <title>`             | The page title of `review`, `gallery` and `share`                                                                                                |
| `--headed`                    | Shows the browser                                                                                                                                |

| Size      | Screen                                                                   |
| --------- | ------------------------------------------------------------------------ |
| `phone`   | 390 × 844, touch: the app's phone layout, and a finger dot in the player |
| `tablet`  | 820 × 1180, touch                                                        |
| `laptop`  | 1280 × 800                                                               |
| `desktop` | 1920 × 1080                                                              |

A run records into `<run>.new` and takes the place of `<run>` when it is
done. A run folder must be empty, new, or an earlier run. When a side fails,
the command prints the error in full, with the locator it waited for, and
exits with 1. A failed run does not replace a good one: it goes to
`<run>.failed`, and `<run>` keeps the last good run.

Space plays, pauses and continues; the arrow keys step through the stops; `<`
and `>` change the speed (0.5× to 2×); `f` goes full screen. "Real time" plays
the load time. At the end the play button turns into Replay. The address ends
in `#step-3` at step 3: send it to open the clip at that step. The page fits a
phone, a tablet and a wide screen, and a touch screen gets bigger controls. The end
waits for the viewer, so a pause on the last stop does nothing. On a review or
share page, `#<part>/<size>` opens that tab.

## Store

`@slickrock/demo-maker/store` keeps demos in `DEMO_HOME`, one folder per branch,
with one run per pair of commits. `@slickrock/demo-maker/git` makes the trial merge
that a branch's after side runs.

## The agent skill

The package ships two skills for coding agents:

- `skills/demo-clips`: how to write a script, its captions and its stops.
- `skills/demo-setup`: how to make a project ready to record: serve each side
  with its own commit, data and sign-in, keep runs in the store, and write the
  project's own demo skill for its commands, data and traps.

```bash
npx @tanstack/intent load @slickrock/demo-maker#demo-clips   # TanStack Intent, from an installed package
npx @tanstack/intent load @slickrock/demo-maker#demo-setup
npx skills add nascosto/demo-maker --skill demo-clips --skill demo-setup   # the skills CLI, from the repository
```

With Intent, a project that allowlists skills adds `"@slickrock/demo-maker"` (or
`"workspace:@slickrock/demo-maker"` inside its own workspace) to `intent.skills` in
its `package.json`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report a bug or ask a question in
[the issues](https://github.com/nascosto/demo-maker/issues). Report a security
problem as [SECURITY.md](SECURITY.md) says, not in a public issue.

## License

[MIT](LICENSE)
