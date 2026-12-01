import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import type { Verdict } from './report.ts';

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
 * A folder name for a branch. `/` becomes `--`, so `feat/x` and `feat-x` keep
 * apart; the meta also names its branch, and a mismatch is refused.
 */
export const branchSlug = (branch: string) =>
	branch.replace(/\//g, '--').replace(/[^A-Za-z0-9._-]+/g, '-');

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
	asMerged?: boolean;
}

export interface DemoMeta {
	branch: string;
	runs: RunMeta[];
	merged?: { sha: string; tree: string; pr?: number; at: string };
}

export const demoDir = (home: string, branch: string) => path.join(home, branchSlug(branch));

export const runDir = (home: string, branch: string, key: string) =>
	path.join(demoDir(home, branch), 'runs', key);

function readMetaFile(dir: string): DemoMeta | undefined {
	const file = path.join(dir, 'meta.json');
	return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as DemoMeta) : undefined;
}

/** The demo of `branch`. A folder that holds the demo of another branch is not it. */
export function readMeta(home: string, branch: string): DemoMeta | undefined {
	const meta = readMetaFile(demoDir(home, branch));
	return meta?.branch === branch ? meta : undefined;
}

function writeMeta(home: string, meta: DemoMeta) {
	const dir = demoDir(home, meta.branch);
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, 'meta.json'), `${JSON.stringify(meta, null, '\t')}\n`);
}

/** Adds a run, or replaces the run with the same key. */
export function recordRun(home: string, branch: string, run: RunMeta): DemoMeta {
	const other = readMetaFile(demoDir(home, branch));
	if (other && other.branch !== branch) {
		throw new Error(`${demoDir(home, branch)} holds the demo of ${other.branch}`);
	}
	const meta = other ?? { branch, runs: [] };
	meta.runs = [...meta.runs.filter(other => other.key !== run.key), run];
	writeMeta(home, meta);
	return meta;
}

/**
 * Records the merge of the branch. A run whose trial tree equals the merge
 * tree showed exactly what merged.
 */
export function markMerged(
	home: string,
	branch: string,
	merge: { sha: string; tree: string; pr?: number }
): DemoMeta | undefined {
	const meta = readMeta(home, branch);
	if (!meta) {
		return undefined;
	}
	meta.merged = { ...merge, at: Temporal.Now.instant().toString() };
	meta.runs = meta.runs.map(run => ({ ...run, asMerged: run.tree === merge.tree }));
	writeMeta(home, meta);
	return meta;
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
			merged: run.asMerged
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
		writeFileSync(path.join(dir, 'status.js'), `window.DEMO_STATUS = ${json};\n`);
	}
}

const escapeHtml = (text: string) =>
	text.replace(
		/[&<>"]/g,
		char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!
	);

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

/** Lists every demo in the store, newest run first. */
export function writeIndex(home: string): string {
	mkdirSync(home, { recursive: true });
	const metas = readdirSync(home, { withFileTypes: true })
		.filter(entry => entry.isDirectory())
		.map(entry => readMetaFile(path.join(home, entry.name)))
		.filter((meta): meta is DemoMeta => Boolean(meta && meta.runs.length));
	const latest = (meta: DemoMeta) => meta.runs.reduce((a, b) => (a.at > b.at ? a : b));
	metas.sort((a, b) => (latest(a).at < latest(b).at ? 1 : -1));
	const rows = metas.map(meta => {
		const run = latest(meta);
		const slug = branchSlug(meta.branch);
		const state = meta.merged ? `Merged${meta.merged.pr ? ` #${meta.merged.pr}` : ''}` : 'Open';
		const older = meta.runs
			.filter(other => other !== run)
			.map(other => `<a href="${slug}/runs/${other.key}/report/index.html">${other.key}</a>`)
			.join(' ');
		return `<tr><td><a href="${slug}/runs/${run.key}/report/index.html">${escapeHtml(run.title)}</a></td>
<td><code>${escapeHtml(meta.branch)}</code></td><td>${state}</td><td>${escapeHtml(verdictText(run.verdict))}</td>
<td>${run.at.slice(0, 16).replace('T', ' ')}</td><td>${older}</td></tr>`;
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
	writeFileSync(file, html);
	return file;
}
