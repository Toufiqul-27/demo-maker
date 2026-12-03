# Architecture

demo-maker is a Node library and a command, `demo-maker`. It runs a script
against a web app in Chromium, keeps what it saw, and makes pages from it.
Recording and the pages are separate steps.

```
 script.ts ──► record / try / shot ──► run folders ──► review / gallery / share ──► HTML pages
 (yours)        Playwright, ffmpeg      (data only)      (no browser)                + clips
```

## Modules (`src/`)

| Module        | What it does                                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cli.ts`      | The command: parses and checks the flags of each command, refuses flags a command does not take, picks the run folders, and calls the modules below.                                  |
| `script.ts`   | The script API (`defineDemo`, `demo.click`, `demo.stop` and the rest) that a script calls.                                                                                            |
| `recorder.ts` | Runs one side of a script in Chromium with Playwright: moves the cursor, paces the actions, takes the frames, stills and ARIA snapshots of each stop, and writes the timeline.        |
| `pace.ts`     | The timing of the cursor and the actions.                                                                                                                                             |
| `timeline.ts` | The timeline: the actions, stops and boxes that the player draws over the clip.                                                                                                       |
| `media.ts`    | Runs `ffmpeg` and `ffprobe` with argument lists (never a shell): encodes the frames to AV1 or H.264 and reads and writes images.                                                      |
| `diff.ts`     | Pixel diffs of the stills, with the noise of a second before run masked, and ARIA snapshot diffs.                                                                                     |
| `sizes.ts`    | The named screen sizes and `WIDTHxHEIGHT` sizes.                                                                                                                                      |
| `run.ts`      | A run folder: its `run.json`, the results of each side, and how to find the newest runs.                                                                                              |
| `report.ts`   | The report of one run: clips in step, stills, diffs and verdict. Also the HTML escaping and the share page of one run.                                                                |
| `pages.ts`    | The tabbed page that holds several reports or galleries.                                                                                                                              |
| `review.ts`   | `review` (all parts and sizes of a demo, for the team) and `share` (the public folder: clips and captions only).                                                                      |
| `gallery.ts`  | `gallery`: two folders of screenshots, paired by name, with a comparison of each pair.                                                                                                |
| `store.ts`    | The demo store: a folder of runs for each branch, outside the repository, with locks for writers that run at once.                                                                    |
| `git.ts`      | The git commits of a run, and a trial merge of a branch with main.                                                                                                                    |
| `player/`     | The player in the pages: TypeScript and CSS, inlined into each page. It draws the cursor, captions, highlights and key badges from the timeline; they are never in the recorded page. |

## Data

A run folder holds `run.json` (what was run: part, size, commits), one folder
for each side (`before`, `before2`, `after`) with the clip, the stills, the
ARIA snapshots and the timeline, and `source.json`, which names the script.
The `stops.json` beside the script holds changes that a person made after the
run. The pages read only these files, so a page can be made again with no new
recording.

## Outputs and who sees them

- `review.html` and the gallery are for the team. They show everything in the
  runs: stills, diffs, commits and names.
- `share` writes a folder for the public: the clips, their captions and step
  numbers of good runs only. Its page has a Content Security Policy that lets
  only its own script run.

## External programs

Chromium (through Playwright) and `ffmpeg` with `ffprobe`. The module that
runs a program passes its arguments as a list and never through a shell.

See [assurance-case.md](assurance-case.md) for the security requirements and
how the design meets them.
