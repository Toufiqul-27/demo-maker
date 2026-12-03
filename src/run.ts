// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { randomUUID } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import path from 'node:path';

import type { StopOverrides } from './report.ts';
import { isSizeName, readTimelineFile } from './timeline.ts';

/** A part or side name: kebab-case, as it names a folder. */
export const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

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
	writeReplacing(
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

/**
 * Refuses a run.json whose part or size is not a name that a run gives: they
 * name the folders that review and share write. A run folder can come from
 * another branch or another person.
 */
export function checkRunInfo(info: RunInfo, file: string): RunInfo {
	const bad = (what: string) => new Error(`${file}: ${what}, which a run does not write`);
	if (typeof info !== 'object' || info === null || Array.isArray(info)) {
		throw bad('not a run info');
	}
	if (
		info.part !== undefined &&
		info.part !== '' &&
		!(typeof info.part === 'string' && NAME.test(info.part))
	) {
		throw bad(`the part ${JSON.stringify(info.part)}`);
	}
	if (info.size !== undefined && !isSizeName(info.size)) {
		throw bad(`the size ${JSON.stringify(info.size)}`);
	}
	for (const key of ['title', 'label', 'at'] as const) {
		if (info[key] !== undefined && typeof info[key] !== 'string') {
			throw bad(`a ${key} that is not text`);
		}
	}
	if (info.try !== undefined && typeof info.try !== 'boolean') {
		throw bad('a try that is not true or false');
	}
	if (
		info.commits !== undefined &&
		(typeof info.commits !== 'object' ||
			info.commits === null ||
			Object.values(info.commits).some(sha => typeof sha !== 'string'))
	) {
		throw bad('commits that are not text');
	}
	return info;
}

export function readRunInfo(runDir: string): RunInfo {
	const file = path.join(runDir, 'run.json');
	return existsSync(file)
		? checkRunInfo(JSON.parse(readFileSync(file, 'utf8')) as RunInfo, file)
		: {};
}

/**
 * The real path of a file of a run, refused when it resolves outside the run,
 * as a symlink or a `..` can make it: a review reads it into a page, and a
 * share copies it to the public. The real path is returned, so a link swapped
 * in after the check is not followed.
 */
export function fileIn(runDir: string, relative: string): string {
	const root = realpathSync(runDir);
	const file = path.resolve(runDir, relative);
	const real = realpathSync(file);
	if (!real.startsWith(`${root}${path.sep}`)) {
		throw new Error(`${file} is outside its run ${runDir}`);
	}
	return real;
}

/**
 * Writes a file by a rename over it. A symlink in its place, which a folder
 * from someone else can hold, is replaced, never written through.
 */
export function writeReplacing(file: string, data: string) {
	const temp = path.join(
		path.dirname(file),
		`.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`
	);
	writeFileSync(temp, data, { flag: 'wx' });
	renameSync(temp, file);
}

/**
 * Removes a folder that this tool put beside a run or a page, and refuses one
 * that it did not make: such a folder holds `mark`, or nothing. A folder of
 * the user's own, named like a stage, stays.
 */
export function removeOwn(dir: string, mark: string, isOwn?: (entries: string[]) => boolean) {
	if (checkOwn(dir, mark, isOwn)) {
		rmSync(dir, { recursive: true, force: true });
	}
}

/**
 * Whether `dir` is there; refuses it when it is there and this tool did not
 * make it. `isOwn` knows a folder that an older version left with no mark.
 */
function checkOwn(dir: string, mark: string, isOwn?: (entries: string[]) => boolean): boolean {
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return false;
		}
		throw error;
	}
	if (entries.length > 0 && !entries.includes(mark) && !isOwn?.(entries)) {
		throw new Error(`${dir} is in the way, and demo-maker did not make it: move it or delete it`);
	}
	return true;
}

/** Adds to the run's info. */
export function writeRunInfo(runDir: string, info: RunInfo) {
	writeReplacing(
		path.join(runDir, 'run.json'),
		JSON.stringify({ ...readRunInfo(runDir), ...info })
	);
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
		const timeline = readTimelineFile(file);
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
		removeOwn(`${runDir}.failed`, 'source.json');
	}
	const old = `${target}.old`;
	removeOwn(old, 'source.json');
	// The run folder was checked before the run; a `.failed` beside it was not.
	if (target !== runDir) {
		checkOwn(target, 'source.json');
	}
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
			const timeline = readTimelineFile(file);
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
