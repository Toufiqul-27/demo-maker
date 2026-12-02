---
name: demo-clips
description: >
  Write and record demo clips of a web app with @slickrock/demo-maker: a Playwright
  script with a visible cursor, action captions, stops with captions and
  highlights, and before/after comparisons with pixel and ARIA diffs. Use when
  making a demo, a clip, a walkthrough video or a before and after of a feature
  or a change, or when writing or fixing a demo script (defineDemo, DemoScript,
  demo.click, demo.stop).
metadata:
  type: core
  library: demo
  library_version: '0.4.1'
---

# Demo clips

`@slickrock/demo-maker` records a script that drives a web app in Chromium. The
result is a report page: one clip, or a before clip and an after clip that play
side by side and stay in step at each stop.

Pick the kind first:

- **Feature** (`kind: 'feature'`): something new. There is no before to show,
  so it records one clip.
- **Change** (the default): an action that people already do, done in a new
  way. It records the action before and after, and diffs each stop.

Pick the sizes: `phone` (390 by 844, touch), `tablet` (820 by 1180, touch),
`laptop` (1280 by 800, the default), `desktop` (1920 by 1080), or any
`WIDTHxHEIGHT` (`:touch` for a touch screen). `sizes` in the script, or
`--sizes` for one record, records each as a run of its own. A touch size gets
the app's touch layout, and the player draws a finger dot in place of the
pointer. `demo.size` tells the script which (`demo.size.touch`,
`demo.size.name`), for a step that a small or touch screen does another way (a
menu in place of a sidebar).

A feature shown in several parts (add an item, remove it, a warning) is one
demo: a script for each part, recorded with `--part <name>` into the same
`--out`. One review shows every part.

Two audiences read the result, from two commands:

- **Internal** (the team, review): `demo-maker review <demo>` writes
  `review.html`, a tab for each part and size, each with the clips, a still, a
  pixel diff and an ARIA diff for each stop, and a verdict. `--gallery
  <before>:<after>` adds screenshots that no script took.
- **External** (customers, release notes): `demo-maker share <demo> --out
  <dir>` writes a folder with the clips and a page that plays them, and nothing
  internal: no stills, diffs, verdict, reasons, commits or stop names. Send or
  host that folder.

Write every caption for the external reader.

A project needs a way to serve each side (the right commit, known data, a
signed-in browser) and its own demo skill. When it has neither, load the
`demo-setup` skill of this package first. When it has a demo skill, follow it
for the commands, the data and the traps of that app.

## The script

```ts
import type { DemoScript } from '@slickrock/demo-maker/script';

export default {
	title: 'Archive a project',
	kind: 'change', // or 'feature': one clip, no before
	sizes: ['laptop', 'phone'],
	pace: 'normal', // 'calm' | 'normal' | 'brisk'
	wait: 2000, // default hold of a stop, in ms
	async run(demo) {
		const { page } = demo;
		await demo.goto('/projects');
		await demo.stop('projects', { caption: 'Your projects' });
		await demo.click(page.getByText('Website relaunch'), { caption: 'Open a project' });
		await demo.stop('project', { caption: 'The project and its tasks' });
		await demo.click(page.getByRole('button', { name: 'Archive' }), { caption: 'Archive it' });
		const dialog = page.getByRole('dialog');
		await demo.stop('confirm', { caption: 'Archive says what it hides', highlight: dialog });
		await demo.click(dialog.getByRole('button', { name: 'Archive' }), { caption: 'Confirm' });
		await dialog.waitFor({ state: 'hidden' });
		await demo.stop('archived', { caption: 'Archived with its 12 tasks' });
	},
} satisfies DemoScript;
```

`import type` is erased when the script runs, so a script runs from any folder.

## Captions: say it, then do it

There are two kinds, and each has one job:

- **An action caption** says what the next action does. Pass it to the action:
  `demo.click(target, { caption: 'Open a project' })`. Playback holds before
  the cursor moves, shows the text, outlines the target, and keeps the text up
  until the action lands. Use the imperative: "Open a project", "Open the menu".
- **A stop caption** says what the screen shows once the action is done:
  `demo.stop('project', { caption: 'The project and its tasks' })`. Describe
  the result, not the next step.

Never put the next action in a stop caption. A stop that says "Open a project"
shows after the project is open, and the text and the picture disagree.

## Finish every action

A demo shows an outcome, not an intent. Carry each flow to its result:

- Confirm a dialog, then stop on what the confirm did. Do not end on the
  dialog.
- After a save, stop where the saved change shows, and caption what changed.
- Use `pause: true` once, on the outcome that the clip is about.

The script must also leave the data as each side needs it. A runner that
resets the data for every side lets a script save freely; the project's demo
skill says if its runner does.

## Actions

| Call                                           | What the viewer sees                                                                                          |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `demo.goto(path)`                              | The page loads; the load time is skipped in playback                                                          |
| `demo.click(target, opts)`                     | The cursor travels, dwells, clicks with a ripple                                                              |
| `demo.type(target, text, { clear })`           | A click into the field, then one character at a time                                                          |
| `demo.press('Control+Enter')`                  | A key badge                                                                                                   |
| `demo.scroll(target)`                          | A smooth scroll that puts the target in the middle                                                            |
| `demo.hover(target)`                           | The cursor travels and rests                                                                                  |
| `demo.drag(a, b, { sourcePosition, release })` | Press, a 15 px nudge, travel, drop; `release: false` keeps the button down for a stop, `demo.release()` drops |
| `demo.stop(name, opts)`                        | A hold with caption and highlight; a still and an ARIA snapshot                                               |
| `demo.wait(ms)`                                | Real time that playback does not skip                                                                         |

Every action but `wait` takes `caption`, and all but `goto` and `wait` take `pace`. The first `goto` opens the
clip, so its caption does not show. A stop takes `caption`, `highlight`
(locators; each match gets a box, a missing one draws nothing), `wait`,
`pause`, `reason` and `mask` (locators to paint over in the still). The script
takes `hide` and `mask` (CSS selectors for every page), and `realTime`.

## Rules for a good clip

- One story, 4 to 8 stops, under a minute of action. Stop names are kebab-case
  and unique; they are internal and never shown outside.
- Find elements by role and accessible name. A strict locator that matches two
  elements fails the side: add `.first()` only when the two are the same
  control. A failed side makes the command exit with 1 and print the error
  with the locator it waited for; the clip ends where the side failed. Never
  take an exit code of 0 on trust from an older version: read the stops it
  printed.
- A page that renders late after its load: wait for what the stop shows
  (`await page.getByRole('heading', { name: '…' }).waitFor()`) before the stop.
  A stop waits for the network, not for the app's own render. A click,
  hover or drag follows its target when the page moves it while the cursor
  travels; a target that never stays fails with "kept moving".
- A phone layout often hides navigation in a menu or moves it into cards:
  branch on `demo.device`, and try the phone steps before a full run.
- Use the `demo.*` actions for everything the viewer must see, so the cursor
  shows. Use `demo.page` for locators, reads and waits.
- Captions are short and in sentence case, with no internal names, ids or
  jargon.
- In a change, before and after run the same script; `demo.side` says which
  (a feature runs as `after`, and the noise run `before2` as `before`).
  Where before lacks a step, `return` after the last shared stop. The
  after-only stops show as "new" and need no `reason`. When before has nothing
  of the action, the script is a feature, not a change.
- `pause` is for a stop in the middle that the viewer must read. The end
  always waits for the viewer, so a `pause` on the last stop does nothing.
- Give each stop that changes on purpose a `reason`. The internal verdict
  counts a changed stop with no reason.

## Run it

```bash
demo-maker try demo.ts --base <url> --out tries/one --size phone        # one side, for a quick look
demo-maker record demo.ts --after <url> --out demos/x                   # kind: 'feature'
demo-maker record demo.ts --before <url> --after <url> --out demos/x   # kind: 'change'
demo-maker record edit.ts --before <url> --after <url> --out demos/x --part edit
demo-maker review demos/x                                               # the page for the team
demo-maker share demos/x --out public/x                                 # the page for the public
```

`record` makes no page: run `review` after it. `--storage-state <file>` signs
the browser in. A `stops.json` next to the script changes a stop's `wait`,
`pause`, `caption` or `reason` with no new recording: the next `review` shows
it. For a change, `record` records `before`, `before2` (a second before run that
masks live-data noise in the diffs; `--no-noise-run` skips it) and `after`.
`--sizes laptop,phone` records each size as a run of its own.

The clips are AV1 by default: the smallest files. Safari plays AV1 only on
Apple devices with AV1 hardware, so for clips that go to a wide public
audience, record with `--codec h264` (larger files that every browser plays).
Follow the project's choice when it has one.

A run records into `<run>.new`, and replaces `<run>` only when it is done. A
failed run goes to `<run>.failed` and the command exits with 1, so `<run>`
keeps the last good run. `share` leaves a failed run out.

## Read the report

Space plays, pauses and continues; the arrow keys step through the stops; `<`
and `>` change the speed (0.5× to 2×); `f` goes full screen. "Real time" plays
the load time. At the end the play button turns into Replay. The address ends
in `#step-3` at step 3: send it to open the clip at that step. The page fits a
phone, a tablet and a wide screen, and a touch screen gets bigger controls. The timeline at the bottom has one segment for each
step, as wide as the step plays, with its hold as the darker end; hover a
segment for its caption, click it to go there. A stop marked "no reason" changed without a
`reason`: a missing reason, an unintended change, or a page still loading (a
second run tells them apart). "Not reached" means a side failed first.
