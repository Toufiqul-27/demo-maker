import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

import { runSide } from '../recorder.ts';
import { buildReport, type ReportData } from '../report.ts';
import type { DemoScript } from '../script.ts';
import { startServer, type TestServer } from './fixtures/server.ts';
import { tempDirs } from './tempDir.ts';

const tempDir = tempDirs();
let before: TestServer;
let after: TestServer;

beforeAll(async () => {
	before = await startServer('before', 100);
	after = await startServer('after', 100);
});
afterAll(async () => {
	await before.close();
	await after.close();
});

const viewport = { width: 640, height: 400 };

const ATTACK = '</script><img src=x onerror="window.attacked=1">';

const dataOf = (html: string) =>
	JSON.parse(
		/<script id="demo-data" type="application\/json">(.*?)<\/script>/s.exec(html)![1]
	) as ReportData;

describe('the share page', () => {
	let runDir: string;
	let share: string;

	beforeAll(async () => {
		runDir = tempDir('demo-share-');
		const script: DemoScript = {
			title: 'Leaks',
			viewport,
			async run(demo) {
				await demo.goto('/');
				await demo.click(demo.page.locator('#save'), { caption: `Save ${ATTACK}` });
				await demo.stop('saved', { caption: `Saved ${ATTACK}`, reason: 'The secret reason' });
				if (demo.side === 'after') {
					await demo.page.locator('#missing').click({ timeout: 300 });
				}
			},
		};
		await runSide({
			script,
			baseUrl: before.url,
			outDir: path.join(runDir, 'before'),
			side: 'before',
		});
		await runSide({
			script,
			baseUrl: after.url,
			outDir: path.join(runDir, 'after'),
			side: 'after',
		});
		await buildReport({
			runDir,
			run: { commits: { after: 'c0ffee1234567890' }, label: 'The internal label' },
		});
		share = readFileSync(path.join(runDir, 'report', 'share', 'index.html'), 'utf8');
	}, 120_000);

	it('leaves out the base URL, the failure, the reason, the commits and the label', () => {
		const internal = readFileSync(path.join(runDir, 'report', 'index.html'), 'utf8');
		const json = JSON.stringify(dataOf(share));
		for (const secret of [
			before.url,
			after.url,
			'#missing',
			'Timeout',
			'The secret reason',
			'c0ffee1234567890',
			'The internal label',
			'"verdict"',
		]) {
			// The internal page has each one, so the test would see a leak.
			expect(JSON.stringify(dataOf(internal))).toContain(secret.replace('"verdict"', 'verdict'));
			expect(json).not.toContain(secret);
			expect(share).not.toContain(secret.startsWith('http') ? secret : '\u0000');
		}
		const data = dataOf(share);
		expect(data.run).toEqual({});
		expect(data.sides.flatMap(side => side.timeline.events.map(event => event.type))).not.toContain(
			'fail'
		);
	});

	it('runs only its own script, and shows an attack in a caption as text', async () => {
		expect(share).toContain('http-equiv="Content-Security-Policy"');
		const browser = await chromium.launch();
		try {
			for (const file of [
				path.join(runDir, 'report', 'share', 'index.html'),
				path.join(runDir, 'report', 'index.html'),
			]) {
				const page = await browser.newPage();
				const errors: string[] = [];
				page.on('pageerror', error => errors.push(error.message));
				await page.goto(`file://${file}`);
				await page.locator('.play').waitFor();
				expect(await page.evaluate(() => 'attacked' in window)).toBe(false);
				expect(await page.locator('img[src="x"]').count()).toBe(0);
				expect(errors).toEqual([]);
				await page.close();
			}
		} finally {
			await browser.close();
		}
	}, 60_000);
});

describe('stops.json', () => {
	it('changes only the wait, pause, caption and reason of a stop', async () => {
		const runDir = tempDir('demo-override-');
		const script: DemoScript = {
			title: 'Override',
			viewport,
			kind: 'feature',
			async run(demo) {
				await demo.goto('/');
				await demo.stop('start');
				await demo.stop('second', { caption: 'Kept' });
			},
		};
		await runSide({ script, baseUrl: after.url, outDir: path.join(runDir, 'demo'), side: 'after' });
		const overrides = {
			start: { caption: 'New caption', name: '../../escaped', still: '../../x.webp' },
			// A hand edit that is no object changes nothing, and breaks nothing.
			second: 5,
		} as Parameters<typeof buildReport>[0]['overrides'];
		await buildReport({ runDir, overrides });
		const data = dataOf(readFileSync(path.join(runDir, 'report', 'index.html'), 'utf8'));
		const stops = data.sides[0].timeline.events.filter(event => event.type === 'stop');
		expect(stops[0]).toMatchObject({
			name: 'start',
			caption: 'New caption',
			still: 'stops/start.webp',
		});
		expect(stops[1]).toMatchObject({ name: 'second', caption: 'Kept' });
	}, 60_000);
});

describe('buildReport', () => {
	it('names a missing after side, and does not report before as a single clip', async () => {
		const runDir = tempDir('demo-half-');
		const script: DemoScript = {
			title: 'Half',
			viewport,
			async run(demo) {
				await demo.goto('/');
				await demo.stop('start');
			},
		};
		await runSide({
			script,
			baseUrl: before.url,
			outDir: path.join(runDir, 'before'),
			side: 'before',
		});
		await expect(buildReport({ runDir })).rejects.toThrow('no after/timeline.json');
		expect(existsSync(path.join(runDir, 'report'))).toBe(false);
	}, 60_000);
});
