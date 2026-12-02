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
import { failuresOf, type FoundRun, latestRuns, readOverrides, scriptOf } from './run.ts';
import type { Timeline } from './timeline.ts';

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
			return (JSON.parse(readFileSync(file, 'utf8')) as Timeline).title;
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
	writeFileSync(out, tabsPage({ title: options.title ?? pageTitle(entries, 'Review'), entries }));
	return out;
}

/** What a share folder holds: a folder that holds other things is refused. */
const SHARE_MARK = '.demo-share';

/**
 * The names in a share folder's mark, or none. One read with no check before
 * it: the file could change between a check and the read.
 */
function listIn(file: string): string[] {
	try {
		return readFileSync(file, 'utf8').split('\n').filter(Boolean);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
			return [];
		}
		throw error;
	}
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
	rmSync(stage, { recursive: true, force: true });
	mkdirSync(stage, { recursive: true });
	const entries = runs.map(run => {
		const part = run.info.part ?? '';
		const size = run.info.size ?? 'laptop';
		const page = writeShare(
			run.dir,
			path.join(stage, part || 'main', size),
			readOverrides(undefined, scriptOf(run.dir))
		);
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
	const written = readdirSync(stage);
	for (const name of new Set([...earlier, ...written])) {
		rmSync(path.join(out, name), { recursive: true, force: true });
	}
	for (const name of written) {
		renameSync(path.join(stage, name), path.join(out, name));
	}
	rmSync(stage, { recursive: true, force: true });
	writeFileSync(markFile, `${written.join('\n')}\n`);
	return { page: path.join(out, 'index.html'), left };
}
