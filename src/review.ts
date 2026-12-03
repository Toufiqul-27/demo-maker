// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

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

import { gallery } from './gallery.ts';
import { type TabEntry, tabsPage } from './pages.ts';
import { buildReport, type StopOverrides, writeShare } from './report.ts';
import {
	failuresOf,
	type FoundRun,
	latestRuns,
	readOverrides,
	removeOwn,
	scriptOf,
	writeReplacing,
} from './run.ts';
import { readTimelineFile } from './timeline.ts';

/** A pair of screenshot folders for a review's gallery. */
export interface GallerySource {
	before: string;
	after: string;
	title?: string;
}

/** A page's path as a link from the folder of another page. */
const linkFrom = (folder: string, file: string) =>
	path.relative(folder, file).split(path.sep).map(encodeURIComponent).join('/');

/** A run's title: what the recorder kept, else the title in its timeline. */
function titleOf(run: FoundRun): string {
	if (run.info.title) {
		return run.info.title;
	}
	for (const side of ['after', 'demo', 'before']) {
		const file = path.join(run.dir, side, 'timeline.json');
		if (existsSync(file)) {
			return readTimelineFile(file).title;
		}
	}
	return path.basename(run.dir);
}

/** The page title: the main part's, else the first part's. */
const pageTitle = (entries: TabEntry[], fallback: string) =>
	entries.find(entry => entry.part === '')?.label ?? entries[0]?.label ?? fallback;

/**
 * Writes the internal review page of a demo, and returns it: a tab for each
 * part and each size, from the newest run of each, each tab the full report of
 * that run (clips, stills, comparisons, ARIA diffs and the verdict). It builds
 * each report again, so an edited stops.json shows. A gallery of screenshots
 * gets a tab of its own.
 */
export async function buildReview(options: {
	demoDir: string;
	/** The page; the default is `review.html` in the demo folder. */
	out?: string;
	galleries?: GallerySource[];
	title?: string;
	/** The stop overrides of a run; the default reads the stops.json beside its script. */
	overrides?: (runDir: string) => StopOverrides;
}): Promise<string> {
	const runs = latestRuns(options.demoDir);
	const galleries = options.galleries ?? [];
	if (!runs.length && !galleries.length) {
		throw new Error(`${options.demoDir} holds no run: record one first`);
	}
	const out = options.out ?? path.join(options.demoDir, 'review.html');
	const folder = path.dirname(out);
	mkdirSync(folder, { recursive: true });
	const entries: TabEntry[] = [];
	for (const run of runs) {
		const report = await buildReport({
			runDir: run.dir,
			overrides: options.overrides?.(run.dir) ?? readOverrides(undefined, scriptOf(run.dir)),
		});
		entries.push({
			part: run.info.part ?? '',
			label: titleOf(run),
			size: run.info.size ?? 'laptop',
			src: linkFrom(folder, report),
		});
	}
	for (const [i, source] of galleries.entries()) {
		// A colon is no part of a part name, so a gallery never takes a part's tab.
		const id = `:gallery-${i + 1}`;
		const page = await gallery({
			...source,
			out: path.join(folder, `${path.basename(out, '.html')}-gallery-${i + 1}`),
		});
		entries.push({
			part: id,
			label: source.title ?? (galleries.length > 1 ? `Screenshots ${i + 1}` : 'Screenshots'),
			size: '',
			src: linkFrom(folder, page),
		});
	}
	writeReplacing(out, tabsPage({ title: options.title ?? pageTitle(entries, 'Review'), entries }));
	return out;
}

/** What a share folder holds: a folder that holds other things is refused. */
const SHARE_MARK = '.demo-share';

/** Marks a share stage that this tool made, so a leftover one can go. */
const STAGE_MARK = '.demo-stage';

/** What share writes at the top of its folder: the page and a folder for each part. */
const SHARED = /^(?:index\.html|[a-z0-9]+(?:-[a-z0-9]+)*)$/;

/**
 * The names in a share folder's mark, or none. One read with no check before
 * it: the file could change between a check and the read. A name that share
 * does not write is refused: share deletes each name, and the mark could come
 * from someone else.
 */
function listIn(file: string): string[] {
	let names: string[];
	try {
		names = readFileSync(file, 'utf8').split('\n').filter(Boolean);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return [];
		}
		throw error;
	}
	const bad = names.filter(name => !SHARED.test(name));
	if (bad.length > 0) {
		throw new Error(`${file} names ${bad.join(', ')}, which share does not write`);
	}
	return names;
}

/**
 * Writes the public page of a demo into `out`, and returns it: the clips and
 * captions of the newest good run of each chosen part and size, a tab for
 * each. It has no stills, diffs, verdict, reasons, commits or internal names.
 * A run that failed is left out.
 */
export function buildShare(options: {
	demoDir: string;
	out: string;
	parts?: string[];
	sizes?: string[];
	title?: string;
}): { page: string; left: string[] } {
	const { demoDir, out } = options;
	if (existsSync(out) && readdirSync(out).length > 0 && !existsSync(path.join(out, SHARE_MARK))) {
		throw new Error(`${out} holds other files: pick an empty folder, or an earlier share folder`);
	}
	const chosen = latestRuns(demoDir).filter(
		run =>
			(!options.parts || options.parts.includes(run.info.part ?? '')) &&
			(!options.sizes || options.sizes.includes(run.info.size ?? 'laptop'))
	);
	const left = chosen.filter(run => failuresOf(run.dir).length > 0).map(run => run.dir);
	const runs = chosen.filter(run => !left.includes(run.dir));
	if (!runs.length) {
		throw new Error(`${demoDir} has no good run of the chosen parts and sizes`);
	}
	// Built beside the folder first: a failure leaves the last page as it was.
	const stage = `${out}.new`;
	// A stage that 0.4.1 left has no mark, but holds only what share writes.
	removeOwn(stage, STAGE_MARK, entries => entries.every(name => SHARED.test(name)));
	mkdirSync(stage, { recursive: true });
	writeFileSync(path.join(stage, STAGE_MARK), '');
	const entries = runs.map(run => {
		const part = run.info.part ?? '';
		const size = run.info.size ?? 'laptop';
		const folder = path.join(stage, part || 'main', size);
		// readRunInfo checked both names; this holds if a check is ever lost.
		if (path.relative(stage, folder).split(path.sep).includes('..')) {
			throw new Error(`${run.dir}: its part and size lead outside the share folder`);
		}
		const page = writeShare(run.dir, folder, readOverrides(undefined, scriptOf(run.dir)));
		return { part, label: titleOf(run), size, src: linkFrom(stage, page) };
	});
	writeFileSync(
		path.join(stage, 'index.html'),
		tabsPage({ title: options.title ?? pageTitle(entries, 'Demo'), entries, isPublic: true })
	);
	// Only what share wrote goes: a host's own files (CNAME, _headers) stay.
	mkdirSync(out, { recursive: true });
	const markFile = path.join(out, SHARE_MARK);
	const earlier = listIn(markFile);
	const written = readdirSync(stage).filter(name => name !== STAGE_MARK);
	for (const name of new Set([...earlier, ...written])) {
		rmSync(path.join(out, name), { recursive: true, force: true });
	}
	for (const name of written) {
		renameSync(path.join(stage, name), path.join(out, name));
	}
	rmSync(stage, { recursive: true, force: true });
	writeReplacing(markFile, `${written.join('\n')}\n`);
	return { page: path.join(out, 'index.html'), left };
}
