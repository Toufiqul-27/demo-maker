// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

// The report page inlines this file after Node strips its types. It has no
// imports: the page must open from disk, with no server and no bundler.

interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}
interface Event {
	type: string;
	t: number;
	x?: number;
	y?: number;
	until?: number;
	label?: string;
	name?: string;
	wait?: number;
	pause?: boolean;
	caption?: string;
	boxes?: Box[];
	message?: string;
	text?: string;
	hold?: number;
}
interface Timeline {
	title: string;
	side: string;
	viewport: { width: number; height: number };
	/** `phone`: a touch screen, drawn with a finger dot in place of the pointer. */
	device?: string;
	duration: number;
	events: Event[];
}
interface Side {
	name: string;
	video: string;
	timeline: Timeline;
	failure?: Event;
}
interface Row {
	name: string;
	status: string;
	reason?: string;
	caption?: string;
	unreached?: string;
	before?: string;
	after?: string;
	diff?: { image?: string; changed: number; noise: number; note?: string };
	aria?: {
		added: number;
		removed: number;
		noise: number;
		lines: ({ kind: string; text: string; noise?: boolean } | null)[];
	};
}
interface Data {
	title: string;
	compare: boolean;
	realTime: boolean;
	sides: Side[];
	rows: Row[];
	verdict?: {
		unchanged: number;
		explained: number;
		unexplained: number;
		added: number;
		removed: number;
		unreached: number;
	};
	run: { commits?: Record<string, string>; label?: string };
	createdAt: string;
	share?: boolean;
}
interface Status {
	stale?: string[];
	merged?: string;
}

const data: Data = JSON.parse(document.getElementById('demo-data')!.textContent!);
const status: Status = (window as unknown as { DEMO_STATUS?: Status }).DEMO_STATUS ?? {};

const h = <K extends keyof HTMLElementTagNameMap>(
	tag: K,
	props: Record<string, string> = {},
	...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] => {
	const element = document.createElement(tag);
	for (const [key, value] of Object.entries(props)) {
		if (key === 'text') {
			element.textContent = value;
		} else {
			element.setAttribute(key, value);
		}
	}
	for (const child of children) {
		if (child) {
			element.append(child);
		}
	}
	return element;
};

// The report is internal tooling with one locale; it has no i18n layer.
const LOCALE = 'en-US';

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

const STATUS_LABEL: Record<string, string> = {
	single: 'Stop',
	unchanged: 'Unchanged',
	explained: 'Changed, explained',
	unexplained: 'Changed, no reason',
	new: 'New',
	removed: 'Removed',
	unreached: 'Not reached',
};

// ---------------------------------------------------------------- lanes

interface Lane {
	side: Side;
	video: HTMLVideoElement;
	canvas: HTMLCanvasElement;
	caption: HTMLElement;
	captionText: HTMLElement;
	/** "Press Space to continue", in the frame, at a pause stop. */
	captionHint: HTMLElement;
	/** Shown while this side waits at a stop for the other side. */
	waiting: HTMLElement;
	badges: HTMLElement;
	skipped: HTMLElement;
	/** Shown while the other lane holds a stop that this lane does not have. */
	absent: HTMLElement;
	stops: Map<string, Event>;
	cursor: Event[];
	presses: Event[];
	keys: Event[];
	idles: Event[];
	/** Action captions, in time order. */
	says: Event[];
	/** The next action caption to hold at. */
	sayIndex: number;
	/** The action caption the lane holds at, and the milliseconds left to read it. */
	saying?: Event;
	sayLeft: number;
	/** The idle span the lane plays through fast, so its badge shows once. */
	inIdle?: Event;
	/** The last media time seen, and when it last moved: a watchdog for a stalled video. */
	lastT: number;
	/**
	 * A smooth media clock for drawing. Firefox moves currentTime about every
	 * 40 ms, and a cursor drawn from it moves in steps. This runs on between
	 * updates, at most 60 ms ahead, and never back.
	 */
	clockCT: number;
	clockAt: number;
	clockRate: number;
	view: number;
	lastMove: number;
	/** Milliseconds the lane plays to before it holds. */
	target: number;
	arrived: boolean;
	skippedTimer?: number;
	/** When this lane began to wait for the other, for the live region. */
	waitingSince?: number;
}

const order: string[] = [];
for (const row of data.rows) {
	order.push(row.name);
}

const sideLabel = (name: string) =>
	name === 'before' ? 'Before' : name === 'after' ? 'After' : name;

const lanes: Lane[] = data.sides.map(side => {
	const captionText = h('span', { class: 'caption-text' });
	const captionHint = h(
		'span',
		{ class: 'hint', hidden: '' },
		h('span', { class: 'keys', text: 'Press Space to continue' }),
		h('span', { class: 'touch', text: 'Tap play to continue' })
	);
	const other = data.sides.find(candidate => candidate !== side);
	const events = side.timeline.events;
	const video = h('video', {
		muted: '',
		playsinline: '',
		preload: 'auto',
		src: side.video,
		'aria-label': data.compare ? `${sideLabel(side.name)} clip` : 'Clip',
		'aria-describedby': 'transcript-title',
	});
	video.muted = true;
	const lane: Lane = {
		side,
		video,
		canvas: h('canvas', { class: 'overlay' }),
		caption: h('div', { class: 'caption', hidden: '' }, captionText, captionHint),
		captionText,
		captionHint,
		waiting: h(
			'div',
			{ class: 'waiting', hidden: '' },
			`Waiting for ${sideLabel(other?.name ?? '').toLowerCase()}`
		),
		badges: h('div', { class: 'badges' }),
		skipped: h('div', { class: 'skipped', hidden: '' }),
		absent: h('div', { class: 'absent', hidden: '' }, data.share ? 'New' : `Not in ${side.name}`),
		stops: new Map(events.filter(e => e.type === 'stop').map(e => [e.name!, e])),
		cursor: events.filter(e => e.type === 'cursor'),
		presses: events.filter(e => e.type === 'down'),
		keys: events.filter(e => e.type === 'key'),
		idles: events.filter(e => e.type === 'idle'),
		says: events.filter(e => e.type === 'say'),
		lastT: -1,
		clockCT: 0,
		clockAt: 0,
		clockRate: 1,
		view: 0,
		lastMove: 0,
		sayIndex: 0,
		sayLeft: 0,
		target: 0,
		arrived: true,
	};
	return lane;
});

function timeOf(lane: Lane, at: number): number {
	// A lane without this stop stays at its last stop before it.
	for (let i = at; i >= 0; i--) {
		const stop = lane.stops.get(order[i]);
		if (stop) {
			return stop.t;
		}
	}
	return 0;
}

// ---------------------------------------------------------------- layout

const app = document.getElementById('app')!;
const verdict = data.verdict;
const header = h(
	'header',
	{ class: 'top' },
	h(
		'div',
		{ class: 'title-block' },
		h('h1', { text: data.title }),
		data.share ? null : h('p', { class: 'sub', text: runLabel() })
	),
	verdict &&
		h(
			'ul',
			{ class: 'verdict', 'aria-label': 'Verdict' },
			chip('unchanged', verdict.unchanged, 'unchanged'),
			chip('explained', verdict.explained, 'explained'),
			chip('unexplained', verdict.unexplained, 'no reason'),
			verdict.added > 0 && chip('new', verdict.added, 'new'),
			verdict.removed > 0 && chip('removed', verdict.removed, 'removed'),
			verdict.unreached > 0 && chip('unreached', verdict.unreached, 'not reached')
		)
);

/** A count links to its first stop; a zero count has no stop to link to. */
function chip(kind: string, count: number, label: string) {
	const text = `${count} ${label}`;
	const first = data.rows.find(row => row.status === kind);
	return h(
		'li',
		{ class: `chip ${kind}` },
		count > 0 && first ? h('a', { href: `#stop-${first.name}`, text }) : h('span', { text })
	);
}

function runLabel() {
	const parts: string[] = [];
	if (data.run.label) {
		parts.push(data.run.label);
	}
	for (const [name, sha] of Object.entries(data.run.commits ?? {})) {
		parts.push(`${name} ${sha.slice(0, 7)}`);
	}
	parts.push(
		new Date(data.createdAt).toLocaleString(LOCALE, {
			dateStyle: 'medium',
			timeStyle: 'short',
		})
	);
	return parts.join(' · ');
}

const notices = h('div', { class: 'notices' });
if (status.stale?.length) {
	notices.append(
		h('p', {
			class: 'notice warn',
			text: `Stale: ${status.stale.join(' and ')} moved after this run.`,
		})
	);
}
if (status.merged) {
	notices.append(h('p', { class: 'notice ok', text: status.merged }));
}
for (const lane of lanes) {
	if (lane.side.failure) {
		notices.append(
			h('p', {
				class: 'notice warn',
				text: `The ${lane.side.name} run stopped: ${lane.side.failure.message}`,
			})
		);
	}
}

const stage = h('section', {
	class: `stage ${data.compare ? 'compare' : 'single'}`,
	'aria-label': 'Clips',
});
for (const lane of lanes) {
	const { width, height } = lane.side.timeline.viewport;
	const frame = h(
		'div',
		{ class: 'frame', style: `aspect-ratio: ${width} / ${height}; --r: ${width / height}` },
		lane.video,
		lane.canvas,
		lane.caption,
		lane.badges,
		lane.skipped,
		lane.waiting,
		lane.absent
	);
	stage.append(
		h(
			'figure',
			{ class: 'lane' },
			data.compare
				? h('figcaption', { text: lane.side.name === 'before' ? 'Before' : 'After' })
				: null,
			frame
		)
	);
}

const playButton = h('button', { type: 'button', class: 'play', 'aria-label': 'Play' });
const prevButton = h('button', {
	type: 'button',
	class: 'step',
	'aria-label': 'Previous stop',
	text: '‹',
});
const nextButton = h('button', {
	type: 'button',
	class: 'step',
	'aria-label': 'Next stop',
	text: '›',
});
const realInput = h('input', { type: 'checkbox', id: 'real-time' });
realInput.checked = data.realTime;
/** Slower speeds first: a viewer who needs more time is the common case. */
const SPEEDS = [0.5, 0.75, 1, 1.5, 2];
let speed = 1;
const speedSelect = h(
	'select',
	{ class: 'speed', 'aria-label': 'Speed' },
	...SPEEDS.map(value => h('option', { value: String(value), text: `${value}×` }))
);
speedSelect.value = '1';
const fullButton = h('button', {
	type: 'button',
	class: 'fullscreen',
	'aria-label': 'Full screen',
});
fullButton.hidden = !document.fullscreenEnabled;
// The timeline: one segment for each step, as wide as the step plays, with a
// playhead that moves through the travel and through the hold. The share page
// names no stop, because a stop name is internal: it numbers the steps.
const playhead = h('span', { class: 'playhead', 'aria-hidden': 'true' });
const stopList = h('ol', { class: 'timeline', 'aria-label': 'Steps' });
// Each step keeps a width a finger can hit. With many steps the track is wider
// than its box and scrolls there, never the page.
const timelineTrack = h(
	'div',
	{
		class: 'timeline-track',
		style: `--steps: ${order.length}; --digits: ${String(order.length).length}`,
	},
	stopList,
	playhead
);
const timelineBox = h('div', { class: 'timeline-box' }, timelineTrack);
const stopButtons = order.map((name, index) => {
	const row = data.rows[index];
	const step = index + 1;
	const label = data.share ? String(step) : name;
	const tip = row.caption
		? `${step}. ${row.caption}`
		: data.share
			? `Step ${step}`
			: `${step}. ${name}`;
	const button = h(
		'button',
		{
			type: 'button',
			class: `segment ${row.status}`,
			'data-tip': tip,
			// The name starts with the visible number, so speech input finds the button.
			'aria-label': data.share ? tip : name,
		},
		h('span', { class: 'segment-label', text: label })
	);
	button.addEventListener('click', () => jumpTo(index));
	stopList.append(h('li', { class: 'segment-item' }, button));
	return button;
});
const transport = h(
	'div',
	{ class: 'transport' },
	prevButton,
	playButton,
	nextButton,
	timelineBox,
	speedSelect,
	fullButton
);

// One tip for all steps, in the bar: a tip inside the timeline box would be
// clipped by the box's scroll.
const tip = h('div', { class: 'tip', 'aria-hidden': 'true', hidden: '' });
transport.append(tip);
function showTip(button: HTMLElement) {
	tip.textContent = button.dataset.tip ?? '';
	tip.hidden = false;
	const bar = transport.getBoundingClientRect();
	const box = button.getBoundingClientRect();
	const center = box.left + box.width / 2 - bar.left;
	const left = Math.max(0, Math.min(bar.width - tip.offsetWidth, center - tip.offsetWidth / 2));
	tip.style.left = `${left}px`;
	tip.style.bottom = `${bar.bottom - box.top + 6}px`;
}
const hideTip = () => {
	tip.hidden = true;
};
for (const button of stopButtons) {
	button.addEventListener('pointerenter', event => {
		if (event.pointerType === 'mouse') {
			showTip(button);
		}
	});
	button.addEventListener('pointerleave', hideTip);
	button.addEventListener('focus', () => {
		if (button.matches(':focus-visible')) {
			showTip(button);
		}
	});
	button.addEventListener('blur', () => {
		if (!button.matches(':hover')) {
			hideTip();
		}
	});
}
timelineBox.addEventListener('scroll', hideTip, { passive: true });

// "Real time" sits in the bar where the bar has room. On a phone it would take
// a row of the bar for itself.
const options = h('div', { class: 'options' });
const realLabel = data.share
	? null
	: h('label', { class: 'real-time', for: 'real-time' }, realInput, ' Real time');
const narrow = matchMedia('(max-width: 639px)');
function placeRealTime() {
	if (realLabel) {
		(narrow.matches ? options : transport).append(realLabel);
	}
}
placeRealTime();
narrow.addEventListener('change', placeRealTime);

// One live region for the page, so the two sides of a comparison do not say
// the same caption twice.
const live = h('div', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
/** Keys of what was said since the last jump, so each caption is said once. */
const spoken = new Set<string>();
let speech: string[] = [];
function speak(key: string, text: string) {
	if (!spoken.has(key)) {
		spoken.add(key);
		speech.push(text);
	}
}
function flushSpeech() {
	if (speech.length > 0) {
		const text = speech.map(line => (/[.!?]$/.test(line) ? line : `${line}.`)).join(' ');
		// A new node is announced even when its text repeats the last one.
		live.replaceChildren(h('p', { text }));
		speech = [];
	}
}
const touchScreen = matchMedia('(hover: none) and (pointer: coarse)');
const continueHint = () =>
	touchScreen.matches ? 'Tap play to continue' : 'Press Space to continue';

const rowsSection = data.share
	? null
	: h('section', { class: 'rows', 'aria-label': 'Stops in detail' }, ...data.rows.map(rowView));

// Full screen shows the clips and their controls, not the rows below. The
// player takes focus on a click, so its keys work from there.
const playerBox = h(
	'div',
	{ class: `player ${data.compare ? 'compare' : 'single'}`, tabindex: '-1' },
	stage,
	transport,
	options,
	live
);
app.append(header, h('main', {}, notices, playerBox, transcriptView(), rowsSection));

/** The text of the clips: every action caption and stop caption, step by step. */
function transcriptView() {
	const list = h('ol', { class: 'transcript' });
	order.forEach((name, k) => {
		const row = data.rows[k];
		// The last side with the step tells it: in a comparison, its captions are the current ones.
		const lane = lanes.findLast(candidate => candidate.stops.has(name));
		const stop = lane?.stops.get(name);
		const from = k === 0 || !lane ? -Infinity : timeOf(lane, k - 1);
		const says = lane && stop ? lane.says.filter(say => say.t >= from && say.t < stop.t) : [];
		const item = h('li', {});
		if (!data.share) {
			item.append(h('code', { class: 'transcript-name', text: name }));
		}
		for (const say of says) {
			item.append(h('span', { class: 'transcript-say', text: say.text ?? '' }));
		}
		if (row.caption) {
			item.append(h('span', { class: 'transcript-stop', text: row.caption }));
		} else if (data.share && says.length === 0) {
			item.append(h('span', { class: 'transcript-say', text: 'No caption' }));
		}
		list.append(item);
	});
	return h(
		'section',
		{ class: 'transcript-box', 'aria-labelledby': 'transcript-title' },
		h('h2', { id: 'transcript-title', text: 'Transcript' }),
		list
	);
}

function rowView(row: Row) {
	const figure = (label: string, src?: string) =>
		h(
			'figure',
			{},
			h('figcaption', { text: label }),
			src
				? h(
						'a',
						{ href: src, target: '_blank' },
						h('img', { src, loading: 'lazy', alt: `${label} at ${row.name}` })
					)
				: h('p', { class: 'none', text: 'None' })
		);
	const pixels = row.diff
		? (row.diff.note ??
			`${row.diff.changed.toLocaleString(LOCALE)} px changed${row.diff.noise >= 0 ? `, ${row.diff.noise.toLocaleString(LOCALE)} px of noise masked` : ''}`)
		: '';
	const images = h('div', { class: data.compare ? 'images three' : 'images one' });
	if (data.compare) {
		images.append(figure('Before', row.before), figure('After', row.after));
		images.append(
			row.diff ? figure('Diff', row.diff.image ? row.diff.image : undefined) : figure('Diff')
		);
	} else {
		images.append(figure('Still', row.after));
	}
	const article = h(
		'article',
		{ class: `row ${row.status}`, id: `stop-${row.name}` },
		h(
			'header',
			{},
			h('h2', { text: row.name }),
			h('span', { class: `badge ${row.status}`, text: STATUS_LABEL[row.status] }),
			pixels && h('span', { class: 'meta', text: pixels })
		),
		row.caption ? h('p', { class: 'row-caption', text: row.caption }) : null,
		row.reason ? h('p', { class: 'reason', text: `Reason: ${row.reason}` }) : null,
		row.unreached
			? h('p', { class: 'reason', text: `The ${row.unreached} run stopped before this stop.` })
			: null,
		images
	);
	if (row.aria && row.aria.added + row.aria.removed > 0) {
		const pre = h('pre', { class: 'aria' });
		for (const line of row.aria.lines) {
			pre.append(
				line
					? h('span', {
							class: line.noise
								? 'noise'
								: line.kind === '+'
									? 'add'
									: line.kind === '-'
										? 'del'
										: 'ctx',
							text: `${line.kind} ${line.text}\n`,
						})
					: h('span', { class: 'gap', text: '…\n' })
			);
		}
		article.append(
			h(
				'details',
				{},
				h('summary', {
					text: `ARIA snapshot diff: ${row.aria.removed} removed, ${row.aria.added} added${row.aria.noise ? `, ${row.aria.noise} lines of live data` : ''}`,
				}),
				pre
			)
		);
	}
	return article;
}

// ---------------------------------------------------------------- playback

type Phase = 'idle' | 'playing' | 'holding' | 'waiting' | 'ended';
let phase: Phase = 'idle';
let index = -1;
let holdLeft = 0;
/** The whole hold of the current stop, for its progress. */
let holdTotal = 0;
let userPaused = true;
let last = performance.now();
let holdStart = 0;

/** A pause on the last stop waits for nothing: the clip ends there and stays. */
const pausesAt = (stop: Event | undefined, at: number) =>
	Boolean(stop?.pause) && at < order.length - 1;

const holdStop = (): Event | undefined => {
	for (const lane of lanes) {
		const stop = lane.stops.get(order[index]);
		if (stop) {
			return stop;
		}
	}
	return undefined;
};

/** Plays a lane's video. A rejected play is retried by the next frame. */
function play(lane: Lane) {
	lane.video.play().catch(() => {});
}

function playTo(at: number) {
	index = at;
	phase = 'playing';
	for (const lane of lanes) {
		lane.lastMove = performance.now();
		lane.target = at >= order.length ? lane.side.timeline.duration : timeOf(lane, at);
		lane.arrived = lane.video.currentTime * 1000 >= lane.target - 1;
		if (!lane.arrived && !userPaused && lane.sayLeft <= 0) {
			play(lane);
		}
	}
}

function hold() {
	const stop = holdStop();
	holdStart = performance.now();
	if (!stop) {
		playTo(index + 1);
		return;
	}
	if (pausesAt(stop, index)) {
		phase = 'waiting';
		playButton.classList.add('paused');
		playButton.setAttribute('aria-label', 'Continue');
	} else {
		phase = 'holding';
		holdLeft = stop.wait ?? 2000;
		holdTotal = holdLeft;
	}
}

/** The end stays on the view of the last stop: its frame, caption and highlight. */
function end() {
	index = order.length - 1;
	phase = 'ended';
	setPaused(true);
	playButton.classList.add('replay');
	playButton.setAttribute('aria-label', 'Replay');
	markStop();
}

function jumpTo(at: number) {
	index = Math.max(0, Math.min(order.length - 1, at));
	for (const lane of lanes) {
		lane.video.pause();
		lane.target = timeOf(lane, index);
		lane.video.playbackRate = speed;
		lane.inIdle = undefined;
		lane.video.currentTime = lane.target / 1000;
		lane.arrived = true;
		resetSays(lane, lane.target);
	}
	spoken.clear();
	headFloor = 0;
	// A jump from a pause stop leaves its Continue look on the button.
	setPaused(userPaused);
	hold();
	markStop();
}

/** Marks the action captions before `at` as read, so a jump does not hold at them again. */
function resetSays(lane: Lane, at: number) {
	lane.saying = undefined;
	lane.sayLeft = 0;
	lane.sayIndex = lane.says.findIndex(say => say.t >= at);
	if (lane.sayIndex < 0) {
		lane.sayIndex = lane.says.length;
	}
}

function markStop() {
	stopButtons.forEach((button, i) => {
		button.classList.toggle('current', i === index);
		if (i === index) {
			button.setAttribute('aria-current', 'step');
		} else {
			button.removeAttribute('aria-current');
		}
	});
	const item = stopButtons[index]?.parentElement;
	if (item) {
		const left = item.offsetLeft;
		const right = left + item.offsetWidth;
		const view = timelineBox.scrollLeft;
		if (left < view || right > view + timelineBox.clientWidth) {
			timelineBox.scrollLeft = left - (timelineBox.clientWidth - item.offsetWidth) / 2;
		}
	}
	const hash = `#step-${index + 1}`;
	if (index >= 0 && index < order.length && location.hash !== hash) {
		// The address is then a link to this step. replaceState fires no hashchange.
		history.replaceState(null, '', hash);
	}
}

/** The step that `#step-3` names, from 0; -1 for none. */
function linkedStep() {
	const match = /^#step-(\d+)$/.exec(location.hash);
	const at = match ? Number(match[1]) - 1 : -1;
	return at < order.length ? at : -1;
}

function setSpeed(value: number) {
	speed = value;
	speedSelect.value = String(value);
	for (const lane of lanes) {
		lane.video.playbackRate = (lane.inIdle ? idleRate(lane.inIdle) : 1) * speed;
	}
}

function toggleFullscreen() {
	if (document.fullscreenElement) {
		void document.exitFullscreen();
	} else {
		playerBox.requestFullscreen().catch(() => {});
	}
}

interface Segment {
	/** Playback ms from the last stop to this one: travel, with idle skipped and captions held. */
	travel: number;
	hold: number;
}
let segments: Segment[] = [];

/** Playback ms of a lane from `from` to `to` (media ms): idle spans skipped, action captions held. */
/** The one rate the player plays an idle span at: about a quarter second, up to 8 times. */
const idleRate = (idle: Event) => Math.min(8, Math.max(1, (idle.until! - idle.t) / 250));

/** Advances the lane's smooth clock to `now` and returns it. */
function laneClock(lane: Lane, now: number) {
	const video = lane.video;
	const ct = video.currentTime * 1000;
	if (video.paused || video.seeking || video.ended) {
		lane.clockCT = ct;
		lane.clockAt = now;
		lane.clockRate = video.playbackRate;
		lane.view = ct;
		return ct;
	}
	if (ct !== lane.clockCT || video.playbackRate !== lane.clockRate) {
		lane.clockCT = ct;
		lane.clockAt = now;
		lane.clockRate = video.playbackRate;
	}
	const ahead = Math.min((now - lane.clockAt) * lane.clockRate, 60 * lane.clockRate);
	lane.view = Math.max(lane.view, ct + ahead);
	return lane.view;
}

function playMs(lane: Lane, from: number, to: number) {
	let ms = to - from;
	if (!realInput.checked) {
		for (const idle of lane.idles) {
			const start = Math.max(from, idle.t);
			const end = Math.min(to, idle.until!);
			if (end > start) {
				ms -= end - start - (end - start) / idleRate(idle);
			}
		}
	}
	for (const say of lane.says) {
		if (say.t >= from && say.t < to) {
			ms += say.hold ?? 1500;
		}
	}
	return Math.max(0, ms);
}

/** Sizes each segment by how long its step plays: the slower side's travel plus the hold. */
function layoutTimeline() {
	segments = order.map((name, k) => {
		let travel = 0;
		let stop: Event | undefined;
		for (const lane of lanes) {
			const here = lane.stops.get(name);
			if (!here) {
				continue;
			}
			stop ??= here;
			const from = k === 0 ? 0 : timeOf(lane, k - 1);
			travel = Math.max(travel, playMs(lane, from, here.t));
		}
		// A pause holds as long as the viewer wants, so it has no width: a width
		// would make the playhead jump over it when the viewer goes on.
		const hold = pausesAt(stop, k) ? 0 : (stop?.wait ?? 2000);
		return { travel, hold };
	});
	segments.forEach((segment, k) => {
		const total = segment.travel + segment.hold;
		const item = stopButtons[k].parentElement!;
		item.style.flexGrow = String(Math.max(total, 1));
		// The hold is the darker end of a segment.
		stopButtons[k].style.setProperty(
			'--travel',
			`${Math.round((segment.travel / Math.max(total, 1)) * 100)}%`
		);
	});
}

/**
 * Playback ms a lane has played since `from`, toward `to`. A caption counts
 * by whether its hold is done, not by the clip's time: the clip pauses a frame
 * before the caption's time, and a count by time would step back as it resumes.
 */
function playedMs(lane: Lane, from: number, to: number) {
	const now = Math.min(lane.view, to);
	let ms = now - from;
	if (!realInput.checked) {
		for (const idle of lane.idles) {
			const start = Math.max(from, idle.t);
			const end = Math.min(now, idle.until!);
			if (end > start) {
				ms -= end - start - (end - start) / idleRate(idle);
			}
		}
	}
	lane.says.forEach((say, i) => {
		if (say.t < from || say.t >= to) {
			return;
		}
		if (say === lane.saying && lane.sayLeft > 0) {
			ms += (say.hold ?? 1500) - lane.sayLeft;
		} else if (i < lane.sayIndex) {
			ms += say.hold ?? 1500;
		}
	});
	return Math.max(0, ms);
}

/** The playhead does not move back within a run; a jump or a replay resets it. */
let headFloor = 0;

/** Where playback is, from 0 to 1 along the timeline. */
function playheadAt(): number {
	const total = segments.reduce((sum, segment) => sum + segment.travel + segment.hold, 0);
	if (total === 0 || phase === 'idle') {
		return 0;
	}
	if (phase === 'ended' || index >= order.length) {
		return 1;
	}
	let before = 0;
	for (let k = 0; k < index; k++) {
		before += segments[k].travel + segments[k].hold;
	}
	const segment = segments[index];
	let within = segment.travel;
	if (phase === 'playing') {
		let done = 1;
		for (const lane of lanes) {
			const stop = lane.stops.get(order[index]);
			if (!stop) {
				continue;
			}
			const from = index === 0 ? 0 : timeOf(lane, index - 1);
			const full = playMs(lane, from, stop.t);
			done = Math.min(done, full > 0 ? playedMs(lane, from, stop.t) / full : 1);
		}
		within = Math.max(0, Math.min(1, done)) * segment.travel;
	} else if (phase === 'holding' && holdTotal > 0) {
		within = segment.travel + (1 - Math.max(0, holdLeft) / holdTotal) * segment.hold;
	}
	return Math.min(1, (before + within) / total);
}

function setPaused(paused: boolean) {
	userPaused = paused;
	playButton.classList.toggle('paused', paused);
	playButton.classList.remove('replay');
	playButton.setAttribute('aria-label', paused ? 'Play' : 'Pause');
	for (const lane of lanes) {
		if (paused) {
			lane.video.pause();
		} else if (phase === 'playing' && !lane.arrived && lane.sayLeft <= 0) {
			lane.lastMove = performance.now();
			play(lane);
		}
	}
}

function toggle() {
	if (phase === 'ended') {
		for (const lane of lanes) {
			lane.video.currentTime = 0;
			resetSays(lane, 0);
		}
		spoken.clear();
		headFloor = 0;
		setPaused(false);
		playTo(0);
		markStop();
		return;
	}
	if (phase === 'idle') {
		setPaused(false);
		playTo(0);
		markStop();
		return;
	}
	if (phase === 'waiting') {
		setPaused(false);
		playTo(index + 1);
		markStop();
		return;
	}
	setPaused(!userPaused);
}

playButton.addEventListener('click', toggle);
speedSelect.addEventListener('change', () => setSpeed(Number(speedSelect.value)));
fullButton.addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', () => {
	const on = document.fullscreenElement === playerBox;
	fullButton.classList.toggle('on', on);
	fullButton.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
});
window.addEventListener('hashchange', () => {
	const at = linkedStep();
	if (at >= 0) {
		jumpTo(at);
	}
});
prevButton.addEventListener('click', () => jumpTo(index - 1));
nextButton.addEventListener('click', () => (index < 0 ? jumpTo(0) : jumpTo(index + 1)));
// A click leaves focus on the button in Chrome, and Space there would press the
// button again, not continue from a pause. A pointer click hands focus to the
// player; a key press (detail 0) keeps it on the button.
transport.addEventListener('click', event => {
	if (event.detail > 0 && event.target instanceof Element && event.target.closest('button')) {
		playerBox.focus({ preventScroll: true });
	}
});
const FIELDS = 'input, select, textarea, [contenteditable]';
// Space activates a focused button, link or summary; the player must not take it.
const CONTROLS = `button, a[href], summary, ${FIELDS}`;

/**
 * The player's keys work from the page body and from inside the player, not
 * from a field or from the rows below: a one-key shortcut there would fire
 * while the viewer types or uses the rows.
 */
function keyReachesPlayer(target: EventTarget | null, key: string) {
	if (target === document.body || target === document.documentElement) {
		return true;
	}
	if (!(target instanceof Element) || !playerBox.contains(target)) {
		return false;
	}
	return !target.matches(key === ' ' ? CONTROLS : FIELDS);
}

document.addEventListener('keydown', event => {
	if (
		event.metaKey ||
		event.ctrlKey ||
		event.altKey ||
		!keyReachesPlayer(event.target, event.key)
	) {
		return;
	}
	if (event.key === ' ') {
		event.preventDefault();
		toggle();
	} else if (event.key === 'ArrowRight') {
		event.preventDefault();
		jumpTo(index + 1);
	} else if (event.key === 'ArrowLeft') {
		event.preventDefault();
		jumpTo(index - 1);
	} else if (event.key === '<' || event.key === '>') {
		const at = SPEEDS.indexOf(speed) + (event.key === '<' ? -1 : 1);
		setSpeed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, at))]);
	} else if (event.key === 'f' && !fullButton.hidden) {
		toggleFullscreen();
	}
});

function showSkipped(lane: Lane, ms: number) {
	lane.skipped.textContent = `Skipped ${seconds(ms)}`;
	lane.skipped.hidden = false;
	speech.push(
		data.compare ? `${sideLabel(lane.side.name)} skipped ${seconds(ms)}` : lane.skipped.textContent
	);
	window.clearTimeout(lane.skippedTimer);
	lane.skippedTimer = window.setTimeout(() => (lane.skipped.hidden = true), 1400);
}

function tick(now: number) {
	const dt = now - last;
	last = now;
	if (phase === 'playing' && !userPaused) {
		for (const lane of lanes) {
			if (lane.arrived) {
				continue;
			}
			if (lane.sayLeft > 0) {
				lane.sayLeft -= dt * speed;
				if (lane.sayLeft <= 0) {
					lane.lastMove = now;
					play(lane);
				}
				continue;
			}
			// Normal playback never seeks: a seek that does not finish leaves a
			// video waiting for good in some browsers (seen in Firefox). It pauses
			// where it is, and plays load time fast.
			const at = lane.video.currentTime * 1000;
			const say = lane.says[lane.sayIndex];
			if (say && at >= say.t - 2 && say.t < lane.target) {
				// Read first, then act: the frame holds before the cursor moves.
				lane.video.pause();
				lane.video.playbackRate = speed;
				lane.inIdle = undefined;
				lane.saying = say;
				lane.sayLeft = say.hold ?? 1500;
				lane.sayIndex++;
				continue;
			}
			if (at >= lane.target - 2 || lane.video.ended) {
				lane.video.pause();
				lane.video.playbackRate = speed;
				lane.inIdle = undefined;
				lane.arrived = true;
				continue;
			}
			const idle = realInput.checked
				? undefined
				: lane.idles.find(span => at >= span.t && at < span.until! - 30);
			if (idle && lane.inIdle !== idle) {
				// One rate for the whole span, set once: Firefox stalls when the rate
				// changes on every frame. A long span plays in about a quarter second.
				const end = Math.min(idle.until!, lane.target);
				lane.video.playbackRate = idleRate(idle) * speed;
				if (end - at > 300) {
					showSkipped(lane, end - at);
				}
				lane.inIdle = idle;
			} else if (!idle && lane.inIdle) {
				lane.inIdle = undefined;
				lane.video.playbackRate = speed;
			}
			if (lane.video.paused) {
				// A browser can drop a play(); ask again until it plays.
				play(lane);
			}
			if (at !== lane.lastT) {
				lane.lastT = at;
				lane.lastMove = now;
			} else if (now - lane.lastMove > 1200) {
				console.warn(
					`demo: the ${lane.side.name} clip stalled at ${Math.round(at)} ms; nudging it`
				);
				lane.video.currentTime = (at + 40) / 1000;
				play(lane);
				lane.lastMove = now;
			}
		}
		if (lanes.every(lane => lane.arrived)) {
			if (index >= order.length) {
				end();
			} else {
				hold();
			}
		}
	} else if (phase === 'holding' && !userPaused) {
		holdLeft -= dt * speed;
		if (holdLeft <= 0) {
			if (index + 1 >= order.length && !lanes.some(lane => lane.side.failure)) {
				// The clip after the last stop is only the recorder's closing beat.
				// A failed side plays on to show where it failed.
				end();
			} else {
				playTo(index + 1);
			}
			markStop();
		}
	}
	for (const lane of lanes) {
		laneClock(lane, now);
	}
	const head =
		phase === 'playing' || phase === 'holding' ? Math.max(headFloor, playheadAt()) : playheadAt();
	headFloor = head;
	playhead.style.left = `${(head * 100).toFixed(3)}%`;
	for (const lane of lanes) {
		draw(lane, now);
	}
	flushSpeech();
	requestAnimationFrame(tick);
}

// ---------------------------------------------------------------- overlays

const ACCENT = '#ffb020';

function cursorAt(lane: Lane, at: number) {
	const points = lane.cursor;
	if (points.length === 0) {
		return undefined;
	}
	let lo = 0;
	let hi = points.length - 1;
	if (at < points[0].t) {
		return points[0];
	}
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (points[mid].t <= at) {
			lo = mid;
		} else {
			hi = mid - 1;
		}
	}
	const a = points[lo];
	const b = points[lo + 1];
	if (!b || b.t - a.t > 80) {
		return a;
	}
	const k = (at - a.t) / (b.t - a.t);
	return { x: a.x! + (b.x! - a.x!) * k, y: a.y! + (b.y! - a.y!) * k };
}

function drawPointer(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number) {
	const s = Math.max(0.8, scale) * 1.15;
	ctx.save();
	ctx.translate(x, y);
	ctx.scale(s, s);
	ctx.beginPath();
	ctx.moveTo(0, 0);
	ctx.lineTo(0, 17);
	ctx.lineTo(4.2, 13.2);
	ctx.lineTo(7.4, 20.2);
	ctx.lineTo(10.4, 18.9);
	ctx.lineTo(7.3, 12.1);
	ctx.lineTo(12.6, 12.1);
	ctx.closePath();
	ctx.shadowColor = 'rgba(0,0,0,0.35)';
	ctx.shadowBlur = 4;
	ctx.shadowOffsetY = 1;
	ctx.fillStyle = '#111';
	ctx.fill();
	ctx.shadowColor = 'transparent';
	ctx.lineWidth = 1.4;
	ctx.strokeStyle = '#fff';
	ctx.stroke();
	ctx.restore();
}

/** A finger on a touch screen: a soft dot where it touches. */
function drawTouch(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number) {
	const r = 13 * Math.max(0.8, scale);
	ctx.save();
	ctx.beginPath();
	ctx.arc(x, y, r, 0, Math.PI * 2);
	ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
	ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
	ctx.shadowBlur = 6;
	ctx.fill();
	ctx.shadowColor = 'transparent';
	ctx.lineWidth = 1.5;
	ctx.strokeStyle = 'rgba(17, 17, 17, 0.55)';
	ctx.stroke();
	ctx.restore();
}

function draw(lane: Lane, now: number) {
	const { canvas } = lane;
	const rect = canvas.getBoundingClientRect();
	const ratio = window.devicePixelRatio || 1;
	if (
		canvas.width !== Math.round(rect.width * ratio) ||
		canvas.height !== Math.round(rect.height * ratio)
	) {
		canvas.width = Math.round(rect.width * ratio);
		canvas.height = Math.round(rect.height * ratio);
	}
	const ctx = canvas.getContext('2d')!;
	const scale = rect.width / lane.side.timeline.viewport.width;
	ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
	ctx.clearRect(0, 0, rect.width, rect.height);
	const at = lane.view;

	const holding = phase === 'holding' || phase === 'waiting' || phase === 'ended';
	const atStop = holding && lane.stops.get(order[index]);
	lane.absent.hidden = !(data.compare && holding && !atStop);
	if (atStop && atStop.boxes?.length) {
		const fade = Math.min(1, (now - holdStart) / 220);
		ctx.save();
		ctx.fillStyle = `rgba(10, 12, 20, ${0.38 * fade})`;
		ctx.beginPath();
		ctx.rect(0, 0, rect.width, rect.height);
		for (const box of atStop.boxes) {
			const pad = 6;
			ctx.roundRect(
				(box.x - pad) * scale,
				(box.y - pad) * scale,
				(box.w + pad * 2) * scale,
				(box.h + pad * 2) * scale,
				8 * scale
			);
		}
		ctx.fill('evenodd');
		ctx.strokeStyle = ACCENT;
		ctx.globalAlpha = fade;
		ctx.lineWidth = 2.5;
		for (const box of atStop.boxes) {
			const pad = 6;
			ctx.beginPath();
			ctx.roundRect(
				(box.x - pad) * scale,
				(box.y - pad) * scale,
				(box.w + pad * 2) * scale,
				(box.h + pad * 2) * scale,
				8 * scale
			);
			ctx.stroke();
		}
		ctx.restore();
	}
	const say = !atStop
		? lane.sayLeft > 0
			? lane.saying
			: lane.says.find(event => at >= event.t && at <= (event.until ?? event.t))
		: undefined;
	if (say?.boxes?.length) {
		ctx.save();
		ctx.strokeStyle = ACCENT;
		ctx.lineWidth = 2.5;
		for (const box of say.boxes) {
			const pad = 5;
			ctx.beginPath();
			ctx.roundRect(
				(box.x - pad) * scale,
				(box.y - pad) * scale,
				(box.w + pad * 2) * scale,
				(box.h + pad * 2) * scale,
				6 * scale
			);
			ctx.stroke();
		}
		ctx.restore();
	}
	const text = (atStop && atStop.caption) || say?.text;
	// The prompt shows in one frame only: the first that has the stop.
	const pausedHere =
		Boolean(atStop) &&
		phase === 'waiting' &&
		lane === lanes.find(candidate => candidate.stops.has(order[index]));
	if (text || pausedHere) {
		if (lane.captionText.textContent !== (text ?? '')) {
			lane.captionText.textContent = text ?? '';
		}
		lane.captionText.hidden = !text;
		lane.captionHint.hidden = !pausedHere;
		lane.caption.hidden = false;
	} else {
		lane.caption.hidden = true;
	}
	// Keys name the caption, not the side, so a comparison says a shared caption once.
	if (atStop && atStop.caption) {
		speak(`stop:${index}:${atStop.caption}`, atStop.caption);
	} else if (say?.text) {
		// By step and by the count of the same text before it in the step, not by
		// the lane's index: one side can have an extra caption earlier.
		const from = index > 0 ? timeOf(lane, index - 1) : -Infinity;
		const nth = lane.says.filter(
			other => other.text === say.text && other.t >= from && other.t < say.t
		).length;
		speak(`say:${index}:${nth}:${say.text}`, say.text);
	}
	if (pausedHere) {
		speak(`pause:${index}`, continueHint());
	}
	const waiting =
		data.compare && phase === 'playing' && lane.arrived && lanes.some(other => !other.arrived);
	lane.waiting.hidden = !waiting;
	lane.waitingSince = waiting ? (lane.waitingSince ?? now) : undefined;
	// One side nearly always arrives a few frames first: only a real wait is said.
	if (lane.waitingSince !== undefined && now - lane.waitingSince > 600) {
		speak(`waiting:${index}:${lane.side.name}`, lane.waiting.textContent ?? '');
	}

	for (const press of lane.presses) {
		const age = at - press.t;
		if (age < 0 || age > 450) {
			continue;
		}
		const k = age / 450;
		ctx.beginPath();
		ctx.arc(
			press.x! * scale,
			press.y! * scale,
			(8 + 22 * k) * Math.max(scale, 0.7),
			0,
			Math.PI * 2
		);
		ctx.fillStyle = `rgba(255, 176, 32, ${0.35 * (1 - k)})`;
		ctx.strokeStyle = `rgba(255, 176, 32, ${0.9 * (1 - k)})`;
		ctx.lineWidth = 2;
		ctx.fill();
		ctx.stroke();
	}

	const keys = lane.keys.filter(key => at - key.t >= 0 && at - key.t < 1400);
	const keyText = keys.map(key => key.label).join('  ');
	if (lane.badges.textContent !== keyText) {
		lane.badges.replaceChildren(...keys.map(key => h('kbd', { text: key.label! })));
	}

	const point = cursorAt(lane, at);
	if (point && lane.side.timeline.device === 'phone') {
		drawTouch(ctx, point.x! * scale, point.y! * scale, scale);
	} else if (point) {
		drawPointer(ctx, point.x! * scale, point.y! * scale, scale);
	}
}

realInput.addEventListener('change', layoutTimeline);
layoutTimeline();
setPaused(true);
requestAnimationFrame(tick);
const linked = linkedStep();
if (linked >= 0) {
	void Promise.all(
		lanes.map(lane =>
			lane.video.readyState >= 1
				? Promise.resolve()
				: new Promise(resolve =>
						lane.video.addEventListener('loadedmetadata', resolve, { once: true })
					)
		)
	).then(() => jumpTo(linked));
}
