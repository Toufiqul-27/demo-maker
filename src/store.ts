// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { createHash, randomUUID } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { homedir, hostname } from 'node:os';
import path from 'node:path';

import { escapeHtml, type Verdict } from './report.ts';

/**
 * The store keeps demos outside any repository:
 *
 *   <home>/index.html                       every demo, newest first
 *   <home>/<branch-slug>/demo.ts            the script, stops.json beside it
 *   <home>/<branch-slug>/meta.json          branch, runs, merge
 *   <home>/<branch-slug>/runs/<key>/        before/ before2/ after/ report/ status.js
 */
export const demoHome = (env: NodeJS.ProcessEnv = process.env) =>
	env.DEMO_HOME ?? path.join(homedir(), 'demos');

/**
 * Segments of letters, digits, `.` and `_`, joined by single `-`, separated by
 * `/`. For these names `/` -> `--` can be undone, so two of them never share a
 * slug.
 */
const PLAIN_BRANCH =
	/^(?=.{1,100}$)[A-Za-z0-9._]+(?:-[A-Za-z0-9._]+)*(?:\/[A-Za-z0-9._]+(?:-[A-Za-z0-9._]+)*)*$/;

const legacySlug = (branch: string) =>
	branch.replace(/\//g, '--').replace(/[^A-Za-z0-9._-]+/g, '-');

/** A plain slug never holds `---`, so a hashed slug never equals a plain one. */
const hashedSlug = (branch: string) =>
	`${(legacySlug(branch) || 'branch').slice(0, 80)}---${createHash('sha256').update(branch).digest('hex').slice(0, 10)}`;

/** A folder name made only of dots would name the store home or its parent. */
const isPlain = (branch: string) => PLAIN_BRANCH.test(branch) && !/^\.+$/.test(branch);

/**
 * A folder name for a branch. A plain name maps `/` to `--` (`feat/x` ->
 * `feat--x`); any other name gets a hash of the full name, so `feat--x` and
 * `feat/x` keep apart.
 */
export const branchSlug = (branch: string) =>
	isPlain(branch) ? legacySlug(branch) : hashedSlug(branch);

export const runKey = (main: string, branch: string) => `${main.slice(0, 7)}-${branch.slice(0, 7)}`;

export interface RunMeta {
	key: string;
	main: string;
	branch: string;
	after: string;
	tree: string;
	trial: boolean;
	/** Made with explicit commits, such as a demo of merged work: there is no branch to go stale. */
	explicit?: boolean;
	/** ISO instant. */
	at: string;
	title: string;
	verdict?: Verdict;
	/**
	 * @deprecated Older stores hold it. A run recorded after the merge has none,
	 * so `statusOf` compares `tree` with the merge tree.
	 */
	asMerged?: boolean;
}

export interface DemoMeta {
	branch: string;
	runs: RunMeta[];
	merged?: { sha: string; tree: string; pr?: number; at: string };
}

function readMetaFile(dir: string): DemoMeta | undefined {
	const file = path.join(dir, 'meta.json');
	if (!existsSync(file)) {
		return undefined;
	}
	const meta = JSON.parse(readFileSync(file, 'utf8')) as DemoMeta;
	if (typeof meta?.branch !== 'string' || !Array.isArray(meta.runs)) {
		throw new Error(`${file} is not the meta of a demo`);
	}
	// The meta can come from another person's store: what names a folder or
	// goes into the index is checked.
	for (const run of meta.runs) {
		checkRun(run, file);
		// A script need not have a title.
		run.title ??= '';
	}
	if (meta.merged?.pr !== undefined && !Number.isInteger(meta.merged.pr)) {
		throw new Error(`${file}: the merged pull request is not a number`);
	}
	return meta;
}

/** The branch whose demo the folder holds; undefined when none or unreadable. */
function ownerOf(dir: string): string | undefined {
	try {
		return readMetaFile(dir)?.branch;
	} catch {
		return undefined;
	}
}

/**
 * The folder of the demo of `branch`. The folder of an older store (whose
 * slugs could collide) stays in use while it holds the branch. A plain slug
 * that holds another branch gives way to the hashed slug.
 */
export function demoDir(home: string, branch: string): string {
	const preferred = path.join(home, branchSlug(branch));
	const legacy = legacySlug(branch);
	const candidates = [
		preferred,
		path.join(home, hashedSlug(branch)),
		...(legacy && !/^\.+$/.test(legacy) ? [path.join(home, legacy)] : []),
	];
	const owned = candidates.find(dir => ownerOf(dir) === branch);
	if (owned) {
		return owned;
	}
	const owner = ownerOf(preferred);
	return owner === undefined || owner === branch ? preferred : candidates[1];
}

/** A run key names a folder: one plain segment, never `.` or `..`. */
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function checkKey(key: unknown, where: string): string {
	if (typeof key !== 'string' || !KEY.test(key)) {
		throw new Error(`${where}: the run key ${JSON.stringify(key)} is not a folder name`);
	}
	return key;
}

/** What names a folder or goes into the index: checked before a write and after a read. */
function checkRun(run: RunMeta, where: string) {
	checkKey(run?.key, where);
	if (typeof run.at !== 'string') {
		throw new Error(`${where}: run ${run.key} has no time`);
	}
	if (run.title !== undefined && typeof run.title !== 'string') {
		throw new Error(`${where}: the title of run ${run.key} is not text`);
	}
}

export const runDir = (home: string, branch: string, key: string) =>
	path.join(demoDir(home, branch), 'runs', checkKey(key, branch));

/** A reader sees the old file or the new one, never a part of one. */
function writeAtomic(file: string, data: string) {
	const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temp, data);
		renameSync(temp, file);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}

/** The critical section is one small read and write; a lock this old has a hung or reused holder. */
const LOCK_STALE_MS = 30_000;

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException).code;

function isAlive(pid: number) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return errorCode(error) === 'EPERM';
	}
}

function readLock(file: string) {
	try {
		return { text: readFileSync(file, 'utf8'), age: Date.now() - statSync(file).mtimeMs };
	} catch (error) {
		if (errorCode(error) === 'ENOENT') {
			return undefined;
		}
		throw error;
	}
}

/**
 * The lock names its host and pid. A crashed holder leaves the file: a holder
 * on this host that is gone, or a lock older than LOCK_STALE_MS, is taken over.
 * An empty file is a holder between create and write, so only its age counts.
 */
function isStale({ text, age }: { text: string; age: number }) {
	const [host, pid] = text.split(' ');
	return age > LOCK_STALE_MS || (host === hostname() && Number(pid) > 0 && !isAlive(Number(pid)));
}

/** Runs `body` while this process holds the lock of the demo folder. */
function withLock<T>(dir: string, body: () => T): T {
	const file = path.join(dir, 'meta.json.lock');
	const token = `${hostname()} ${process.pid} ${randomUUID()}`;
	for (;;) {
		try {
			writeFileSync(file, token, { flag: 'wx' });
			break;
		} catch (error) {
			if (errorCode(error) !== 'EEXIST') {
				throw error;
			}
		}
		const held = readLock(file);
		if (held && isStale(held)) {
			// Two waiters can judge the same lock stale. Reading the token again
			// right before the delete keeps the second one from deleting the new
			// lock of the first, except in a window of a few microseconds.
			if (readLock(file)?.text === held.text) {
				rmSync(file, { force: true });
			}
			continue;
		}
		if (held) {
			sleep(5 + Math.random() * 20);
		}
	}
	try {
		return body();
	} finally {
		// A holder whose lock was taken over as stale must not delete the new one.
		if (readLock(file)?.text === token) {
			unlinkSync(file);
		}
	}
}

/** The demo of `branch`. A folder that holds the demo of another branch is not it. */
export function readMeta(home: string, branch: string): DemoMeta | undefined {
	const meta = readMetaFile(demoDir(home, branch));
	return meta?.branch === branch ? meta : undefined;
}

const writeMeta = (dir: string, meta: DemoMeta) =>
	writeAtomic(path.join(dir, 'meta.json'), `${JSON.stringify(meta, null, '\t')}\n`);

/** Adds a run, or replaces the run with the same key. Safe to call from several processes at once. */
export function recordRun(home: string, branch: string, run: RunMeta): DemoMeta {
	const dir = demoDir(home, branch);
	mkdirSync(dir, { recursive: true });
	return withLock(dir, () => {
		const other = readMetaFile(dir);
		if (other && other.branch !== branch) {
			throw new Error(`${dir} holds the demo of ${other.branch}`);
		}
		checkRun(run, branch);
		const meta = other ?? { branch, runs: [] };
		meta.runs = [...meta.runs.filter(other => other.key !== run.key), run];
		writeMeta(dir, meta);
		return meta;
	});
}

/**
 * Records the merge of the branch. A run whose tree equals the merge tree
 * showed exactly what merged.
 */
export function markMerged(
	home: string,
	branch: string,
	merge: { sha: string; tree: string; pr?: number }
): DemoMeta | undefined {
	const dir = demoDir(home, branch);
	if (!readMeta(home, branch)) {
		return undefined;
	}
	return withLock(dir, () => {
		const meta = readMetaFile(dir);
		if (meta?.branch !== branch) {
			return undefined;
		}
		meta.merged = { ...merge, at: new Date().toISOString() };
		writeMeta(dir, meta);
		return meta;
	});
}

export interface RunStatus {
	stale?: string[];
	merged?: string;
}

export function statusOf(
	meta: DemoMeta,
	run: RunMeta,
	current?: { main?: string; branch?: string }
): RunStatus {
	if (meta.merged) {
		const pr = meta.merged.pr ? ` (#${meta.merged.pr})` : '';
		return {
			merged:
				run.tree === meta.merged.tree
					? `Merged${pr} as shown: the merge has the tree of this run.`
					: `Merged${pr} in ${meta.merged.sha.slice(0, 7)}; main moved after this run.`,
		};
	}
	if (run.explicit) {
		return {};
	}
	const stale: string[] = [];
	if (current?.main && current.main !== run.main) {
		stale.push('main');
	}
	if (current?.branch && current.branch !== run.branch) {
		stale.push('the branch');
	}
	return stale.length ? { stale } : {};
}

/** Writes the status that each report of the branch reads at open. */
export function writeStatus(
	home: string,
	branch: string,
	current?: { main?: string; branch?: string }
) {
	const meta = readMeta(home, branch);
	if (!meta) {
		return;
	}
	for (const run of meta.runs) {
		const dir = runDir(home, branch, run.key);
		if (!existsSync(dir)) {
			continue;
		}
		const json = JSON.stringify(statusOf(meta, run, current)).replace(/</g, '\\u003c');
		writeAtomic(path.join(dir, 'status.js'), `window.DEMO_STATUS = ${json};\n`);
	}
}

const verdictText = (verdict?: Verdict) =>
	verdict
		? [
				`${verdict.unchanged} unchanged`,
				`${verdict.explained} explained`,
				`${verdict.unexplained} no reason`,
				verdict.added ? `${verdict.added} new` : '',
				verdict.removed ? `${verdict.removed} removed` : '',
				verdict.unreached ? `${verdict.unreached} not reached` : '',
			]
				.filter(Boolean)
				.join(', ')
		: 'Single clip';

/** A folder whose meta does not parse is left out, so one bad file hides no other demo. */
function readListed(home: string, folder: string): DemoMeta | undefined {
	try {
		return readMetaFile(path.join(home, folder));
	} catch (error) {
		console.warn(`demo-maker: skipped ${folder}: ${(error as Error).message}`);
		return undefined;
	}
}

/** Lists every demo in the store, newest run first. */
export function writeIndex(home: string): string {
	mkdirSync(home, { recursive: true });
	const demos = readdirSync(home, { withFileTypes: true })
		.filter(entry => entry.isDirectory())
		.map(entry => ({ folder: entry.name, meta: readListed(home, entry.name) }))
		.filter((demo): demo is { folder: string; meta: DemoMeta } => Boolean(demo.meta?.runs.length));
	const latest = (meta: DemoMeta) => meta.runs.reduce((a, b) => (a.at > b.at ? a : b));
	demos.sort((a, b) => (latest(a.meta).at < latest(b.meta).at ? 1 : -1));
	const rows = demos.map(({ folder, meta }) => {
		const run = latest(meta);
		const href = (key: string) => escapeHtml(`${folder}/runs/${key}/report/index.html`);
		const state = escapeHtml(
			meta.merged ? `Merged${meta.merged.pr ? ` #${meta.merged.pr}` : ''}` : 'Open'
		);
		const older = meta.runs
			.filter(other => other !== run)
			.map(other => `<a href="${href(other.key)}">${escapeHtml(other.key)}</a>`)
			.join(' ');
		return `<tr><td><a href="${href(run.key)}">${escapeHtml(run.title)}</a></td>
<td><code>${escapeHtml(meta.branch)}</code></td><td>${state}</td><td>${escapeHtml(verdictText(run.verdict))}</td>
<td>${escapeHtml(run.at.slice(0, 16).replace('T', ' '))}</td><td>${older}</td></tr>`;
	});
	const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Demos</title>
<style>
body { margin: 0; padding: 24px; background: #0e1014; color: #e7e9ee; font: 14px/1.45 system-ui, sans-serif; }
h1 { margin: 0 0 16px; font-size: 20px; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 8px 10px; border-bottom: 1px solid #2a2f3a; text-align: left; vertical-align: top; }
th { color: #9aa1ad; font-size: 12px; font-weight: 600; }
a { color: #8fb4ff; }
code { font-size: 12px; }
</style></head><body>
<h1>Demos</h1>
<table><thead><tr><th>Demo</th><th>Branch</th><th>State</th><th>Verdict</th><th>Last run (UTC)</th><th>Older runs</th></tr></thead>
<tbody>${rows.join('\n')}</tbody></table>
</body></html>
`;
	const file = path.join(home, 'index.html');
	writeAtomic(file, html);
	return file;
}
