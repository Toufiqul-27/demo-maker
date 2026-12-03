// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

import { diffStills } from '../diff.ts';
import { readRgba, videoDuration } from '../media.ts';
import { keyLabel, runSide } from '../recorder.ts';
import type { DemoScript } from '../script.ts';
import type { CursorEvent, IdleEvent, StopEvent, Timeline } from '../timeline.ts';
import { startServer, type TestServer } from './fixtures/server.ts';
import { tempDirs } from './tempDir.ts';

const tempDir = tempDirs();
let server: TestServer;

beforeAll(async () => {
	server = await startServer('after');
});
afterAll(() => server.close());

const viewport = { width: 800, height: 600 };

const record = (script: Omit<DemoScript, 'viewport'>, side = 'after') => {
	const outDir = path.join(tempDir('demo-rec-'), side);
	return runSide({ script: { viewport, ...script }, baseUrl: server.url, outDir, side }).then(
		timeline => ({ timeline, outDir })
	);
};

const stops = (timeline: Timeline) =>
	timeline.events.filter((event): event is StopEvent => event.type === 'stop');

describe('runSide', () => {
	let main: { timeline: Timeline; outDir: string };

	beforeAll(async () => {
		main = await record({
			title: 'Main',
			async run(demo) {
				await demo.goto('/');
				await demo.stop('start', { caption: 'The page', highlight: demo.page.locator('h1') });
				await demo.click(demo.page.locator('#save'));
				await demo.stop('saved');
				await demo.click(demo.page.locator('#load'));
				await demo.stop('loaded');
				await demo.type(demo.page.locator('#name'), 'Lions');
				await demo.press('Control+A');
				await demo.drag(demo.page.locator('#drag'), demo.page.locator('#save'));
				await demo.scroll(demo.page.locator('#bottom'));
				await demo.stop('end', { pause: true, wait: 500 });
			},
		});
	}, 120_000);

	it('keeps a still, an ARIA snapshot and the highlight boxes at each stop', () => {
		const names = stops(main.timeline).map(stop => stop.name);
		expect(names).toEqual(['start', 'saved', 'loaded', 'end']);
		const start = stops(main.timeline)[0];
		expect(start.boxes).toHaveLength(1);
		expect(start.boxes[0].y).toBeGreaterThan(0);
		expect(start.boxes[0].w).toBeGreaterThan(100);
		for (const stop of stops(main.timeline)) {
			expect(existsSync(path.join(main.outDir, stop.still))).toBe(true);
		}
		expect(readFileSync(path.join(main.outDir, 'aria/saved.txt'), 'utf8')).toContain('Saved');
		expect(readFileSync(path.join(main.outDir, 'aria/loaded.txt'), 'utf8')).toContain('Loaded');
	});

	it('keeps overlays out of the page', () => {
		const aria = readFileSync(path.join(main.outDir, 'aria/start.txt'), 'utf8');
		expect(aria).not.toContain('The page');
	});

	it('takes the stop wait, the default wait and the pause', () => {
		const [start, , , end] = stops(main.timeline);
		expect(start).toMatchObject({ wait: 2000, pause: false });
		expect(end).toMatchObject({ wait: 500, pause: true });
	});

	it('marks the slow request as idle', () => {
		const loaded = stops(main.timeline)[2];
		const idle = main.timeline.events.filter(
			(event): event is IdleEvent => event.type === 'idle' && event.until <= loaded.t
		);
		const longest = Math.max(...idle.map(event => event.until - event.t));
		expect(longest).toBeGreaterThan(1200);
	});

	it('moves the cursor over a visible time before each press', () => {
		const down = main.timeline.events.find(event => event.type === 'down');
		expect(down).toBeDefined();
		const path = main.timeline.events.filter(
			(event): event is CursorEvent => event.type === 'cursor' && event.t <= down!.t && event.t > 0
		);
		expect(path.length).toBeGreaterThan(10);
		expect(path.at(-1)!.t - path[0].t).toBeGreaterThan(300);
	});

	it('logs an action caption before the action, with its target, until the action is done', async () => {
		const { timeline } = await record({
			title: 'Say',
			async run(demo) {
				await demo.goto('/');
				await demo.click(demo.page.locator('#save'), { caption: 'Save the team' });
				await demo.stop('saved');
			},
		});
		const say = timeline.events.find(event => event.type === 'say')!;
		const down = timeline.events.find(event => event.type === 'down')!;
		expect(say).toMatchObject({ text: 'Save the team' });
		expect(say.type === 'say' && say.boxes).toHaveLength(1);
		expect(say.t).toBeLessThan(down.t);
		expect(say.type === 'say' && say.until).toBeGreaterThanOrEqual(down.t);
		expect(say.type === 'say' && say.hold).toBeGreaterThanOrEqual(1200);
	}, 60_000);

	it('shows a caption before a navigation', async () => {
		const { timeline } = await record({
			title: 'Goto caption',
			async run(demo) {
				await demo.goto('/');
				await demo.goto('/?second', { caption: 'Open the page again' });
				await demo.stop('again');
			},
		});
		const say = timeline.events.find(event => event.type === 'say');
		expect(say).toMatchObject({ text: 'Open the page again', boxes: [] });
		expect(say!.t).toBeLessThan(stops(timeline)[0].t);
	}, 60_000);

	it('shows a chord as a key badge', () => {
		expect(main.timeline.events).toContainEqual(
			expect.objectContaining({ type: 'key', label: 'Ctrl + A' })
		);
		expect(keyLabel('ControlOrMeta+Shift+ArrowDown')).toMatch(/^(Ctrl|Cmd) \+ Shift \+ Down$/);
	});

	it('encodes a clip as long as the timeline', async () => {
		const ms = await videoDuration(path.join(main.outDir, 'video.mp4'));
		expect(Math.abs(ms - main.timeline.duration)).toBeLessThan(1000 / 30 + 1);
		expect(existsSync(path.join(main.outDir, 'frames'))).toBe(false);
	});

	it('ends the side at its last stop when an action fails', async () => {
		const { timeline } = await record({
			title: 'Missing',
			async run(demo) {
				await demo.goto('/');
				await demo.stop('before-missing');
				await demo.page.locator('#missing').click({ timeout: 500 });
				await demo.stop('never');
			},
		});
		expect(stops(timeline).map(stop => stop.name)).toEqual(['before-missing']);
		expect(timeline.events.at(-1)).toMatchObject({ type: 'fail' });
	}, 60_000);

	it('fails at a duplicate stop name and names it', async () => {
		const { timeline } = await record({
			title: 'Duplicate',
			async run(demo) {
				await demo.goto('/');
				await demo.stop('twice');
				await demo.stop('twice');
			},
		});
		expect(timeline.events.at(-1)).toMatchObject({
			type: 'fail',
			message: 'duplicate stop name "twice"',
		});
	}, 60_000);

	it('takes no time for a highlight that is missing, and boxes every match', async () => {
		const began = performance.now();
		const { timeline } = await record({
			title: 'Highlights',
			async run(demo) {
				await demo.goto('/');
				await demo.stop('missing', { highlight: demo.page.locator('#not-there') });
				await demo.stop('many', { highlight: demo.page.locator('button') });
			},
		});
		expect(performance.now() - began).toBeLessThan(20_000);
		const [missing, many] = stops(timeline);
		expect(missing.boxes).toEqual([]);
		expect(many.boxes).toHaveLength(3);
	}, 60_000);

	it('holds a drag at its target for a stop, then releases it', async () => {
		const { timeline } = await record({
			title: 'Hold',
			async run(demo) {
				await demo.goto('/');
				await demo.drag(demo.page.locator('#drag'), demo.page.locator('#load'), { release: false });
				await demo.stop('held');
				await demo.release();
				await demo.stop('dropped');
			},
		});
		const [held, dropped] = stops(timeline);
		const ups = timeline.events.filter(event => event.type === 'up');
		expect(ups).toHaveLength(1);
		expect(ups[0].t).toBeGreaterThan(held.t);
		expect(ups[0].t).toBeLessThan(dropped.t);
	}, 60_000);

	it('follows a target that moves while the cursor travels, and presses on it', async () => {
		// A late banner pushes the list down once the cursor starts to move, as a
		// page that is still loading does. Its old place then holds another button.
		const page = `
			<div id="top"></div>
			<button id="other" style="display:block;height:40px">Other</button>
			<button id="target" style="display:block;height:40px">Target</button>
			<script>
				window.pressed = [];
				for (const button of document.querySelectorAll('button')) {
					button.addEventListener('click', () => window.pressed.push(button.id));
				}
				// Chromium sends a mousemove of its own when the page changes under a
				// still mouse: the third move is the cursor on its way.
				let moves = 0;
				addEventListener('mousemove', () => {
					if (++moves === 3) {
						document.getElementById('top').style.height = '40px';
					}
				});
			</script>`;
		let pressed: string[] = [];
		const { timeline } = await record({
			title: 'Moving target',
			async run(demo) {
				await demo.goto('/');
				await demo.page.setContent(page);
				await demo.click(demo.page.locator('#target'));
				pressed = await demo.page.evaluate(
					() => (window as unknown as { pressed: string[] }).pressed
				);
				await demo.stop('done');
			},
		});
		expect(pressed).toEqual(['target']);
		const [down] = timeline.events.filter(event => event.type === 'down');
		const last = timeline.events.findLast(event => event.type === 'cursor');
		expect(down).toMatchObject({ x: last?.x, y: last?.y });
	}, 60_000);

	it('fails, and presses nothing, when the target keeps moving', async () => {
		const page = `
			<div id="top"></div>
			<button id="target" style="display:block;height:40px">Target</button>
			<script>
				window.pressed = [];
				document.querySelector('button').addEventListener('click', () => window.pressed.push('target'));
				// Still for longer than Playwright's stable check, and moved before each look.
				let grown = 0;
				setInterval(() => {
					document.getElementById('top').style.height = (grown += 5) + 'px';
				}, 150);
			</script>`;
		let pressed: string[] = [];
		const { timeline } = await record({
			title: 'Restless target',
			async run(demo) {
				await demo.goto('/');
				await demo.page.setContent(page);
				try {
					await demo.click(demo.page.locator('#target'));
				} finally {
					pressed = await demo.page.evaluate(
						() => (window as unknown as { pressed: string[] }).pressed
					);
				}
			},
		});
		expect(pressed).toEqual([]);
		const fail = timeline.events.find(event => event.type === 'fail');
		expect(fail).toMatchObject({ message: expect.stringMatching(/kept moving/) });
	}, 60_000);

	it('paints a masked element over in the still', async () => {
		const plain = await record({
			title: 'No mask',
			async run(demo) {
				await demo.goto('/');
				await demo.stop('page');
			},
		});
		const masked = await record({
			title: 'Mask',
			mask: ['h1'],
			async run(demo) {
				await demo.goto('/');
				await demo.stop('page');
			},
		});
		const a = await readRgba(path.join(plain.outDir, 'stops/page.webp'));
		const b = await readRgba(path.join(masked.outDir, 'stops/page.webp'));
		const box = stops(plain.timeline)[0];
		expect(box).toBeDefined();
		expect(diffStills(a, b).changed).toBeGreaterThan(1000);
	}, 60_000);

	it('settles while a request stays open', async () => {
		const { timeline } = await record({
			title: 'Long request',
			async run(demo) {
				await demo.goto('/');
				await demo.page.evaluate(() => {
					void fetch('/hang');
				});
				await demo.click(demo.page.locator('#save'));
				await demo.stop('saved');
			},
		});
		const idle = timeline.events.filter((event): event is IdleEvent => event.type === 'idle');
		expect(Math.max(...idle.map(event => event.until - event.t))).toBeLessThan(6000);
	}, 60_000);

	it('hides what the script hides, on every page', async () => {
		const { timeline, outDir } = await record({
			title: 'Hide',
			hide: ['#grow'],
			async run(demo) {
				await demo.goto('/');
				await demo.stop('one');
				await demo.goto('/?again');
				await demo.stop('two');
			},
		});
		for (const stop of stops(timeline)) {
			expect(readFileSync(path.join(outDir, stop.aria), 'utf8')).not.toContain('Grow');
		}
	}, 60_000);

	it('ends a failed side where the failed action began', async () => {
		const { timeline } = await record({
			title: 'Fail tail',
			async run(demo) {
				await demo.goto('/');
				await demo.stop('last');
				await demo.page.locator('#missing').click({ timeout: 3000 });
			},
		});
		const fail = timeline.events.at(-1)!;
		expect(fail.type).toBe('fail');
		expect(timeline.duration - fail.t).toBeLessThan(1000);
		expect(timeline.duration).toBeLessThan(stops(timeline)[0].t + 2000);
	}, 60_000);

	it('plays an animation instead of skipping it as idle', async () => {
		const { timeline } = await record({
			title: 'Animation',
			async run(demo) {
				await demo.goto('/');
				await demo.click(demo.page.locator('#grow'));
				await demo.stop('grown');
			},
		});
		const down = timeline.events.find(event => event.type === 'down')!;
		const grown = stops(timeline)[0];
		const idle = timeline.events.filter(
			(event): event is IdleEvent => event.type === 'idle' && event.t >= down.t && event.t < grown.t
		);
		expect(idle).toEqual([]);
		expect(grown.t - down.t).toBeGreaterThan(700);
	}, 60_000);

	it('records a phone: its screen, its touch layout and the script sees it', async () => {
		const outDir = path.join(tempDir('demo-rec-phone-'), 'after');
		const timeline = await runSide({
			script: {
				title: 'Phone',
				async run(demo) {
					await demo.goto('/');
					const coarse = await demo.page.evaluate(() => matchMedia('(pointer: coarse)').matches);
					await demo.click(demo.page.locator('#save'));
					await demo.stop(`${demo.device}-${coarse ? 'coarse' : 'fine'}`);
				},
			},
			baseUrl: server.url,
			outDir,
			side: 'after',
			device: 'phone',
		});
		expect(timeline.viewport).toEqual({ width: 390, height: 844 });
		expect(timeline.device).toBe('phone');
		expect(stops(timeline).map(stop => stop.name)).toEqual(['phone-coarse']);
		const still = await readRgba(path.join(outDir, stops(timeline)[0].still));
		expect([still.width, still.height]).toEqual([390, 844]);
	}, 60_000);

	it('makes a brisk clip shorter than a calm one', async () => {
		const walk = (pace: 'calm' | 'brisk'): Omit<DemoScript, 'viewport'> => ({
			title: pace,
			pace,
			async run(demo) {
				await demo.goto('/');
				await demo.click(demo.page.locator('#save'));
				await demo.type(demo.page.locator('#name'), 'Lions');
				await demo.stop('done');
			},
		});
		const calm = await record(walk('calm'));
		const brisk = await record(walk('brisk'));
		expect(brisk.timeline.duration).toBeLessThan(calm.timeline.duration);
	}, 120_000);

	it('keeps the last action in the clip when a wait outside an action fails', async () => {
		const { timeline } = await record({
			title: 'Wait fails',
			async run(demo) {
				await demo.goto('/');
				await demo.stop('start');
				await demo.click(demo.page.locator('#save'));
				await demo.page.locator('#missing').waitFor({ timeout: 300 });
			},
		});
		const up = timeline.events.find(event => event.type === 'up');
		const fail = timeline.events.find(event => event.type === 'fail')!;
		expect(up).toBeDefined();
		expect(fail.t).toBeGreaterThanOrEqual(up!.t);
	}, 60_000);

	it('keeps the call log of a failure, which names the locator', async () => {
		const { timeline } = await record({
			title: 'Call log',
			async run(demo) {
				await demo.goto('/');
				await demo.page.locator('#not-there').click({ timeout: 300 });
			},
		});
		const fail = timeline.events.find(event => event.type === 'fail');
		expect(fail).toMatchObject({ message: expect.stringContaining('Timeout') });
		expect(fail?.type === 'fail' && fail.detail).toContain('#not-there');
	}, 60_000);

	it('starts the clip at the first action when the script opens the page itself', async () => {
		const { timeline, outDir } = await record({
			title: 'Own goto',
			async run(demo) {
				await demo.page.goto('/');
				await demo.click(demo.page.locator('#save'), { caption: 'Save it' });
				await demo.stop('saved');
			},
		});
		const say = timeline.events.find(event => event.type === 'say');
		const down = timeline.events.find(event => event.type === 'down')!;
		expect(say).toMatchObject({ text: 'Save it' });
		expect(down.t).toBeGreaterThan(0);
		expect(existsSync(path.join(outDir, 'video.mp4'))).toBe(true);
	}, 60_000);

	it('shows an action caption before the cursor starts to move', async () => {
		const { timeline } = await record({
			title: 'Caption first',
			async run(demo) {
				await demo.goto('/');
				await demo.click(demo.page.locator('#save'), { caption: 'Save it' });
			},
		});
		const say = timeline.events.find(event => event.type === 'say')!;
		// The clip opens with one cursor event; the move's own come after the caption.
		const moving = timeline.events.filter(
			event => event.type === 'cursor' && event.t > 100 && event.t < say.t
		);
		expect(moving).toEqual([]);
	}, 60_000);

	it('fails a stop name that is not kebab-case, as it becomes a file name', async () => {
		const { timeline } = await record({
			title: 'Bad name',
			async run(demo) {
				await demo.goto('/');
				await demo.stop('../escape');
			},
		});
		expect(timeline.events.find(event => event.type === 'fail')).toMatchObject({
			type: 'fail',
			message: 'stop name "../escape" must be kebab-case',
		});
	}, 60_000);

	it('shows a chord that ends in + with + as its key', () => {
		expect(keyLabel('Control++')).toBe('Ctrl + +');
		expect(keyLabel('+')).toBe('+');
	});
});
