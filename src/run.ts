import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import path from 'node:path';

import type { StopOverrides } from './report.ts';
import type { Timeline } from './timeline.ts';

/** What a run is, kept in its `run.json`. */
export interface RunInfo {
	/** Commit shas the run used, for the stale check. */
	commits?: Record<string, string>;
	label?: string;
	/** The part of the feature that the script shows; none for the main script. */
	part?: string;
	/** The size the run recorded on, by name. */
	size?: string;
	/** The script's title. */
	title?: string;
	/** When the run was recorded, as an ISO time. */
	at?: string;
	/** A quick check of a script, not a run of the demo: a review of a demo leaves it out. */
	try?: boolean;
}

/** The folders and files of a run that a new run replaces. */
export const SIDES = ['demo', 'before', 'before2', 'after', 'report', 'run.json'];

/**
 * Empties a run folder and notes which script makes it. A side left by an
 * older run would join this one.
 */
export function startRun(runDir: string, scriptFile: string, info: RunInfo = {}) {
	for (const side of SIDES) {
		rmSync(path.join(runDir, side), { recursive: true, force: true });
	}
	mkdirSync(runDir, { recursive: true });
	writeFileSync(
		path.join(runDir, 'source.json'),
		JSON.stringify({ script: path.resolve(scriptFile) })
	);
	writeRunInfo(runDir, { at: new Date().toISOString(), ...info });
}

/** The script that made a run, so a rebuilt report finds the stops.json beside it. */
export function scriptOf(runDir: string): string | undefined {
	const file = path.join(runDir, 'source.json');
	return existsSync(file)
		? (JSON.parse(readFileSync(file, 'utf8')) as { script: string }).script
		: undefined;
}

export function readRunInfo(runDir: string): RunInfo {
	const file = path.join(runDir, 'run.json');
	return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as RunInfo) : {};
}

/** Adds to the run's info. */
export function writeRunInfo(runDir: string, info: RunInfo) {
	writeFileSync(path.join(runDir, 'run.json'), JSON.stringify({ ...readRunInfo(runDir), ...info }));
}

/** The stops.json beside a script, or the given file: waits, captions and reasons by stop name. */
export function readOverrides(file: string | undefined, scriptFile?: string): StopOverrides {
	const candidate =
		file ?? (scriptFile ? path.join(path.dirname(scriptFile), 'stops.json') : undefined);
	if (!candidate || !existsSync(candidate)) {
		return {};
	}
	return JSON.parse(readFileSync(candidate, 'utf8')) as StopOverrides;
}

/**
 * Each failure of the run's sides, in full: the call log names the locator.
 * A failed side writes a clip that plays, so only this tells it from a good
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
 * `<runDir>.failed`, and the last good run stays. A run that replaces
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

/** A run in a folder, with its info. */
export interface FoundRun {
	dir: string;
	info: RunInfo;
}

/** Folders that are a stage, a kept failure or a copy of a run, not a run to show. */
const ASIDE = /\.(new|failed|old|keep)$/;

const isRun = (dir: string) =>
	existsSync(path.join(dir, 'source.json')) &&
	['demo', 'before', 'after'].some(side => existsSync(path.join(dir, side, 'timeline.json')));

/** Whether a folder is a run: a demo folder must not be one. */
export const isRunFolder = (dir: string) => isRun(dir);

/**
 * The size of a run: its info, else the size or device in its timeline, as
 * older runs kept only those.
 */
function sizeOfFound(dir: string, info: RunInfo): string {
	if (info.size) {
		return info.size;
	}
	for (const side of ['after', 'demo', 'before']) {
		const file = path.join(dir, side, 'timeline.json');
		if (existsSync(file)) {
			const timeline = JSON.parse(readFileSync(file, 'utf8')) as Timeline;
			return timeline.size ?? (timeline.device === 'phone' ? 'phone' : 'laptop');
		}
	}
	return 'laptop';
}

/** Every run under `dir`, the folder itself included. */
export function findRuns(dir: string, depth = 4): FoundRun[] {
	if (!existsSync(dir)) {
		return [];
	}
	if (isRun(dir)) {
		const info = readRunInfo(dir);
		return [{ dir, info: { ...info, size: sizeOfFound(dir, info) } }];
	}
	if (depth === 0) {
		return [];
	}
	return readdirSync(dir, { withFileTypes: true })
		.filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && !ASIDE.test(entry.name))
		.flatMap(entry => findRuns(path.join(dir, entry.name), depth - 1));
}

/**
 * The newest run of each part and size under `dir`: what a review or a share
 * page shows. Main part first, then the parts by name.
 */
export function latestRuns(dir: string): FoundRun[] {
	const latest = new Map<string, FoundRun>();
	// A try inside a demo folder is no run of the demo; a try folder shows its own.
	for (const run of findRuns(dir).filter(run => !run.info.try || run.dir === dir)) {
		const key = `${run.info.part ?? ''}|${run.info.size ?? 'laptop'}`;
		const held = latest.get(key);
		if (!held || (run.info.at ?? '') > (held.info.at ?? '')) {
			latest.set(key, run);
		}
	}
	return [...latest.values()].sort((a, b) => (a.info.part ?? '').localeCompare(b.info.part ?? ''));
}
