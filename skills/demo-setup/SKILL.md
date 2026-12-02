---
name: demo-setup
description: >
  Set up a project to record demo clips with @slickrock/demo-maker: decide if the
  bare `demo-maker` command is enough, write a runner that gives each side its own
  commit, data and sign-in, keep runs in the demo store, and write the
  project's own demo skill. Use when a project has no demo runner or demo skill
  yet, when a demo run fails because of the app's setup (data, sign-in, server,
  ports), or when the user asks to set up demo clips for a repository.
metadata:
  type: core
  library: demo
  library_version: '0.4.0'
---

# Set up a project for demo clips

The `demo-clips` skill says how to write a script. This skill says how to make
a project ready to record one. A project that is ready has:

1. A way to serve each side: the app at the right commit, with known data and a
   signed-in browser.
2. The project's own demo skill: what to demo, how to run it, and the traps of
   its app.

Read the project first: how it starts (its README, `package.json` scripts, a
dev or e2e setup), how it seeds and resets data, how its end-to-end tests sign
in, and what it already has for screenshots. Reuse what is there. Ask the user
only what the repository cannot tell you.

## Is the bare command enough?

The `demo-maker` command records against URLs that are already up:

```bash
demo-maker record demo.ts --after <url> --out runs/new                  # a feature
demo-maker record demo.ts --before <url> --after <url> --out runs/two  # a change
```

That is enough when:

- the app runs at a fixed URL, such as a staging site, a preview deploy or a
  local server that a person starts, and
- a script can run on its data more than once: it saves nothing, or what it
  saves does not change the next run, and
- for a change, before and after are up at the same time on two URLs.

`--storage-state <file>` gives the browser a signed-in session: a Playwright
storage state file, as the project's end-to-end setup writes one.

Then the project's demo skill only names the URLs, the sign-in and the data.
Skip to [The project skill](#the-project-skill).

## A runner

Write a runner when a side needs its own commit or fresh data, which is the
usual case for a change: "before" is the main branch and "after" is the
branch. The runner is a script in the project (`scripts/demo.mjs`, for
example) that calls the library. For each side it:

1. Checks out the commit in a worktree of its own, never in a checkout a
   person or an agent works in.
2. Installs when the lockfile changed.
3. Resets the data to a known seed, in a database of its own. A reset that
   deletes a person's data is a bug in the runner.
4. Starts the app, waits until it answers, and warms each page that the script
   opens (`warmUp`), so that a first compile does not show in the clip.
5. Signs in and saves a storage state.
6. Records the side (`runSide`).
7. Stops what it started.

For each size it records into a run folder of its own, and keeps the run in
the store. It makes no page: the runner's `review` command calls `buildReview`,
and its `share` command calls `buildShare`.

```ts
import path from 'node:path';

import { failuresOf, loadScript, settleRun, startRun } from '@slickrock/demo-maker/cli';
import { trialMerge } from '@slickrock/demo-maker/git';
import { runSide, warmUp } from '@slickrock/demo-maker/recorder';
import { buildReview } from '@slickrock/demo-maker/review';
import { scriptSizes, sizesOf } from '@slickrock/demo-maker/sizes';

const script = await loadScript(scriptFile);
const sides = trialMerge(repo, 'main', 'HEAD'); // before: main; after: the branch merged onto main
const sizes = sizesOf(sizesOption) ?? scriptSizes(script); // --sizes, else the script's own
const plan =
	script.kind === 'feature'
		? [['after', sides.after]]
		: [
				['before', sides.before],
				['before2', sides.before], // a second before run: it masks live-data noise in the diffs
				['after', sides.after],
			];
for (const size of sizes) {
	const runDir = path.join(demoDir, part || 'main', size.name);
	// Record into a new folder: the last good run stays until this one is done.
	const stage = `${runDir}.new`;
	startRun(stage, scriptFile, {
		part,
		size: size.name,
		title: script.title,
		commits: { before: sides.before, after: sides.after },
	});
	for (const [side, commit] of plan) {
		const { baseUrl, storageState } = await serve(commit); // the project's own steps 1 to 5
		await warmUp([baseUrl], storageState);
		// The noise run repeats before: the script sees it as before.
		const seen = side === 'before2' ? 'before' : side;
		await runSide({
			script,
			baseUrl,
			outDir: path.join(stage, side),
			side: seen,
			size,
			storageState,
		});
		await stopServing();
	}
	const failures = failuresOf(stage); // a failed side still writes a clip that plays
	settleRun(stage, runDir, failures.length > 0); // a failure never replaces a good run
	if (failures.length > 0) {
		console.error(failures.join('\n'));
		process.exitCode = 1;
	}
}
// The runner's own review command:
await buildReview({ demoDir });
```

- `trialMerge` makes the after commit: the branch merged onto the main tip,
  with no change to any branch. It throws `MergeConflictError` when the two do
  not merge; the branch must be rebased first.
- `runSide` takes `hide` and `mask`: CSS selectors for every page, added to
  the script's own. Hide what is no part of the demo (a session banner, a
  cookie notice). Mask what changes on every run (a map, a clock), so the
  diffs do not count it.
- `runSide` takes `size` (a `Size`, or a name such as `phone` or `1080x480`)
  to record on that screen with no change to the script.
- `snapshot` saves a screenshot and returns the ARIA snapshot of a page. Give
  the runner a command that calls it: a script writer takes roles and names
  from it.
- A runner that keeps the app up between commands (a "serve" command, and a
  "try" command that records one side against it) makes the loop fast. A
  script takes seconds to try and minutes to record.

### The store

`@slickrock/demo-maker/store` keeps demos out of the repository, in `DEMO_HOME`
(default `~/demos`): one folder per branch, the script beside its runs, and an
`index.html` of every demo. Scripts and clips are large and change often, so
do not commit them.

- `runDir(home, branch, runKey(sides.main, sides.branch))` is the folder of a
  run. A new commit on either side makes a new run; the old ones stay.
- `recordRun` adds the run to the branch's `meta.json`; `writeIndex` rebuilds
  the index; `writeStatus` marks a run stale when main or the branch moved.
- `markMerged` records the real merge. A run whose `tree` equals the merge
  tree shows "Merged as shown". Call it from the step that closes a merged
  branch.

## The project skill

Write a skill in the project, next to its other agent skills (for example
`.agents/skills/<project>-demo-clips/SKILL.md`, or where the project's agents
find skills). Its description says when to make a demo in this project, so
that an agent loads it at review and release time. It holds what this library
cannot know:

- **Load the library skill first.** Write how to load `demo-clips` in this
  project (`npx @tanstack/intent load @slickrock/demo-maker#demo-clips`, or the
  project's skill installer).
- **When.** Which changes get a demo, and which kind: a new feature gets one
  clip, a change to how people do an action gets before and after, a change
  with no visible effect gets none. Which sizes each gets. Who reads the
  review page and who gets the share folder.
- **The loop.** The exact commands of the runner: serve, look (screenshot and
  ARIA snapshot), try, record. Which take minutes and run in the background.
  Where the report and the store are.
- **The data.** The seeded accounts, records and pages that make a good demo,
  found by what they show, not by an id that a new seed changes. Whether each
  side starts from fresh data, so that a script can save freely.
- **The traps.** What the app does that a script trips on: a control that
  mounts twice, a page that renders after the network is idle, a drag that
  needs a start position, a second host with its own sign-in, a phone layout
  that moves the navigation into a menu.

Keep the project skill short. It points to the library skill for everything
about scripts, captions and stops, and does not repeat it.

## Check the setup

1. Write a small script with two stops on a page the seed always has.
2. Record it as a feature, then as a change with the same commit on both
   sides. The change must show every stop as unchanged. A stop that changes
   with no change to the code is noise: hide it, mask it, or make the data
   steady.
3. Run `review` and `share` on it. Open `review.html` and the share page,
   and play both to the end.
4. Give the project skill to an agent that has not seen the setup. If it
   records a demo with only the skill, the setup is done.
