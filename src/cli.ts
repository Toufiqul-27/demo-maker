#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import {
	existsSync,
	mkdirSync,
	readdirSync,
	realpathSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import type { Codec } from './media.ts';
import { runSide } from './recorder.ts';
import { buildReport, type StopOverrides } from './report.ts';
import type { DemoScript, Device } from './script.ts';
import type { Timeline } from './timeline.ts';

const USAGE = `Usage:
  demo-maker run <script.ts> --base <url> --out <run dir> [--side <name>]
  demo-maker record <script.ts> [--before <url>] --after <url> --out <run dir> [--no-noise-run]
  demo-maker report <run dir>

record follows the script's kind. A change (the default) records before,
before2 and after. A feature records one clip from --after. compare is another
name for record.

Options:
  --storage-state <file>  Playwright storage state, for a signed-in session
  --stops <file>          stops.json: wait, pause, caption and reason by stop name
  --codec av1|h264        clip codec (default av1)
  --device phone          record on a 390 by 844 touch screen, in place of the script's device
  --headed                show the browser`;

export async function loadScript(file: string): Promise<DemoScript> {
	const module = (await import(pathToFileURL(path.resolve(file)).href)) as { default?: DemoScript };
	const script = module.default;
	if (!script || typeof script.run !== 'function') {
		throw new Error(`${file} must export default a demo script with a run() function`);
	}
	return script;
}

/** The `--device` value, checked. */
export function deviceOf(value: string | undefined): Device | undefined {
	if (value !== undefined && value !== 'desktop' && value !== 'phone') {
		throw new Error(`--device is desktop or phone, not ${value}`);
	}
	return value;
}

export function readOverrides(file: string | undefined, scriptFile?: string): StopOverrides {
	const candidate =
		file ?? (scriptFile ? path.join(path.dirname(scriptFile), 'stops.json') : undefined);
	if (!candidate || !existsSync(candidate)) {
		return {};
	}
	return JSON.parse(readFileSync(candidate, 'utf8')) as StopOverrides;
}

const SIDES = ['demo', 'before', 'before2', 'after', 'report', 'run.json'];

/**
 * Empties a run folder and notes which script makes it. The report reads every
 * side folder it finds, so a side left by an older run would join this one.
 */
export function startRun(runDir: string, scriptFile: string) {
	for (const side of SIDES) {
		rmSync(path.join(runDir, side), { recursive: true, force: true });
	}
	mkdirSync(runDir, { recursive: true });
	writeFileSync(
		path.join(runDir, 'source.json'),
		JSON.stringify({ script: path.resolve(scriptFile) })
	);
}

/** The script that made a run, so a rebuilt report finds the stops.json beside it. */
export function scriptOf(runDir: string): string | undefined {
	const file = path.join(runDir, 'source.json');
	return existsSync(file)
		? (JSON.parse(readFileSync(file, 'utf8')) as { script: string }).script
		: undefined;
}

const COMMANDS = new Set(['run', 'record', 'compare', 'report']);

/** What a run folder holds. A run replaces the folder, so it may hold nothing else. */
const RUN_ENTRIES = new Set([...SIDES, 'source.json']);

const SIDE_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** The `--codec` value, checked. */
export function codecOf(value: string | undefined): Codec {
	if (value !== undefined && value !== 'av1' && value !== 'h264') {
		throw new Error(`--codec is av1 or h264, not ${value}`);
	}
	return value ?? 'av1';
}

/** The `--side` value of `run`: the name the script sees as `demo.side`. */
export function sideOf(value: string | undefined): string {
	const side = value ?? 'demo';
	if (!SIDE_NAME.test(side)) {
		throw new Error(`--side is a name such as before or after (a-z, 0-9 and -), not ${side}`);
	}
	return side;
}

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

/**
 * Each failure of the run's sides, in full: the call log names the locator.
 * A failed side writes a report that plays, so only this tells it from a good
 * run.
 */
export function failuresOf(runDir: string): string[] {
	const failures: string[] = [];
	if (!existsSync(runDir)) {
		return failures;
	}
	for (const side of readdirSync(runDir)) {
		const file = path.join(runDir, side, 'timeline.json');
		if (!existsSync(file)) {
			continue;
		}
		const timeline = JSON.parse(readFileSync(file, 'utf8')) as Timeline;
		// A side cut off mid-write has no events: nothing to report from it.
		for (const event of timeline.events ?? []) {
			if (event.type === 'fail') {
				const detail = event.detail ? `\n${event.detail}` : '';
				failures.push(
					`${side} stopped at ${(event.t / 1000).toFixed(1)} s: ${event.message}${detail}`
				);
			}
		}
	}
	return failures;
}

/**
 * Puts a finished run from `stage` in place at `runDir`, and returns where it
 * went. A failed run does not replace a good one: it goes to
 * `<runDir>.failed`, and the last good report stays. A run that replaces
 * another removes a stale `.failed`.
 */
export function settleRun(stage: string, runDir: string, failed: boolean): string {
	const hadGoodRun =
		existsSync(path.join(runDir, 'source.json')) && failuresOf(runDir).length === 0;
	const target = failed && hadGoodRun ? `${runDir}.failed` : runDir;
	if (target === runDir) {
		// An older failed run is no longer news once <out> holds a newer run.
		rmSync(`${runDir}.failed`, { recursive: true, force: true });
	}
	const old = `${target}.old`;
	rmSync(old, { recursive: true, force: true });
	if (existsSync(target)) {
		renameSync(target, old);
	}
	renameSync(stage, target);
	rmSync(old, { recursive: true, force: true });
	return target;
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
			stops: { type: 'string' },
			codec: { type: 'string' },
			device: { type: 'string' },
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
	// Every check comes before the first file is touched.
	const codec = codecOf(values.codec);
	const device = deviceOf(values.device);
	const common = { storageState: values['storage-state'], headed: values.headed, codec, device };

	if (command === 'report') {
		const runDir = path.resolve(target);
		if (!existsSync(runDir)) {
			throw new Error(`no run folder at ${runDir}`);
		}
		const file = await buildReport({
			runDir,
			overrides: readOverrides(values.stops, scriptOf(runDir)),
		});
		process.stdout.write(`${file}\n`);
		return 0;
	}
	if (!values.out) {
		throw new Error('--out is required');
	}
	const script = await loadScript(target);
	const sides: { side: string; baseUrl: string; seen: string }[] = [];
	if (command === 'run') {
		if (!values.base) {
			throw new Error('--base is required');
		}
		const side = sideOf(values.side);
		// One clip goes in demo, the folder a report reads; --side is only what
		// the script sees.
		sides.push({ side: 'demo', baseUrl: values.base, seen: side });
	} else {
		const feature = script.kind === 'feature';
		if (!values.after || (!feature && !values.before)) {
			throw new Error(feature ? '--after is required' : '--before and --after are required');
		}
		if (feature) {
			// A feature's one clip is of the after app, so the script sees `after`.
			sides.push({ side: 'demo', baseUrl: values.after, seen: 'after' });
		} else if (values.before) {
			sides.push({ side: 'before', baseUrl: values.before, seen: 'before' });
			if (!values['no-noise-run']) {
				sides.push({ side: 'before2', baseUrl: values.before, seen: 'before' });
			}
			sides.push({ side: 'after', baseUrl: values.after, seen: 'after' });
		}
	}
	// A symlinked --out stays a symlink: the run goes where it points.
	const out = path.resolve(values.out);
	const runDir = existsSync(out) ? realpathSync(out) : out;
	checkOut(runDir);
	const overrides = readOverrides(values.stops, target);

	// The run records beside the old one, which stays until this one is done.
	const stage = `${runDir}.new`;
	rmSync(stage, { recursive: true, force: true });
	startRun(stage, target);
	for (const { side, baseUrl, seen } of sides) {
		process.stderr.write(`demo: recording ${side} from ${baseUrl}\n`);
		await runSide({ script, baseUrl, outDir: path.join(stage, side), side: seen, ...common });
	}
	await buildReport({ runDir: stage, overrides });
	const failures = failuresOf(stage);
	const placed = settleRun(stage, runDir, failures.length > 0);
	for (const failure of failures) {
		process.stderr.write(`demo: ${failure}\n`);
	}
	if (failures.length > 0 && placed !== runDir) {
		process.stderr.write(`demo: the last good run stays in ${runDir}; this run is in ${placed}\n`);
	}
	process.stdout.write(`${path.join(placed, 'report', 'index.html')}\n`);
	return failures.length > 0 ? 1 : 0;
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
