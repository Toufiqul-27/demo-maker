// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { createHash } from 'node:crypto';
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';

import { diffStills, diffText, type TextDiff } from './diff.ts';
import { readRgba, writeWebp } from './media.ts';
import { fileIn, readRunInfo, type RunInfo, writeReplacing, writeRunInfo } from './run.ts';
import {
	type Box,
	type FailEvent,
	readTimelineFile,
	type StopEvent,
	stopsOf,
	type Timeline,
	type TimelineEvent,
} from './timeline.ts';

/** Changes to stops after a run, keyed by stop name. No new recording is needed. */
export type StopOverrides = Record<
	string,
	Partial<Pick<StopEvent, 'wait' | 'pause' | 'caption' | 'reason'>>
>;

export type StopStatus =
	| 'single'
	| 'unchanged'
	| 'explained'
	| 'unexplained'
	| 'new'
	| 'removed'
	| 'unreached';

export interface StopRow {
	name: string;
	status: StopStatus;
	reason?: string;
	caption?: string;
	/** The side that failed before it reached this stop. */
	unreached?: string;
	before?: string;
	after?: string;
	diff?: { image?: string; changed: number; noise: number; note?: string };
	aria?: TextDiff;
}

export interface ReportSide {
	name: string;
	video: string;
	timeline: Timeline;
	failure?: FailEvent;
}

export interface Verdict {
	unchanged: number;
	explained: number;
	unexplained: number;
	added: number;
	removed: number;
	unreached: number;
}

export type { RunInfo } from './run.ts';

export interface ReportData {
	title: string;
	compare: boolean;
	realTime: boolean;
	sides: ReportSide[];
	rows: StopRow[];
	verdict?: Verdict;
	run: RunInfo;
	createdAt: string;
	/** The page for people outside the team: clips and captions only. */
	share?: boolean;
}

const readTimeline = (dir: string): Timeline | undefined => {
	const file = path.join(dir, 'timeline.json');
	return existsSync(file) ? readTimelineFile(file) : undefined;
};

/**
 * Only these fields: a stops.json is hand-edited, and a `name` or `still` in it
 * would become a file path.
 */
const OVERRIDABLE = ['wait', 'pause', 'caption', 'reason'] as const;

const applyOverrides = (timeline: Timeline, overrides: StopOverrides): Timeline => ({
	...timeline,
	events: timeline.events.map(event => {
		const override = event.type === 'stop' ? overrides[event.name] : undefined;
		// A hand-edited stops.json can hold anything; only an object changes a stop.
		if (event.type !== 'stop' || typeof override !== 'object' || override === null) {
			return event;
		}
		const picked = Object.fromEntries(
			OVERRIDABLE.filter(key => key in override).map(key => [key, override[key]])
		);
		return { ...event, ...picked };
	}),
});

/** The stops of both sides in one order: after's order, with before-only stops after their predecessor. */
export function stopOrder(before: string[], after: string[]): string[] {
	const order = [...after];
	let anchor = -1;
	for (const name of before) {
		const at = order.indexOf(name);
		if (at >= 0) {
			anchor = at;
			continue;
		}
		order.splice(anchor + 1, 0, name);
		anchor++;
	}
	return order;
}

export function verdictOf(rows: StopRow[]): Verdict {
	const count = (status: StopStatus) => rows.filter(row => row.status === status).length;
	return {
		unchanged: count('unchanged'),
		explained: count('explained'),
		unexplained: count('unexplained'),
		added: count('new'),
		removed: count('removed'),
		unreached: count('unreached'),
	};
}

export interface BuildOptions {
	/** The run folder, with one folder per side. */
	runDir: string;
	overrides?: StopOverrides;
	run?: RunInfo;
}

/**
 * The sides a run shows: before and after of a change, or the one clip of a
 * feature.
 */
function sideNamesOf(runDir: string): { names: string[]; compare: boolean } {
	const before = readTimeline(path.join(runDir, 'before'));
	const before2 = readTimeline(path.join(runDir, 'before2'));
	const after = readTimeline(path.join(runDir, 'after'));
	if (before && after) {
		return { names: ['before', 'after'], compare: true };
	}
	if (before || before2) {
		// Not a single clip of before: the after side of a comparison is missing.
		throw new Error(`${runDir} has a before side and no after/timeline.json: record after again`);
	}
	const only = ['after', 'demo'].find(name => readTimeline(path.join(runDir, name)));
	if (!only) {
		throw new Error(`${runDir} is not a run: it has no side with a timeline.json`);
	}
	return { names: [only], compare: false };
}

/**
 * Writes `<runDir>/report/index.html`, the internal report of one run: with
 * `before` and `after` sides a comparison, with one side a single clip. A
 * review builds it; the page for the public comes from `writeShare`.
 */
export async function buildReport(options: BuildOptions): Promise<string> {
	const { runDir, overrides = {} } = options;
	const before2 = readTimeline(path.join(runDir, 'before2'));
	const { names: sideNames, compare } = sideNamesOf(runDir);

	// A rebuilt report keeps the commits and label of the run that made it.
	if (options.run) {
		writeRunInfo(runDir, options.run);
	}
	const run: RunInfo = readRunInfo(runDir);
	const reportDir = path.join(runDir, 'report');
	// A symlinked report folder would send the deletes and writes below elsewhere.
	if (existsSync(reportDir) && lstatSync(reportDir).isSymbolicLink()) {
		throw new Error(`${reportDir} is a symlink: a report is written only inside its run`);
	}
	// A diff image of an older build would stay beside the new ones.
	rmSync(path.join(reportDir, 'diff'), { recursive: true, force: true });
	mkdirSync(path.join(reportDir, 'diff'), { recursive: true });

	const sides: ReportSide[] = sideNames.map(name => {
		const timeline = applyOverrides(readTimeline(path.join(runDir, name))!, overrides);
		const failure = timeline.events.find((event): event is FailEvent => event.type === 'fail');
		return { name, video: `../${name}/${timeline.video}`, timeline, failure };
	});

	const rows: StopRow[] = [];
	if (!compare) {
		const side = sides[0];
		for (const stop of stopsOf(side.timeline)) {
			rows.push({
				name: stop.name,
				status: 'single',
				caption: stop.caption,
				after: `../${side.name}/${stop.still}`,
			});
		}
	} else {
		const [b, a] = sides;
		const beforeStops = new Map(stopsOf(b.timeline).map(stop => [stop.name, stop]));
		const afterStops = new Map(stopsOf(a.timeline).map(stop => [stop.name, stop]));
		const noiseStops = new Map(before2 ? stopsOf(before2).map(stop => [stop.name, stop]) : []);
		for (const name of stopOrder([...beforeStops.keys()], [...afterStops.keys()])) {
			const was = beforeStops.get(name);
			const now = afterStops.get(name);
			const reason = now?.reason ?? was?.reason;
			const caption = now?.caption ?? was?.caption;
			if (!was || !now) {
				// A stop is new or removed only when the side without it ran to its end.
				const missing = was ? a : b;
				rows.push({
					name,
					status: missing.failure ? 'unreached' : was ? 'removed' : 'new',
					unreached: missing.failure ? missing.name : undefined,
					reason,
					caption,
					before: was && `../before/${was.still}`,
					after: now && `../after/${now.still}`,
				});
				continue;
			}
			const noise = noiseStops.get(name);
			const pixels = diffStills(
				await readRgba(fileIn(runDir, path.join('before', was.still))),
				await readRgba(fileIn(runDir, path.join('after', now.still))),
				noise ? await readRgba(fileIn(runDir, path.join('before2', noise.still))) : undefined
			);
			let image: string | undefined;
			if (pixels.overlay && pixels.changed > 0) {
				image = `diff/${name}.webp`;
				await writeWebp(path.join(reportDir, image), pixels.overlay);
			}
			const aria = diffText(
				readFileSync(fileIn(runDir, path.join('before', was.aria)), 'utf8'),
				readFileSync(fileIn(runDir, path.join('after', now.aria)), 'utf8'),
				1,
				noise ? readFileSync(fileIn(runDir, path.join('before2', noise.aria)), 'utf8') : undefined
			);
			const changed = pixels.changed > 0 || aria.added + aria.removed > 0;
			rows.push({
				name,
				status: !changed ? 'unchanged' : reason ? 'explained' : 'unexplained',
				reason,
				caption,
				before: `../before/${was.still}`,
				after: `../after/${now.still}`,
				diff: { image, changed: pixels.changed, noise: pixels.noise, note: pixels.note },
				aria,
			});
		}
	}

	const data: ReportData = {
		title: sides.at(-1)!.timeline.title,
		compare,
		realTime: sides.some(side => side.timeline.realTime),
		sides,
		rows,
		verdict: compare ? verdictOf(rows) : undefined,
		run,
		createdAt: new Date().toISOString(),
	};
	const file = path.join(reportDir, 'index.html');
	writeReplacing(file, reportHtml(data));
	return file;
}

const boxesOf = (boxes: Box[]): Box[] => boxes.map(({ x, y, w, h }) => ({ x, y, w, h }));

/**
 * An event as the share page holds it: only the fields that the player draws.
 * A failure, a reason, a still, a snapshot, a stop's own name and an unknown
 * event stay out, and so does a field that a later version adds until it is
 * named here.
 */
function publicEvent(event: TimelineEvent, alias: Map<string, string>): TimelineEvent | undefined {
	switch (event.type) {
		case 'cursor':
		case 'down':
		case 'up':
			return { type: event.type, t: event.t, x: event.x, y: event.y };
		case 'key':
			return { type: 'key', t: event.t, label: event.label };
		case 'idle':
			return { type: 'idle', t: event.t, until: event.until };
		case 'say':
			return {
				type: 'say',
				t: event.t,
				until: event.until,
				text: event.text,
				boxes: boxesOf(event.boxes),
				hold: event.hold,
			};
		case 'stop':
			return {
				type: 'stop',
				t: event.t,
				name: alias.get(event.name) ?? 's',
				wait: event.wait,
				pause: event.pause,
				caption: event.caption,
				boxes: boxesOf(event.boxes),
				still: '',
				aria: '',
			};
		default:
			return undefined;
	}
}

/**
 * Writes the page of one run for people outside the team: a folder with the
 * clips and a page that plays them with their captions. The stills, diffs,
 * ARIA snapshots, verdict, reasons, commits and errors stay out, and so do
 * stop names. Returns its page.
 */
export function writeShare(
	runDir: string,
	shareDir: string,
	overrides: StopOverrides = {}
): string {
	const { names, compare } = sideNamesOf(runDir);
	const timelines = names.map(name => ({
		name,
		timeline: applyOverrides(readTimeline(path.join(runDir, name))!, overrides),
	}));
	const stopsBy = timelines.map(
		({ timeline }) => new Map(stopsOf(timeline).map(stop => [stop.name, stop]))
	);
	const order = compare
		? stopOrder([...stopsBy[0].keys()], [...stopsBy[1].keys()])
		: [...stopsBy[0].keys()];
	const data = {
		title: timelines.at(-1)!.timeline.title,
		compare,
		realTime: timelines.some(({ timeline }) => timeline.realTime),
		sides: timelines,
		rows: order.map(name => ({
			name,
			caption: stopsBy.map(stops => stops.get(name)?.caption).findLast(Boolean),
		})),
		createdAt: new Date().toISOString(),
	};
	rmSync(shareDir, { recursive: true, force: true });
	mkdirSync(shareDir, { recursive: true });
	const alias = new Map(data.rows.map((row, i) => [row.name, `s${i + 1}`]));
	const sides = data.sides.map(side => {
		const video = `${side.name}.mp4`;
		const source = path.join(runDir, side.name, side.timeline.video ?? 'video.mp4');
		// A side that failed before its first frame has no clip; its failure is the news.
		if (existsSync(source)) {
			copyFileSync(fileIn(runDir, path.relative(runDir, source)), path.join(shareDir, video));
		}
		const events = side.timeline.events.flatMap(event => {
			const shared = publicEvent(event, alias);
			return shared ? [shared] : [];
		});
		// Only the fields the player needs: a new field of the timeline stays out
		// of the public page until it is named here.
		const { version, title, viewport, device, size, realTime, start, duration } = side.timeline;
		const timeline: Timeline = {
			version,
			title,
			side: side.name,
			baseUrl: '',
			viewport,
			device,
			size,
			realTime,
			start,
			duration,
			video,
			events,
		};
		return { name: side.name, video, timeline };
	});
	const share: ReportData = {
		title: data.title,
		compare: data.compare,
		realTime: data.realTime,
		sides,
		rows: data.rows.map(row => ({
			name: alias.get(row.name)!,
			status: 'single',
			caption: row.caption,
		})),
		run: {},
		createdAt: data.createdAt,
		share: true,
	};
	const page = path.join(shareDir, 'index.html');
	writeFileSync(page, reportHtml(share));
	return page;
}

const playerDir = path.join(import.meta.dirname, 'player');

export const escapeHtml = (text: string) =>
	text.replace(
		/[&<>"']/g,
		char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!
	);

export function reportHtml(data: ReportData): string {
	const css = readFileSync(path.join(playerDir, 'player.css'), 'utf8');
	const js = stripTypeScriptTypes(readFileSync(path.join(playerDir, 'player.ts'), 'utf8'));
	// `<` inside JSON would let a caption close the script element.
	const json = JSON.stringify(data).replace(/</g, '\\u003c');
	// The share page goes to people outside the team: if an escape ever fails,
	// no script but the player's own runs. The report page also loads
	// ../status.js, and a file:// page has no origin for 'self' to name.
	const csp = data.share
		? `<meta http-equiv="Content-Security-Policy" content="script-src 'sha256-${createHash('sha256').update(js).digest('base64')}'; object-src 'none'; base-uri 'none'; form-action 'none'">\n`
		: '';
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
${csp}<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(data.title)}</title>
<style>${css}</style>
</head>
<body>
<div id="app"></div>
<script id="demo-data" type="application/json">${json}</script>
${data.share ? '' : '<script src="../status.js"></script>\n'}<script type="module">${js}</script>
</body>
</html>
`;
}
