#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { gallery } from './gallery.ts';
import type { Codec } from './media.ts';
import { runSide, sizeOfRun, snapshot } from './recorder.ts';
import { buildReview, buildShare, type GallerySource } from './review.ts';
import { failuresOf, isRunFolder, NAME, removeOwn, SIDES, settleRun, startRun } from './run.ts';
import type { DemoScript, Device } from './script.ts';
import { scriptSizes, type Size, sizesOf } from './sizes.ts';
import { stopsOf, type Timeline } from './timeline.ts';

export {
	failuresOf,
	readOverrides,
	readRunInfo,
	scriptOf,
	settleRun,
	startRun,
	writeRunInfo,
} from './run.ts';
export { sizeOf, sizesOf } from './sizes.ts';

const USAGE = `Usage: demo-maker <command> [options]

Commands that record (no pages):
  record <script.ts> [--before <url>] --after <url> --out <demo dir>
         [--part <name>] [--sizes <s,s>] [--no-noise-run] [--codec av1|h264]
      Records a change (before, a second before for the noise mask, after) or
      a feature (one clip of --after), as the script's kind says. One run for
      each size, in <demo dir>/<part or main>/<size>/. A failed run never
      replaces a good one: it goes beside it, to <run>.failed.
  try <script.ts> --base <url> --out <run dir> [--side <name>] [--size <s>]
      Records one side once against a running app: a quick check of a script.
  shot <url> --out <file.png> [--size <s>]
      A screenshot and the ARIA snapshot of one page, for writing a script.

Commands that make pages:
  review <demo dir> [--gallery <before dir>:<after dir>]... [--out <file>]
      The internal review page: a tab for each part and size, each the full
      report of its newest run (clips, stills, comparisons, ARIA diffs,
      verdict), and a tab for each gallery. It builds the reports again, so
      an edited stops.json beside the script shows.
  gallery <before dir> <after dir> --out <dir> [--title <t>]
      Screenshots paired by file name: before, after and the comparison, the
      changed pixels in red. Changes first.
  share <demo dir> --out <dir> [--parts <p,p>] [--sizes <s,s>]
      The public page: the clips, captions and step numbers of the newest
      good run of each chosen part and size, and nothing internal. The main
      script's part is main.

Sizes: phone, tablet, laptop, desktop, or WIDTHxHEIGHT (1080x480; 1080x480:touch
for a touch screen). With no --sizes, a run takes the script's sizes, else laptop.

Options:
  --storage-state <file>  Playwright storage state, for a signed-in session
  --title <title>         the page title of review, gallery and share
  --headed                show the browser`;

export async function loadScript(file: string): Promise<DemoScript> {
	const module = (await import(pathToFileURL(path.resolve(file)).href)) as { default?: DemoScript };
	const script = module.default;
	if (!script || typeof script.run !== 'function') {
		throw new Error(`${file} must export default a demo script with a run() function`);
	}
	return script;
}

/** Older callers: a `--device` value, checked. */
export function deviceOf(value: string | undefined): Device | undefined {
	if (value !== undefined && value !== 'desktop' && value !== 'phone') {
		throw new Error(`--device is desktop or phone, not ${value}`);
	}
	return value;
}

/** The flags each command takes: a flag it does not use is a mistake, not a no-op. */
const FLAGS: Record<string, string[]> = {
	record: [
		'before',
		'after',
		'out',
		'part',
		'sizes',
		'codec',
		'storage-state',
		'no-noise-run',
		'headed',
	],
	try: ['base', 'out', 'side', 'size', 'codec', 'storage-state', 'headed'],
	shot: ['out', 'size', 'storage-state'],
	review: ['out', 'gallery', 'title'],
	gallery: ['out', 'title'],
	share: ['out', 'parts', 'sizes', 'title'],
};

const COMMANDS = new Set(Object.keys(FLAGS));

/** What a run folder holds. A run replaces the folder, so it may hold nothing else. */
const RUN_ENTRIES = new Set([...SIDES, 'source.json']);

/** The `--codec` value, checked. */
export function codecOf(value: string | undefined): Codec {
	if (value !== undefined && value !== 'av1' && value !== 'h264') {
		throw new Error(`--codec is av1 or h264, not ${value}`);
	}
	return value ?? 'av1';
}

/** The `--side` value of `try`: the name the script sees as `demo.side`. */
export function sideOf(value: string | undefined): string {
	const side = value ?? 'demo';
	if (!NAME.test(side)) {
		throw new Error(`--side is a name such as before or after (a-z, 0-9 and -), not ${side}`);
	}
	return side;
}

/** The `--part` value: kebab-case, as it names a folder. `main` is the main script's. */
export function partOf(value: string | undefined): string {
	if (value === undefined || value === '' || value === 'main') {
		return '';
	}
	if (!NAME.test(value)) {
		throw new Error(`--part is a kebab-case name such as add-team, not ${value}`);
	}
	return value;
}

/** The folder of a run of a demo: <demo>/<part or main>/<size>. */
export const runFolderOf = (demoDir: string, part: string, size: Size) =>
	path.join(demoDir, part || 'main', size.name);

/**
 * Refuses an `--out` that holds something other than a run: the run replaces
 * the folder, so `--out .` in a project, or a script kept in a run folder,
 * would go with it. Hidden files such as `.DS_Store` do not count.
 */
export function checkOut(runDir: string) {
	const cwd = process.cwd();
	if (cwd === runDir || cwd.startsWith(`${runDir}${path.sep}`)) {
		throw new Error(`--out ${runDir} holds this shell's folder: run from outside it`);
	}
	if (!existsSync(runDir)) {
		return;
	}
	const other = readdirSync(runDir).filter(
		entry => !entry.startsWith('.') && !RUN_ENTRIES.has(entry)
	);
	if (other.length > 0) {
		throw new Error(
			`--out ${runDir} holds ${other.join(', ')}, which a run does not make: pick an empty folder, or the folder of an earlier run`
		);
	}
}

/** A symlinked folder stays a symlink: the run goes where it points. */
const realOut = (out: string) => {
	const resolved = path.resolve(out);
	return existsSync(resolved) ? realpathSync(resolved) : resolved;
};

/**
 * Records the sides of one run into a stage beside `runDir`, then puts it in
 * place, and returns where it went and its failures.
 */
async function recordRun(options: {
	script: DemoScript;
	scriptFile: string;
	runDir: string;
	sides: { side: string; baseUrl: string; seen: string }[];
	size: Size;
	part: string;
	common: { storageState?: string; headed?: boolean; codec: Codec };
	isTry?: boolean;
}): Promise<{ placed: string; failures: string[] }> {
	const { script, runDir, size } = options;
	// The run records beside the old one, which stays until this one is done.
	const stage = `${runDir}.new`;
	removeOwn(stage, 'source.json');
	startRun(stage, options.scriptFile, {
		part: options.part,
		size: size.name,
		title: script.title,
		...(options.isTry ? { try: true } : {}),
	});
	for (const { side, baseUrl, seen } of options.sides) {
		process.stderr.write(`demo: recording ${side} on ${size.name} from ${baseUrl}\n`);
		await runSide({
			script,
			baseUrl,
			outDir: path.join(stage, side),
			side: seen,
			size,
			...options.common,
		});
	}
	const failures = failuresOf(stage);
	return { placed: settleRun(stage, runDir, failures.length > 0), failures };
}

/** The `--gallery <before>:<after>` values of `review`. */
function galleriesOf(values: string[] | undefined): GallerySource[] {
	return (values ?? []).map(value => {
		const at = value.lastIndexOf(':');
		if (at <= 0 || at === value.length - 1) {
			throw new Error(`--gallery is <before dir>:<after dir>, not ${value}`);
		}
		return { before: path.resolve(value.slice(0, at)), after: path.resolve(value.slice(at + 1)) };
	});
}

export async function main(argv: string[]) {
	const { positionals, values } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			base: { type: 'string' },
			before: { type: 'string' },
			after: { type: 'string' },
			out: { type: 'string' },
			side: { type: 'string' },
			part: { type: 'string' },
			parts: { type: 'string' },
			size: { type: 'string' },
			sizes: { type: 'string' },
			gallery: { type: 'string', multiple: true },
			title: { type: 'string' },
			codec: { type: 'string' },
			'storage-state': { type: 'string' },
			'no-noise-run': { type: 'boolean' },
			headed: { type: 'boolean' },
			help: { type: 'boolean' },
		},
	});
	const [command, target] = positionals;
	if (values.help) {
		process.stdout.write(`${USAGE}\n`);
		return 0;
	}
	if (!command || !target) {
		process.stderr.write(`${USAGE}\n`);
		return 1;
	}
	if (!COMMANDS.has(command)) {
		process.stderr.write(`demo: unknown command ${command}\n\n${USAGE}\n`);
		return 1;
	}
	const unused = Object.keys(values).filter(
		flag => flag !== 'help' && !FLAGS[command].includes(flag)
	);
	if (unused.length) {
		throw new Error(`${command} takes no ${unused.map(flag => `--${flag}`).join(', ')}`);
	}
	// Every check comes before the first file is touched.
	const codec = codecOf(values.codec);
	const common = { storageState: values['storage-state'], headed: values.headed, codec };

	if (command === 'review') {
		const demoDir = path.resolve(target);
		const page = await buildReview({
			demoDir,
			out: values.out && path.resolve(values.out),
			galleries: galleriesOf(values.gallery),
			title: values.title,
		});
		process.stdout.write(`${page}\n`);
		return 0;
	}
	if (!values.out) {
		throw new Error('--out is required');
	}
	if (command === 'gallery') {
		const after = positionals[2];
		if (!after) {
			throw new Error('gallery takes <before dir> <after dir>');
		}
		const page = await gallery({
			before: path.resolve(target),
			after: path.resolve(after),
			out: path.resolve(values.out),
			title: values.title,
		});
		process.stdout.write(`${page}\n`);
		return 0;
	}
	if (command === 'share') {
		const { page, left } = buildShare({
			demoDir: path.resolve(target),
			out: path.resolve(values.out),
			parts: values.parts?.split(',').map(part => partOf(part.trim())),
			sizes: sizesOf(values.sizes)?.map(size => size.name),
			title: values.title,
		});
		for (const run of left) {
			process.stderr.write(`demo: ${run} failed, so the share page leaves it out\n`);
		}
		process.stdout.write(`${page}\n`);
		return 0;
	}
	if (command === 'shot') {
		const aria = await snapshot({
			url: target,
			out: path.resolve(values.out),
			size: values.size ?? 'laptop',
			storageState: values['storage-state'],
		});
		process.stdout.write(`${path.resolve(values.out)}\n${aria}\n`);
		return 0;
	}

	const script = await loadScript(target);
	if (command === 'try') {
		if (!values.base) {
			throw new Error('--base is required');
		}
		const side = sideOf(values.side);
		const size = sizeOfRun(script, { size: values.size });
		const runDir = realOut(values.out);
		checkOut(runDir);
		// One clip goes in demo; --side is only what the script sees.
		const { placed, failures } = await recordRun({
			script,
			scriptFile: target,
			runDir,
			sides: [{ side: 'demo', baseUrl: values.base, seen: side }],
			size,
			part: '',
			common,
			isTry: true,
		});
		const timeline = JSON.parse(
			readFileSync(path.join(placed, 'demo', 'timeline.json'), 'utf8')
		) as Timeline;
		process.stdout.write(
			`Stops: ${stopsOf(timeline)
				.map(stop => stop.name)
				.join(', ')}\n`
		);
		for (const failure of failures) {
			process.stderr.write(`demo: ${failure}\n`);
		}
		process.stdout.write(`${placed}\n`);
		return failures.length > 0 ? 1 : 0;
	}

	// record
	const feature = script.kind === 'feature';
	if (!values.after || (!feature && !values.before)) {
		throw new Error(feature ? '--after is required' : '--before and --after are required');
	}
	const sides: { side: string; baseUrl: string; seen: string }[] = [];
	if (feature) {
		// A feature's one clip is of the after app, so the script sees `after`.
		sides.push({ side: 'demo', baseUrl: values.after, seen: 'after' });
	} else {
		sides.push({ side: 'before', baseUrl: values.before!, seen: 'before' });
		if (!values['no-noise-run']) {
			// The noise run repeats before, so the script sees before.
			sides.push({ side: 'before2', baseUrl: values.before!, seen: 'before' });
		}
		sides.push({ side: 'after', baseUrl: values.after, seen: 'after' });
	}
	const part = partOf(values.part);
	const sizes = sizesOf(values.sizes) ?? scriptSizes(script);
	const demoDir = realOut(values.out);
	// The old --out was a run folder: runs put inside it would hide behind it.
	if (isRunFolder(demoDir)) {
		throw new Error(
			`--out ${demoDir} is a run folder of an older version: record into a new demo folder`
		);
	}
	const runDirs = sizes.map(size => runFolderOf(demoDir, part, size));
	for (const runDir of [demoDir, ...runDirs]) {
		const cwd = process.cwd();
		if (cwd === runDir || cwd.startsWith(`${runDir}${path.sep}`)) {
			throw new Error(`--out ${runDir} holds this shell's folder: run from outside it`);
		}
	}
	runDirs.forEach(checkOut);

	let failed = false;
	for (const [i, size] of sizes.entries()) {
		const runDir = runDirs[i];
		const { placed, failures } = await recordRun({
			script,
			scriptFile: target,
			runDir,
			sides,
			size,
			part,
			common,
		});
		for (const failure of failures) {
			process.stderr.write(`demo: ${failure}\n`);
		}
		if (failures.length > 0) {
			failed = true;
			if (placed !== runDir) {
				process.stderr.write(
					`demo: the last good run stays in ${runDir}; this run is in ${placed}\n`
				);
			}
		}
		process.stdout.write(`${placed}\n`);
	}
	process.stdout.write(`Next: demo-maker review ${demoDir}\n`);
	return failed ? 1 : 0;
}

if (import.meta.main) {
	main(process.argv.slice(2)).then(
		code => process.exit(code),
		error => {
			process.stderr.write(`demo: ${error instanceof Error ? error.message : error}\n`);
			process.exit(1);
		}
	);
}
