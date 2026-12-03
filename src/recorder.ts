// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { type Browser, chromium, type Locator, type Request } from 'playwright';

import { type Codec, encodeFrames, type Frame, writeWebp } from './media.ts';
import { cursorPath, type Pace, paceOf, type Point, STEP_MS } from './pace.ts';
import {
	type ActionOptions,
	type DragOptions,
	DEFAULT_WAIT,
	type Demo,
	type DemoScript,
	type Device,
	type StopOptions,
	type TypeOptions,
} from './script.ts';
import { scriptSizes, type Size, SIZES, sizeOf } from './sizes.ts';
import {
	ariaOf,
	type Box,
	type SayEvent,
	stillOf,
	STOP_NAME,
	type Timeline,
	type TimelineEvent,
} from './timeline.ts';

export interface RunOptions {
	script: DemoScript;
	baseUrl: string;
	/** The side's folder. The run replaces what is in it. */
	outDir: string;
	side: string;
	storageState?: string;
	headed?: boolean;
	codec?: Codec;
	/** Longest wait for the page to settle after an action. */
	settleTimeout?: number;
	/** CSS selectors to hide on every page, added to the script's own. */
	hide?: string[];
	/** CSS selectors to paint over in every still, added to the script's own. */
	mask?: string[];
	/** The size to record on: a `Size`, or a name such as `phone` or `1080x480`. The default is the script's first size. */
	size?: Size | string;
	/** Older callers: `phone` or `desktop`, in place of `size`. */
	device?: Device;
}

/**
 * The size a run records on: the one asked for, else the script's first. An
 * older `device` of `desktop` takes the script's first size that is no touch
 * screen.
 */
export function sizeOfRun(
	script: DemoScript,
	options: { size?: Size | string; device?: Device }
): Size {
	if (options.size !== undefined) {
		return typeof options.size === 'string' ? sizeOf(options.size) : options.size;
	}
	const sizes = scriptSizes(script);
	if (options.device === 'phone') {
		return SIZES.phone;
	}
	if (options.device === 'desktop') {
		return sizes.find(size => !size.touch) ?? SIZES.laptop;
	}
	return sizes[0];
}

/** The browser context of a size: the app keys its touch layout off these, as on a real device. */
const contextOf = (size: Size) => ({
	viewport: { width: size.width, height: size.height },
	isMobile: size.touch,
	hasTouch: size.touch,
});

/** Wall-clock milliseconds: the clock of the screencast frame timestamps. */
const now = () => Date.now();

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));

/** An idle span shorter than this plays; skipping it would only make the clip jump. */
const MIN_IDLE = 250;

/** Requests that stay open by design: they never mean the page is loading. */
const STREAMS = new Set(['websocket', 'eventsource']);

/** Longest time a request counts as loading. */
const LONG_REQUEST = 5000;

/** How long playback holds an action's caption: long enough to read it. */
export const readMs = (text: string) => Math.min(3500, Math.max(1200, 400 + text.length * 45));

/** More boxes than this is a locator that matched a whole list by mistake. */
const MAX_HIGHLIGHTS = 12;

/** How many times the cursor follows a target that moves before the action fails. */
const MAX_AIMS = 5;

const KEY_LABELS: Record<string, string> = {
	Control: 'Ctrl',
	ControlOrMeta: process.platform === 'darwin' ? 'Cmd' : 'Ctrl',
	Meta: 'Cmd',
	ArrowUp: 'Up',
	ArrowDown: 'Down',
	ArrowLeft: 'Left',
	ArrowRight: 'Right',
	Escape: 'Esc',
};

export const keyLabel = (keys: string) =>
	keys
		// A + that ends the chord is the key itself: Control++ is Control and +.
		.split(/\+(?=.)/)
		.map(key => KEY_LABELS[key] ?? key)
		.join(' + ');

/**
 * Loads each URL once and waits for the page to settle. A dev server that has
 * just started compiles on the first visit and can reload the page during it.
 */
export async function warmUp(urls: string[], storageState?: string) {
	const browser = await chromium.launch();
	try {
		const context = await browser.newContext({ storageState });
		const page = await context.newPage();
		for (const url of urls) {
			await page.goto(url, { waitUntil: 'load', timeout: 120_000 });
			await page.waitForTimeout(3000);
		}
	} finally {
		await browser.close();
	}
}

/** A screenshot and the ARIA snapshot of one page, for exploring before a script exists. */
export async function snapshot(options: {
	url: string;
	out: string;
	storageState?: string;
	hide?: string[];
	/** A `Size` or a size name; the default is a laptop. */
	size?: Size | string;
	/** Older callers: `phone` in place of `size`. */
	device?: Device;
	/** Older callers: a size of this width and height. */
	viewport?: { width: number; height: number };
}): Promise<string> {
	const size =
		options.size !== undefined
			? typeof options.size === 'string'
				? sizeOf(options.size)
				: options.size
			: options.device === 'phone'
				? SIZES.phone
				: options.viewport
					? sizeOf(`${options.viewport.width}x${options.viewport.height}`)
					: SIZES.laptop;
	const browser = await chromium.launch();
	try {
		const context = await browser.newContext({
			...contextOf(size),
			storageState: options.storageState,
		});
		const page = await context.newPage();
		await page.goto(options.url, { waitUntil: 'load' });
		if (options.hide?.length) {
			await page.addStyleTag({
				content: `${options.hide.join(',')} { display: none !important; }`,
			});
		}
		await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
		await page.screenshot({ path: options.out });
		return await page.locator('body').ariaSnapshot();
	} finally {
		await browser.close();
	}
}

/** Records one side of a demo: a clip, its timeline, and a still and ARIA snapshot at each stop. */
export async function runSide(options: RunOptions): Promise<Timeline> {
	const { script, baseUrl, outDir, side, storageState, headed = false, codec = 'av1' } = options;
	const settleTimeout = options.settleTimeout ?? 15_000;
	const size = sizeOfRun(script, options);
	const device: Device = size.touch ? 'phone' : 'desktop';
	const { viewport } = contextOf(size);
	const scriptPace = paceOf(script.pace);
	const defaultWait = script.wait ?? DEFAULT_WAIT;

	rmSync(outDir, { recursive: true, force: true });
	const framesDir = path.join(outDir, 'frames');
	for (const dir of [framesDir, path.join(outDir, 'stops'), path.join(outDir, 'aria')]) {
		mkdirSync(dir, { recursive: true });
	}

	const browser: Browser = await chromium.launch({ headless: !headed });
	try {
		return await recordWith(browser);
	} finally {
		await browser.close();
	}

	async function recordWith(browser: Browser): Promise<Timeline> {
		const context = await browser.newContext({
			...contextOf(size),
			baseURL: baseUrl,
			storageState,
			deviceScaleFactor: 1,
			reducedMotion: 'no-preference',
		});
		const hidden = [...(script.hide ?? []), ...(options.hide ?? [])];
		if (hidden.length > 0) {
			await context.addInitScript(
				css => {
					const add = () => {
						const style = document.createElement('style');
						style.textContent = css;
						document.documentElement.append(style);
					};
					// An init script can run before the document has its root element.
					if (document.documentElement) {
						add();
					} else {
						new MutationObserver((_, observer) => {
							if (document.documentElement) {
								observer.disconnect();
								add();
							}
						}).observe(document, { childList: true });
					}
				},
				`${hidden.join(',\n')} { display: none !important; }`
			);
		}
		const page = await context.newPage();

		/** Open requests and when each began. */
		const open = new Map<Request, number>();
		let lastNetwork = now();
		page.on('request', request => {
			if (!STREAMS.has(request.resourceType())) {
				open.set(request, now());
			}
			lastNetwork = now();
		});
		const done = (request: Request) => {
			if (open.delete(request)) {
				lastNetwork = now();
			}
		};
		page.on('requestfinished', done);
		page.on('requestfailed', done);
		/** A request open longer than LONG_REQUEST is a poll or a stream, not a load. */
		const loading = () => {
			const cutoff = now() - LONG_REQUEST;
			for (const began of open.values()) {
				if (began > cutoff) {
					return true;
				}
			}
			return false;
		};

		const frames: Frame[] = [];
		const writes: Promise<unknown>[] = [];
		let writeError: unknown;
		let start = 0;
		let recording = false;
		const events: TimelineEvent[] = [];
		const at = () => (recording ? now() - start : 0);
		const stopNames = new Set<string>();
		/** When the current action began. A failed action ends the clip here. */
		let actionAt = 0;
		/**
		 * When the last action was done. A failure outside an action, such as a
		 * wait on `demo.page`, ends the clip here, so the clip keeps that action.
		 */
		let actionEnd = 0;
		let failed = false;
		let cursor: Point = { x: viewport.width / 2, y: viewport.height / 2 };

		const startRecording = async () => {
			if (recording) {
				return;
			}
			await page.screencast.start({
				size: viewport,
				quality: 90,
				onFrame: ({ data, timestamp }) => {
					if (!start) {
						start = timestamp;
					}
					const file = `f${String(frames.length).padStart(6, '0')}.jpg`;
					frames.push({ file, t: timestamp - start });
					// A rejection left unhandled until the end kills the process, past the caller's catch.
					writes.push(
						Promise.resolve()
							.then(() => writeFileSync(path.join(framesDir, file), data))
							.catch((error: unknown) => {
								writeError ??= error;
							})
					);
				},
			});
			// The first frame sets the clock. Until it arrives, events have no time base.
			const deadline = now() + 5000;
			while (!start && now() < deadline) {
				await sleep(10);
			}
			if (!start) {
				start = now();
			}
			recording = true;
			events.push({ type: 'cursor', t: at(), x: cursor.x, y: cursor.y });
		};

		const paceFor = (options?: ActionOptions): Pace =>
			options?.pace === undefined
				? scriptPace
				: typeof options.pace === 'string'
					? paceOf(options.pace)
					: { ...scriptPace, ...options.pace };

		/**
		 * Waits for the page to be quiet, then a beat. The time from `began` until the
		 * network went quiet is idle: the page only loaded. An animation keeps the
		 * page busy but is not idle, because a viewer must see it.
		 */
		const settle = async (pace: Pace, began = now()) => {
			const deadline = began + settleTimeout;
			let quietSince = 0;
			let netQuietSince = 0;
			while (now() < deadline) {
				const netBusy = loading() || now() - lastNetwork < 50;
				if (netBusy) {
					netQuietSince = 0;
				} else if (!netQuietSince) {
					netQuietSince = now();
				}
				const animating = await page
					.evaluate(() =>
						document.getAnimations().some(
							animation =>
								animation.playState === 'running' &&
								// A spinner loops forever; it means "loading", which the network count covers.
								animation.effect?.getComputedTiming().iterations !== Infinity
						)
					)
					.catch(() => false);
				const busy = netBusy || animating;
				if (busy) {
					quietSince = 0;
				} else if (!quietSince) {
					quietSince = now();
				}
				if (quietSince && now() - quietSince >= pace.settleQuiet) {
					break;
				}
				await sleep(25);
			}
			const loadedAt = netQuietSince || now();
			if (recording && loadedAt - began >= MIN_IDLE) {
				events.push({ type: 'idle', t: began - start, until: loadedAt - start });
			}
			// Every action ends by settling: from here the action is done.
			actionEnd = at();
			await sleep(pace.beat);
		};

		const moveTo = async (to: Point, pace: Pace) => {
			const path = cursorPath(cursor, to, pace);
			const began = now();
			for (let i = 0; i < path.length; i++) {
				const point = path[i];
				await page.mouse.move(point.x, point.y);
				events.push({ type: 'cursor', t: at(), x: point.x, y: point.y });
				await sleep(began + (i + 1) * STEP_MS - now());
			}
			cursor = to;
		};

		/** Waits until the target can take a pointer action, and returns its middle or `position`. */
		const pointOf = async (
			target: Locator,
			trial: boolean,
			position?: { x: number; y: number }
		): Promise<Point> => {
			if (trial) {
				await target.click({ trial: true });
			} else {
				await target.waitFor({ state: 'visible' });
			}
			await target.scrollIntoViewIfNeeded();
			const box = await target.boundingBox();
			if (!box) {
				throw new Error(`no box for ${target}`);
			}
			return position
				? { x: box.x + position.x, y: box.y + position.y }
				: { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		};

		/**
		 * Moves the cursor onto the target and returns where it stands. A page
		 * that still loads can move the target while the cursor travels: a press
		 * at the first point then lands on whatever took its place. So it
		 * measures again after the move, and follows the target until it stays.
		 */
		const aim = async (
			target: Locator,
			first: Point,
			trial: boolean,
			pace: Pace,
			position?: { x: number; y: number }
		): Promise<Point> => {
			let point = first;
			for (let tries = 0; ; tries++) {
				await moveTo(point, pace);
				await sleep(pace.dwell);
				const now = await pointOf(target, trial, position);
				if (Math.hypot(now.x - point.x, now.y - point.y) < 1) {
					return point;
				}
				if (tries === MAX_AIMS) {
					throw new Error(`${target} kept moving: the cursor followed it ${MAX_AIMS} times`);
				}
				point = now;
			}
		};

		const press = async (point: Point, button: 'down' | 'up') => {
			if (button === 'down') {
				await page.mouse.down();
			} else {
				await page.mouse.up();
			}
			events.push({ type: button, t: at(), ...point });
			// A press with no gap is too fast to see as a click.
			if (button === 'down') {
				await sleep(60);
			}
		};

		/**
		 * The boxes of every element a highlight matches. It does not wait: on the
		 * before side a highlighted element is often missing, and that is no failure.
		 */
		const boxesOf = async (highlight: StopOptions['highlight']): Promise<Box[]> => {
			const targets =
				highlight === undefined ? [] : Array.isArray(highlight) ? highlight : [highlight];
			const boxes: Box[] = [];
			for (const target of targets) {
				const count = Math.min(await target.count(), MAX_HIGHLIGHTS);
				for (let i = 0; i < count; i++) {
					const box = await target
						.nth(i)
						.boundingBox({ timeout: 1000 })
						.catch(() => null);
					if (box) {
						boxes.push({ x: box.x, y: box.y, w: box.width, h: box.height });
					}
				}
			}
			return boxes;
		};

		/**
		 * Logs an action's caption before the action, with its target's box. The
		 * returned function marks where the action is done.
		 */
		const say = async (options: ActionOptions | undefined, target?: Locator) => {
			if (!options?.caption || !recording) {
				return () => {};
			}
			const event: SayEvent = {
				type: 'say',
				t: at(),
				until: 0,
				text: options.caption,
				boxes: target ? await boxesOf(target) : [],
				hold: readMs(options.caption),
			};
			events.push(event);
			return () => {
				event.until = at();
			};
		};

		/**
		 * Starts an action. A script can reach its first page with `demo.page.goto`,
		 * so any action starts the clip, or the action would fall before it.
		 */
		const begin = async () => {
			if (!recording) {
				await startRecording();
			}
			actionAt = at();
		};

		const demo: Demo = {
			page,
			side,
			baseUrl,
			size,
			device,
			async goto(url, options) {
				// Not begin(): the clip starts once the first page has settled.
				actionAt = at();
				// Before the first page there is no clip yet, so its caption has nowhere to show.
				const said = await say(options);
				const began = now();
				await page.goto(url, { waitUntil: 'load' });
				said();
				if (!recording) {
					await settle({ ...scriptPace, beat: 0 });
					await startRecording();
					actionEnd = at();
					await sleep(scriptPace.beat);
					return;
				}
				await settle(scriptPace, began);
			},
			async click(target, options) {
				await begin();
				const pace = paceFor(options);
				const first = await pointOf(target, true);
				const said = await say(options, target);
				const point = await aim(target, first, true, pace);
				await press(point, 'down');
				await press(point, 'up');
				said();
				await settle(pace);
			},
			async hover(target, options) {
				await begin();
				const pace = paceFor(options);
				const first = await pointOf(target, false);
				const said = await say(options, target);
				await aim(target, first, false, pace);
				said();
				await settle(pace);
			},
			async type(target, text, options?: TypeOptions) {
				await begin();
				const pace = paceFor(options);
				await target.scrollIntoViewIfNeeded();
				const said = await say(options, target);
				await demo.click(target, { pace: { ...pace, beat: 0 } });
				if (options?.clear) {
					await page.keyboard.press('ControlOrMeta+A');
					await page.keyboard.press('Backspace');
				}
				await target.pressSequentially(text, { delay: pace.typing });
				said();
				await settle(pace);
			},
			async press(keys, options) {
				await begin();
				const pace = paceFor(options);
				const said = await say(options);
				events.push({ type: 'key', t: at(), label: keyLabel(keys) });
				await page.keyboard.press(keys);
				said();
				await settle(pace);
			},
			async scroll(target, options) {
				await begin();
				const pace = paceFor(options);
				await target.waitFor({ state: 'attached' });
				const said = await say(options);
				await target.evaluate(element =>
					element.scrollIntoView({ behavior: 'smooth', block: 'center' })
				);
				await sleep(pace.scroll);
				said();
				await settle(pace);
			},
			async drag(source, target, options?: DragOptions) {
				await begin();
				const pace = paceFor(options);
				const first = await pointOf(source, false, options?.sourcePosition);
				const said = await say(options, source);
				const from = await aim(source, first, false, pace, options?.sourcePosition);
				await press(from, 'down');
				// Not aimed: a sortable list moves its items under a drag on purpose.
				const to = await pointOf(target, false);
				// Many drag libraries start a drag only after some movement: 15 px passes their thresholds.
				await moveTo(
					{ x: from.x + 15, y: from.y - 15 },
					{ ...pace, travelBase: 100, travelMax: 100 }
				);
				await moveTo(to, pace);
				await sleep(pace.dwell);
				said();
				if (options?.release === false) {
					actionEnd = at();
					return;
				}
				await press(to, 'up');
				await settle(pace);
			},
			async release(options) {
				await begin();
				const said = await say(options);
				await press(cursor, 'up');
				said();
				await settle(paceFor(options));
			},
			async stop(name, stopOptions = {}) {
				if (!STOP_NAME.test(name)) {
					throw new Error(`stop name "${name}" must be kebab-case`);
				}
				if (stopNames.has(name)) {
					throw new Error(`duplicate stop name "${name}"`);
				}
				stopNames.add(name);
				if (!recording) {
					await startRecording();
				}
				const t = at();
				const boxes = await boxesOf(stopOptions.highlight);
				const still = stillOf(name);
				const aria = ariaOf(name);
				const masks = [
					...[...(script.mask ?? []), ...(options.mask ?? [])].map(selector =>
						page.locator(selector)
					),
					...(stopOptions.mask ?? []),
				];
				const png = await page.screenshot({ type: 'png', mask: masks, maskColor: '#9aa1ad' });
				await writeWebp(path.join(outDir, still), png);
				writeFileSync(path.join(outDir, aria), await page.locator('body').ariaSnapshot());
				events.push({
					type: 'stop',
					t,
					name,
					wait: stopOptions.wait ?? defaultWait,
					pause: stopOptions.pause ?? false,
					caption: stopOptions.caption,
					reason: stopOptions.reason,
					boxes,
					still,
					aria,
				});
				// The page stood still while the evidence was taken.
				events.push({ type: 'idle', t, until: at() });
			},
			async wait(ms) {
				await sleep(ms);
			},
		};

		let duration = 0;
		try {
			try {
				await script.run(demo);
			} catch (error) {
				if (!recording) {
					await startRecording().catch(() => {});
				}
				failed = true;
				// Playwright colors its call log for a terminal.
				const [message = '', ...rest] = stripVTControlCharacters(
					error instanceof Error ? error.message : String(error)
				).split('\n');
				const detail = rest.join('\n').trim();
				// The time the failed action waited is no part of the demo. A failure
				// outside an action comes after the last action that was done.
				const lastStop = events.findLast(event => event.type === 'stop');
				actionAt = Math.max(actionAt, actionEnd, lastStop?.type === 'stop' ? lastStop.t : 0);
				events.push({ type: 'fail', t: actionAt, message, ...(detail ? { detail } : {}) });
			}
			if (!failed) {
				// Hold the last frame a moment, so the clip does not end on the action.
				await sleep(scriptPace.beat);
			}
			duration = failed ? actionAt + scriptPace.beat : at();
			await page.screencast.stop().catch(() => {});
			await Promise.all(writes);
			if (writeError) {
				// Mostly a full disk: the frames written so far would only fill it more.
				rmSync(framesDir, { recursive: true, force: true });
				throw writeError;
			}
		} finally {
			await browser.close();
		}
		// Events logged while the failed action waited fall after the end of the clip.
		const kept = events.filter(event => event.t <= duration);

		const timeline: Timeline = {
			version: 1,
			title: script.title,
			side,
			baseUrl,
			viewport,
			device,
			size: size.name,
			realTime: script.realTime ?? false,
			start,
			duration,
			video: 'video.mp4',
			events: kept.sort((a, b) => a.t - b.t),
		};
		// Before the encode, so a failed encode still leaves what the run did.
		writeFileSync(path.join(outDir, 'timeline.json'), JSON.stringify(timeline, null, '\t'));
		try {
			if (frames.length > 0) {
				await encodeFrames({
					frames,
					duration,
					dir: framesDir,
					out: path.join(outDir, timeline.video),
					codec,
				});
			}
		} finally {
			rmSync(framesDir, { recursive: true, force: true });
		}
		return timeline;
	}
}
