// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { copyFileSync, cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

import { runSide } from '../recorder.ts';
import { buildReport, type ReportData, stopOrder, writeShare } from '../report.ts';
import type { DemoScript } from '../script.ts';
import { ariaOf, stillOf, stopsOf, type Timeline } from '../timeline.ts';
import { startServer } from './fixtures/server.ts';
import { covered, saveCovered } from './playerCoverage.ts';
import { tempDirs } from './tempDir.ts';

const tempDir = tempDirs();

const script: DemoScript = {
	title: 'Report test',
	viewport: { width: 800, height: 500 },
	wait: 600,
	async run(demo) {
		await demo.goto('/');
		await demo.click(demo.page.locator('#save'));
		await demo.stop('saved', { highlight: demo.page.locator('#status') });
		await demo.click(demo.page.locator('#load'), { caption: 'Load the data' });
		await demo.stop('loaded');
		if (demo.side === 'after') {
			await demo.stop('only-after');
		}
		await demo.stop('end', { pause: true });
		await demo.stop('done', { caption: 'All done' });
	},
};

const overrides = { saved: { caption: 'Override caption', reason: 'The label is longer' } };

let runDir: string;
let report: string;
let browser: Browser;
const timelines: Record<string, Timeline> = {};

beforeAll(async () => {
	runDir = tempDir('demo-report-');
	// After loads slower, so the two sides reach `loaded` at different times.
	const sides = [
		['before', await startServer('before', 300)],
		['before2', await startServer('before', 300)],
		['after', await startServer('after', 1800)],
	] as const;
	for (const [side, server] of sides) {
		timelines[side] = await runSide({
			script,
			baseUrl: server.url,
			outDir: path.join(runDir, side),
			side,
		});
		await server.close();
	}
	report = await buildReport({ runDir, overrides });
	browser = await chromium.launch();
}, 240_000);

afterAll(async () => {
	await saveCovered();
	await browser?.close();
});

const reportData = (): ReportData => {
	const html = readFileSync(report, 'utf8');
	const json = html.match(/<script id="demo-data" type="application\/json">(.*?)<\/script>/s)![1];
	return JSON.parse(json) as ReportData;
};

const open = async (realTime = false): Promise<Page> => {
	const page = await covered(await browser.newPage({ viewport: { width: 1400, height: 900 } }));
	await page.goto(`file://${report}`);
	await page
		.locator('video')
		.first()
		.evaluate(
			video =>
				(video as HTMLVideoElement).readyState >= 1 ||
				new Promise(resolve => video.addEventListener('loadedmetadata', resolve, { once: true }))
		);
	if (realTime) {
		await page.getByLabel('Real time').check();
	}
	return page;
};

const timeline = (side: string) => timelines[side]!;

const lanes = (page: Page) =>
	page.locator('video').evaluateAll(videos =>
		videos.map(video => ({
			t: (video as HTMLVideoElement).currentTime * 1000,
			paused: (video as HTMLVideoElement).paused,
		}))
	);

describe('buildReport', () => {
	it('orders stops of both sides and marks the new one', () => {
		const data = reportData();
		expect(data.rows.map(row => [row.name, row.status])).toEqual([
			['saved', 'explained'],
			['loaded', 'unexplained'],
			['only-after', 'new'],
			['end', 'unexplained'],
			['done', 'unexplained'],
		]);
		expect(data.verdict).toEqual({
			unchanged: 0,
			explained: 1,
			unexplained: 3,
			added: 1,
			removed: 0,
			unreached: 0,
		});
	});

	it('takes caption and reason overrides without a new recording', () => {
		const saved = reportData().rows[0];
		expect(saved).toMatchObject({ caption: 'Override caption', reason: 'The label is longer' });
		expect(saved.aria?.lines).toContainEqual({
			kind: '+',
			text: expect.stringContaining('Save team'),
		});
	});

	it('marks the stops a failed side did not reach, and counts them', async () => {
		const copy = tempDir('demo-report-fail-');
		cpSync(runDir, copy, { recursive: true });
		const timeline = JSON.parse(
			readFileSync(path.join(copy, 'after', 'timeline.json'), 'utf8')
		) as Timeline;
		const loaded = stopsOf(timeline).find(stop => stop.name === 'loaded')!;
		timeline.events = [
			...timeline.events.filter(event => event.t <= loaded.t),
			{ type: 'fail', t: loaded.t + 1, message: 'Timeout' },
		];
		writeFileSync(path.join(copy, 'after', 'timeline.json'), JSON.stringify(timeline));
		const html = readFileSync(await buildReport({ runDir: copy }), 'utf8');
		const data = JSON.parse(
			html.match(/<script id="demo-data" type="application\/json">(.*?)<\/script>/s)![1]
		) as ReportData;
		expect(data.rows.find(row => row.name === 'end')).toMatchObject({
			status: 'unreached',
			unreached: 'after',
		});
		expect(data.verdict?.unreached).toBe(2);
	});

	it('puts a before-only stop after its predecessor', () => {
		expect(stopOrder(['a', 'gone', 'b'], ['a', 'b', 'new'])).toEqual(['a', 'gone', 'b', 'new']);
		expect(stopOrder(['gone', 'a'], ['a'])).toEqual(['gone', 'a']);
	});
});

describe('player', () => {
	it('holds at a stop with its caption, then goes on after the wait', async () => {
		const page = await open();
		await page.keyboard.press('Space');
		const caption = page.locator('.caption', { hasText: 'Override caption' }).first();
		await caption.waitFor({ timeout: 15_000 });
		const savedAt = stopsOf(timelines.after).find(stop => stop.name === 'saved')!.t;
		const [, after] = await lanes(page);
		expect(after.paused).toBe(true);
		expect(Math.abs(after.t - savedAt)).toBeLessThan(80);
		await caption.waitFor({ state: 'hidden', timeout: 3000 });
		await page.close();
	}, 60_000);

	it('keeps the faster side waiting at a stop until the slower side arrives', async () => {
		const page = await open(true);
		// Space on the focused checkbox toggles it, so press the button.
		await page.getByRole('button', { name: 'Play' }).click();
		const beforeLoaded = stopsOf(timelines.before).find(stop => stop.name === 'loaded')!.t;
		const afterLoaded = stopsOf(timelines.after).find(stop => stop.name === 'loaded')!.t;
		let sawWaiting = false;
		const deadline = Date.now() + 20_000;
		while (Date.now() < deadline && !sawWaiting) {
			const [before, after] = await lanes(page);
			sawWaiting =
				before.paused &&
				Math.abs(before.t - beforeLoaded) < 80 &&
				!after.paused &&
				after.t < afterLoaded - 200 &&
				(await page.locator('.waiting:not([hidden])', { hasText: 'Waiting for after' }).count()) ===
					1;
			await page.waitForTimeout(40);
		}
		expect(sawWaiting).toBe(true);
		await expect
			.poll(() => page.locator('[aria-live]').textContent())
			.toContain('Waiting for after.');
		await page.close();
	}, 60_000);

	it('skips load time and says how much', async () => {
		const page = await open();
		await page.keyboard.press('Space');
		await expect(
			page.locator('.skipped:not([hidden])').first().textContent({ timeout: 20_000 })
		).resolves.toMatch(/^Skipped \d+\.\d s$/);
		await page.close();
	}, 60_000);

	it('moves a playhead across the steps, also while a step holds', async () => {
		const page = await open();
		await page.getByRole('button', { name: 'saved', exact: true }).click();
		await page.getByRole('button', { name: 'Play' }).click();
		const left = () =>
			page
				.locator('.playhead')
				.evaluate(element => parseFloat((element as HTMLElement).style.left));
		const first = await left();
		await page.waitForTimeout(250);
		const second = await left();
		expect(second).toBeGreaterThan(first);
		await page.close();
	}, 60_000);

	it('sizes each step by its playback time, and shows the step on hover', async () => {
		const page = await open();
		const widths = await page
			.locator('.segment-item')
			.evaluateAll(items => items.map(item => item.getBoundingClientRect().width));
		expect(new Set(widths.map(width => Math.round(width))).size).toBeGreaterThan(1);
		await page.getByRole('button', { name: 'saved', exact: true }).hover();
		await expect(page.locator('.tip:not([hidden])').textContent()).resolves.toBe(
			'1. Override caption'
		);
		await page.close();
	}, 60_000);

	it('goes on when the browser drops a play after a caption hold', async () => {
		const page = await covered(await browser.newPage({ viewport: { width: 1400, height: 900 } }));
		// Drop the first play() that comes after a caption hold, as a browser can
		// when a seek is still pending.
		await page.addInitScript(() => {
			const play = HTMLMediaElement.prototype.play;
			let dropped = false;
			HTMLMediaElement.prototype.play = function () {
				const holding = [...document.querySelectorAll('.caption:not([hidden]) .caption-text')].some(
					element => element.textContent === 'Load the data'
				);
				if (holding && !dropped) {
					dropped = true;
					return Promise.reject(new DOMException('interrupted', 'AbortError'));
				}
				return play.call(this);
			};
		});
		await page.goto(`file://${report}`);
		await page.getByRole('button', { name: 'Play' }).click();
		await page
			.locator('.caption', { hasText: 'Load the data' })
			.first()
			.waitFor({ timeout: 15_000 });
		await page
			.getByRole('button', { name: 'end' })
			.and(page.locator('.current'))
			.waitFor({ timeout: 20_000 });
		await page.close();
	}, 60_000);

	it('plays from the start to the end with no seek', async () => {
		const page = await covered(await browser.newPage({ viewport: { width: 1400, height: 900 } }));
		await page.addInitScript(() => {
			(window as unknown as { seeks: number }).seeks = 0;
			document.addEventListener(
				'seeking',
				() => (window as unknown as { seeks: number }).seeks++,
				true
			);
		});
		await page.goto(`file://${report}`);
		await page.getByRole('button', { name: 'Play' }).click();
		await page.locator('.caption .hint:not([hidden])').first().waitFor({ timeout: 40_000 });
		await expect(page.evaluate(() => (window as unknown as { seeks: number }).seeks)).resolves.toBe(
			0
		);
		await page.close();
	}, 60_000);

	it('never moves a clip or the playhead back while it plays', async () => {
		const page = await open();
		await page.getByRole('button', { name: 'Play' }).click();
		const samples: { t: number[]; head: number }[] = [];
		while (!(await page.locator('.caption .hint:not([hidden])').count())) {
			samples.push(
				await page.evaluate(() => ({
					t: [...document.querySelectorAll('video')].map(video => video.currentTime * 1000),
					head: parseFloat((document.querySelector('.playhead') as HTMLElement).style.left),
				}))
			);
			await page.waitForTimeout(40);
		}
		for (let i = 1; i < samples.length; i++) {
			expect(samples[i].head).toBeGreaterThanOrEqual(samples[i - 1].head);
			samples[i].t.forEach((t, lane) => expect(t).toBeGreaterThanOrEqual(samples[i - 1].t[lane]));
		}
		// The playhead moves whenever a clip moves: no stall after a hold.
		let still = 0;
		let longest = 0;
		for (let i = 1; i < samples.length; i++) {
			const moved = samples[i].t.some((t, lane) => t > samples[i - 1].t[lane]);
			still = moved && samples[i].head === samples[i - 1].head ? still + 1 : 0;
			longest = Math.max(longest, still);
		}
		expect(longest).toBeLessThan(3);
		await page.close();
	}, 60_000);

	it('says in the frame how to go on from a pause stop', async () => {
		const page = await open();
		await page.getByRole('button', { name: 'end' }).click();
		await page.locator('.caption .hint:not([hidden])').first().waitFor();
		await page.close();
	}, 60_000);

	it('holds before an action to show its caption, then does it', async () => {
		const page = await open();
		const say = timeline('after').events.find(event => event.type === 'say')!;
		const down = timeline('after').events.filter(event => event.type === 'down')[1];
		await page.keyboard.press('Space');
		// The caption also shows while the action plays; look for the moment it holds.
		const held = page.waitForFunction(
			() => {
				const video = document.querySelectorAll('video')[1] as HTMLVideoElement;
				const shown = [...document.querySelectorAll('.caption:not([hidden]) .caption-text')].some(
					element => element.textContent === 'Load the data'
				);
				return shown && video.paused ? video.currentTime * 1000 : false;
			},
			undefined,
			{ timeout: 20_000, polling: 'raf' }
		);
		const at = Number(await (await held).jsonValue());
		expect(at).toBeLessThan(down.t);
		expect(Math.abs(at - say.t)).toBeLessThan(80);
		await page.close();
	}, 60_000);

	it('writes a share page with the clips and captions only', async () => {
		const share = path.join(tempDir('demo-report-share-'), 'share');
		writeShare(runDir, share, overrides);
		const html = readFileSync(path.join(share, 'index.html'), 'utf8');
		expect(existsSync(path.join(share, 'before.mp4'))).toBe(true);
		expect(existsSync(path.join(share, 'after.mp4'))).toBe(true);
		expect(html).not.toContain('The label is longer');
		expect(html).not.toContain('only-after');
		expect(html).not.toContain('stops/');
		expect(html).not.toContain('status.js');
		const page = await covered(await browser.newPage());
		await page.goto(`file://${path.join(share, 'index.html')}`);
		await expect(page.locator('.rows').count()).resolves.toBe(0);
		await expect(page.locator('main').count()).resolves.toBe(1);
		await expect(page.locator('.segment').first().textContent()).resolves.toBe('1');
		await expect(page.locator('.transcript li').allTextContents()).resolves.toEqual([
			'Override caption',
			'Load the data',
			'No caption',
			'No caption',
			'All done',
		]);
		await page.getByRole('button', { name: '1. Override caption', exact: true }).click();
		await page.locator('.caption', { hasText: 'Override caption' }).first().waitFor();
		await page.close();
	}, 60_000);

	it('waits at a pause stop until the viewer continues', async () => {
		const page = await open();
		await page.getByRole('button', { name: 'end' }).click();
		const prompt = page.locator('.caption .hint:not([hidden])');
		await prompt.waitFor();
		await page.waitForTimeout(1500);
		await expect(prompt.count()).resolves.toBe(1);
		// The click on the step gave the player focus, so Space does not press the step again.
		await page.keyboard.press('Space');
		await prompt.waitFor({ state: 'hidden' });
		await page.getByRole('button', { name: 'Replay' }).waitFor({ timeout: 10_000 });
		await page.close();
	}, 60_000);

	it('turns the play button into a replay button at the end, and back on a jump', async () => {
		const page = await open();
		await page.getByRole('button', { name: 'end' }).click();
		await page.getByRole('button', { name: 'Continue' }).click();
		const replay = page.getByRole('button', { name: 'Replay' });
		await replay.waitFor({ timeout: 10_000 });
		const icon = () =>
			page.locator('.play').evaluate(button => getComputedStyle(button, '::before').maskImage);
		await expect(icon()).resolves.toContain('svg');
		await page.getByRole('button', { name: 'saved', exact: true }).click();
		await page.getByRole('button', { name: 'Play' }).waitFor();
		await expect(icon()).resolves.toBe('none');
		await page.close();
	}, 60_000);

	it('goes on from a pause stop with no jump of the playhead', async () => {
		const page = await open();
		await page.getByRole('button', { name: 'end' }).click();
		await page.getByRole('button', { name: 'Continue' }).waitFor();
		const head = () =>
			page
				.locator('.playhead')
				.evaluate(element => parseFloat((element as HTMLElement).style.left));
		// The playhead moves on the next animation frame after the jump.
		await page.waitForTimeout(200);
		const before = await head();
		expect(before).toBeGreaterThan(50);
		await page.keyboard.press('Space');
		await page.waitForTimeout(100);
		const after = await head();
		expect(after).toBeGreaterThanOrEqual(before);
		expect(after - before).toBeLessThan(2);
		await page.close();
	}, 60_000);

	it('does not wait at a pause on the last stop: the end waits', async () => {
		const copy = tempDir('demo-report-last-pause-');
		cpSync(runDir, copy, { recursive: true });
		const file = await buildReport({ runDir: copy, overrides: { done: { pause: true } } });
		const page = await covered(await browser.newPage({ viewport: { width: 1400, height: 900 } }));
		await page.goto(`file://${file}`);
		await page.getByRole('button', { name: 'done' }).click();
		await page.getByRole('button', { name: 'Play' }).click();
		await page.getByRole('button', { name: 'Replay' }).waitFor({ timeout: 10_000 });
		await expect(page.locator('.caption .hint:not([hidden])').count()).resolves.toBe(0);
		await page.close();
	}, 60_000);

	it('stays on the view of the last stop at the end', async () => {
		const page = await open();
		const done = page.getByRole('button', { name: 'done', exact: true });
		await done.click();
		await page.getByRole('button', { name: 'Play' }).click();
		await page.getByRole('button', { name: 'Replay' }).waitFor({ timeout: 10_000 });
		await page.waitForTimeout(300);
		await expect(
			page.locator('.caption:not([hidden])', { hasText: 'All done' }).count()
		).resolves.toBe(2);
		await expect(done.getAttribute('class')).resolves.toContain('current');
		// The playhead at the end must not make the timeline scroll: a scroll bar would grow the bar.
		await expect(
			page.locator('.timeline-box').evaluate(box => box.scrollWidth - box.clientWidth)
		).resolves.toBe(0);
		await page.close();
	}, 60_000);

	it('resets the play button when the viewer leaves a pause stop by a jump', async () => {
		const page = await open();
		await page.getByRole('button', { name: 'end' }).click();
		await page.getByRole('button', { name: 'Continue' }).waitFor();
		await page.getByRole('button', { name: 'Previous stop' }).click();
		await page.getByRole('button', { name: 'Play' }).waitFor();
		await page.close();
	}, 60_000);

	it('plays slower or faster at the chosen speed', async () => {
		const page = await open();
		await page.getByLabel('Speed').selectOption('0.5');
		await page.getByRole('button', { name: 'Play' }).click();
		const rates = () =>
			page
				.locator('video')
				.evaluateAll(videos => videos.map(video => (video as HTMLVideoElement).playbackRate));
		await expect(rates()).resolves.toEqual([0.5, 0.5]);
		await page.locator('body').press('>');
		await expect(page.getByLabel('Speed').inputValue()).resolves.toBe('0.75');
		await expect(rates()).resolves.toEqual([0.75, 0.75]);
		await page.close();
	}, 60_000);

	it('opens at the step that the link names, and links to the step it shows', async () => {
		const page = await covered(await browser.newPage({ viewport: { width: 1400, height: 900 } }));
		await page.goto(`file://${report}#step-2`);
		const loaded = page.getByRole('button', { name: 'loaded', exact: true });
		await loaded.and(page.locator('.current')).waitFor();
		const at = stopsOf(timeline('after')).find(stop => stop.name === 'loaded')!.t;
		await expect.poll(async () => (await lanes(page))[1].t).toBeCloseTo(at, -1);
		await page.getByRole('button', { name: 'saved', exact: true }).click();
		await expect(page.evaluate(() => location.hash)).resolves.toBe('#step-1');
		await page.close();
	}, 60_000);

	it('shows the clips and controls full screen', async () => {
		const page = await open();
		await page.getByRole('button', { name: 'Full screen' }).click();
		await page.getByRole('button', { name: 'Exit full screen' }).waitFor();
		await expect(
			page.evaluate(() => document.fullscreenElement?.classList.contains('player'))
		).resolves.toBe(true);
		await page.close();
	}, 60_000);

	it('fits a phone: no sideways scroll, every control inside, the touch hint', async () => {
		const context = await browser.newContext({
			viewport: { width: 360, height: 740 },
			hasTouch: true,
			isMobile: true,
		});
		const page = await covered(await context.newPage());
		await page.goto(`file://${report}`);
		const layout = await page.evaluate(() => ({
			sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
			outside: [...document.querySelectorAll('.transport button, .transport select')].filter(
				element => {
					const box = element.getBoundingClientRect();
					return box.left < 0 || box.right > innerWidth;
				}
			).length,
		}));
		expect(layout).toEqual({ sideways: 0, outside: 0 });
		await page.getByRole('button', { name: 'end' }).tap();
		await expect(page.locator('.caption .hint .touch').first().textContent()).resolves.toBe(
			'Tap play to continue'
		);
		await page.locator('.caption .hint .touch').first().waitFor();
		await expect(page.locator('.caption .hint:not([hidden])').count()).resolves.toBe(1);
		await saveCovered();
		await context.close();
	}, 60_000);

	it('lists every caption in a transcript, and says each new caption once', async () => {
		const page = await open();
		await expect(page.locator('main').count()).resolves.toBe(1);
		await expect(page.locator('.transcript li').allTextContents()).resolves.toEqual([
			'savedOverride caption',
			'loadedLoad the data',
			'only-after',
			'end',
			'doneAll done',
		]);
		const live = page.locator('[aria-live]');
		await expect(live.count()).resolves.toBe(1);
		await page.evaluate(() => {
			const said: string[] = [];
			(window as unknown as { said: string[] }).said = said;
			const region = document.querySelector('[aria-live]')!;
			new MutationObserver(() => said.push(region.textContent ?? '')).observe(region, {
				childList: true,
			});
		});
		await page.keyboard.press('Space');
		await expect.poll(() => live.textContent(), { timeout: 15_000 }).toContain('Override caption.');
		await page.getByRole('button', { name: 'Continue' }).waitFor({ timeout: 20_000 });
		const said = await page.evaluate(() => (window as unknown as { said: string[] }).said);
		// Both sides show each caption: it is said once.
		expect(said.filter(text => text.includes('Load the data.'))).toHaveLength(1);
		expect(said.filter(text => text.includes('Override caption.'))).toHaveLength(1);
		await page.close();
	}, 60_000);

	it('says the prompt at a pause stop', async () => {
		const page = await open();
		await page.getByRole('button', { name: 'end' }).click();
		await expect
			.poll(() => page.locator('[aria-live]').textContent())
			.toBe('Press Space to continue.');
		await page.close();
	}, 60_000);

	it('lets Space and Enter activate a focused button, not the playback', async () => {
		const page = await open();
		const next = page.getByRole('button', { name: 'Next stop' });
		await next.focus();
		await page.keyboard.press('Space');
		const saved = page.getByRole('button', { name: 'saved', exact: true });
		await expect(saved.getAttribute('aria-current')).resolves.toBe('step');
		await page.keyboard.press('Enter');
		const loaded = page.getByRole('button', { name: 'loaded', exact: true });
		await expect(loaded.getAttribute('aria-current')).resolves.toBe('step');
		await expect(saved.getAttribute('aria-current')).resolves.toBe(null);
		await page.getByRole('button', { name: 'done', exact: true }).focus();
		await page.keyboard.press('Space');
		await expect(
			page.getByRole('button', { name: 'done', exact: true }).getAttribute('aria-current')
		).resolves.toBe('step');
		await page.getByRole('button', { name: 'Play' }).waitFor();
		await expect(lanes(page)).resolves.toMatchObject([{ paused: true }, { paused: true }]);
		const summary = page.locator('summary').first();
		await summary.focus();
		await page.keyboard.press('Space');
		await expect
			.poll(() => summary.evaluate(element => element.parentElement!.hasAttribute('open')))
			.toBe(true);
		await page.getByRole('button', { name: 'Play' }).waitFor();
		await page.close();
	}, 60_000);

	it('ignores the one-key shortcuts outside the player and in its fields', async () => {
		const page = await open();
		const speedValue = () => page.getByLabel('Speed').inputValue();
		await page.locator('summary').first().focus();
		await page.keyboard.press('>');
		await page.keyboard.press('f');
		await page.keyboard.press('ArrowRight');
		await expect(speedValue()).resolves.toBe('1');
		await expect(page.evaluate(() => document.fullscreenElement)).resolves.toBe(null);
		await expect(page.locator('.segment[aria-current]').count()).resolves.toBe(0);
		await page.getByLabel('Real time').focus();
		await page.keyboard.press('<');
		await expect(speedValue()).resolves.toBe('1');
		await page.locator('.stage').click();
		await page.keyboard.press('<');
		await expect(speedValue()).resolves.toBe('0.75');
		await page.close();
	}, 60_000);

	it('links a verdict count to its first stop, and a zero count to nothing', async () => {
		const page = await open();
		await expect(page.locator('.verdict a[href="#stop-"]').count()).resolves.toBe(0);
		await expect(page.locator('.verdict span', { hasText: '0 unchanged' }).count()).resolves.toBe(
			1
		);
		await expect(
			page.locator('.verdict a', { hasText: '1 explained' }).getAttribute('href')
		).resolves.toBe('#stop-saved');
		await page.close();
	}, 60_000);

	it('keeps many steps inside a phone screen, with full labels and names', async () => {
		const copy = tempDir('demo-report-many-');
		cpSync(path.join(runDir, 'after'), path.join(copy, 'demo'), { recursive: true });
		const file = path.join(copy, 'demo', 'timeline.json');
		const many = JSON.parse(readFileSync(file, 'utf8')) as Timeline;
		const [first] = stopsOf(many);
		const steps = Array.from({ length: 16 }, (_, i) => {
			const name = `step-${i + 1}`;
			// Each stop has its own still and snapshot, as the recorder names them.
			copyFileSync(path.join(copy, 'demo', first.still), path.join(copy, 'demo', stillOf(name)));
			copyFileSync(path.join(copy, 'demo', first.aria), path.join(copy, 'demo', ariaOf(name)));
			return {
				...first,
				name,
				still: stillOf(name),
				aria: ariaOf(name),
				t: Math.round((many.duration * (i + 1)) / 17),
				pause: false,
				caption: i === 1 ? undefined : `Caption ${i + 1}`,
			};
		});
		many.events = [...many.events.filter(event => event.type !== 'stop'), ...steps].sort(
			(a, b) => a.t - b.t
		);
		writeFileSync(file, JSON.stringify(many));
		const report = await buildReport({ runDir: copy });
		const shared = writeShare(copy, path.join(copy, 'share'));
		const context = await browser.newContext({
			viewport: { width: 320, height: 640 },
			hasTouch: true,
			isMobile: true,
		});
		for (const url of [report, shared]) {
			const page = await covered(await context.newPage());
			await page.goto(`file://${url}#step-16`);
			await expect
				.poll(() => page.locator('.segment').nth(15).getAttribute('aria-current'))
				.toBe('step');
			const layout = await page.evaluate(() => ({
				sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
				clipped: [...document.querySelectorAll('.segment-label')].filter(
					label => label.scrollWidth > label.clientWidth && /^\d+$/.test(label.textContent!)
				).length,
				transcript: document.querySelectorAll('.transcript li').length,
			}));
			expect(layout).toEqual({ sideways: 0, clipped: 0, transcript: 16 });
			await page.close();
		}
		const share = await covered(await context.newPage());
		await share.goto(`file://${shared}`);
		const names = await share
			.locator('.segment')
			.evaluateAll(buttons =>
				buttons.map(button => [button.textContent, button.getAttribute('aria-label')])
			);
		for (const [label, name] of names) {
			expect(name!.startsWith(`${label}. `) || name === `Step ${label}`).toBe(true);
		}
		expect(names[1]).toEqual(['2', 'Step 2']);
		await expect(share.locator('.segment').nth(1).getAttribute('data-tip')).resolves.toBe('Step 2');
		await saveCovered();
		await context.close();
	}, 60_000);
});
