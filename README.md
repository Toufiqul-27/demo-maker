# @slickrock/demo-maker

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

Each report has two pages. `report/index.html` is for the team, with the diffs.
`report/share/` is a folder to send outside: the clips, their captions and
nothing internal.

## Install

```bash
npm install --save-dev @slickrock/demo-maker
npx playwright install chromium
```

It needs Node 26 or later, and `ffmpeg` and `ffprobe` on the `PATH`. `ffmpeg`
needs `libsvtav1` (the clips are AV1) and `libwebp` (the stills are WebP). Most
Linux distributions and Homebrew build `ffmpeg` with both, and bring `ffprobe`
with it.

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
	viewport: { width: 1280, height: 800 },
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
steps the API does not cover. `demo.side` names the side that runs, for a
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
npx demo-maker record demo.ts --after http://localhost:3001 --out runs/new
npx demo-maker record demo.ts --before http://localhost:3000 --after http://localhost:3001 --out runs/two
npx demo-maker run demo.ts --base http://localhost:3000 --out runs/one
npx demo-maker report runs/two
```

`record` follows the script's kind: one clip from `--after` for a feature, or
`before`, `before2` (the noise run; `--no-noise-run` skips it) and `after` for
a change. `compare` is another name for it. `run` records one clip of any
script; `--side` sets what the script sees as `demo.side` (default `demo`). Each writes
`<out>/report/index.html`. Open it from disk.

| Option                    | What it does                                         |
| ------------------------- | ---------------------------------------------------- |
| `--storage-state <file>`  | Signs the browser in with a Playwright storage state |
| `--stops <file>`          | A `stops.json` other than the one next to the script |
| `--codec av1\|h264`       | The clip codec (default `av1`)                       |
| `--device desktop\|phone` | The screen, in place of the script's own             |
| `--headed`                | Shows the browser                                    |

The run records into `<out>.new` and takes the place of `<out>` when it is
done. `--out` must be empty, new, or an earlier run. When a side fails, the
command prints the error in full, with the locator it waited for, and exits
with 1. A failed run does not replace a good one: it goes to `<out>.failed`,
and `<out>` keeps the last good report.

Space plays, pauses and continues; the arrow keys step through the stops; `<`
and `>` change the speed (0.5× to 2×); `f` goes full screen. "Real time" plays
the load time. At the end the play button turns into Replay. The address ends
in `#step-3` at step 3: send it to open the clip at that step. The page fits a
phone, a tablet and a wide screen, and a touch screen gets bigger controls. The end
waits for the viewer, so a pause on the last stop does nothing.

`--device phone`, or `device: 'phone'` in the script, records on a 390 by 844
touch screen with the app's phone layout. The player draws a finger dot for
it.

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

See [CONTRIBUTING.md](CONTRIBUTING.md). Report a security problem as
[SECURITY.md](SECURITY.md) says, not in a public issue.

## License

[MIT](LICENSE)
