// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vite-plus/test';

import { main } from '../cli.ts';
import { runSide } from '../recorder.ts';
import { buildReport, type ReportData, writeShare } from '../report.ts';
import type { DemoScript } from '../script.ts';
import { startServer, type TestServer } from './fixtures/server.ts';
import { covered, saveCovered } from './playerCoverage.ts';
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

/** A stop name: the share page names a stop by its number only. */
const STOP = 'secret-stop-name';

const dataOf = (html: string) =>
	JSON.parse(
		/<script id="demo-data" type="application\/json">(.*?)<\/script>/s.exec(html)![1]
	) as ReportData;

/** What a command wrote to stderr, and what it returned or threw. */
const quietly = async (run: () => Promise<unknown>) => {
	let stderr = '';
	const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
	const err = vi.spyOn(process.stderr, 'write').mockImplementation(chunk => {
		stderr += String(chunk);
		return true;
	});
	try {
		return { result: await run().catch((error: unknown) => error), stderr };
	} finally {
		out.mockRestore();
		err.mockRestore();
	}
};

describe('the share page of a run', () => {
	let runDir: string;
	let shareDir: string;
	let share: string;

	beforeAll(async () => {
		runDir = tempDir('demo-share-');
		const script: DemoScript = {
			title: 'Leaks',
			viewport,
			async run(demo) {
				await demo.goto('/');
				await demo.click(demo.page.locator('#save'), { caption: `Save ${ATTACK}` });
				await demo.stop(STOP, { caption: `Saved ${ATTACK}`, reason: 'The secret reason' });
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
		shareDir = path.join(tempDir('demo-share-out-'), 'share');
		share = readFileSync(writeShare(runDir, shareDir), 'utf8');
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

	it('holds no stills, diffs, ARIA snapshots or stop names', () => {
		const internal = JSON.stringify(
			dataOf(readFileSync(path.join(runDir, 'report', 'index.html'), 'utf8'))
		);
		const json = JSON.stringify(dataOf(share));
		for (const secret of [STOP, 'stops/', '.webp', 'diff/', '"aria":{']) {
			expect(internal).toContain(secret);
			expect(json).not.toContain(secret);
		}
		expect(share).not.toContain(STOP);
		expect(readdirSync(shareDir).sort()).toEqual(['after.mp4', 'before.mp4', 'index.html']);
		expect(dataOf(share).rows.map(row => row.name)).toEqual(['s1']);
	});

	it('runs only its own script, and shows an attack in a caption as text', async () => {
		expect(share).toContain('http-equiv="Content-Security-Policy"');
		const browser = await chromium.launch();
		try {
			for (const file of [
				path.join(shareDir, 'index.html'),
				path.join(runDir, 'report', 'index.html'),
			]) {
				const page = await covered(await browser.newPage());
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
			await saveCovered();
			await browser.close();
		}
	}, 60_000);
});

describe('the share command', () => {
	let dir: string;
	let demoDir: string;
	let shareDir: string;
	let recorded: { result: unknown; stderr: string };
	let shared: { result: unknown; stderr: string };

	beforeAll(async () => {
		dir = tempDir('demo-share-cmd-');
		const script = path.join(dir, 'demo.ts');
		// The phone run fails, so the share page has only the laptop run.
		writeFileSync(
			script,
			`export default { title: 'Shared', kind: 'feature', sizes: ['640x400', 'phone'], async run(demo) { await demo.goto('/'); await demo.stop('${STOP}', { caption: 'Seen', reason: 'The secret reason' }); if (demo.size.touch) { await demo.page.locator('#missing').click({ timeout: 300 }); } } };\n`
		);
		demoDir = path.join(dir, 'out');
		recorded = await quietly(() =>
			main(['record', script, '--after', after.url, '--out', demoDir])
		);
		shareDir = path.join(dir, 'share');
		shared = await quietly(() => main(['share', demoDir, '--out', shareDir]));
	}, 120_000);

	it('leaves out a failed run, and says so', () => {
		expect(recorded.result).toBe(1);
		expect(shared.result).toBe(0);
		const failed = path.join(demoDir, 'main', 'phone');
		expect(shared.stderr).toContain(`${failed} failed, so the share page leaves it out`);
		expect(existsSync(path.join(shareDir, 'main', '640x400', 'index.html'))).toBe(true);
		expect(existsSync(path.join(shareDir, 'main', '640x400', 'demo.mp4'))).toBe(true);
		expect(existsSync(path.join(shareDir, 'main', 'phone'))).toBe(false);
		const index = readFileSync(path.join(shareDir, 'index.html'), 'utf8');
		expect(index).toContain('main/640x400/index.html');
		expect(index).not.toContain('phone');
	});

	it('holds no stills, diffs, reasons, base URL or stop names, and allows only its own script', () => {
		const index = readFileSync(path.join(shareDir, 'index.html'), 'utf8');
		const page = readFileSync(path.join(shareDir, 'main', '640x400', 'index.html'), 'utf8');
		for (const html of [index, page]) {
			expect(html).toContain('http-equiv="Content-Security-Policy"');
			for (const secret of [STOP, 'stops/', '.webp', 'diff/', 'The secret reason', after.url]) {
				expect(html).not.toContain(secret);
			}
		}
		expect(readdirSync(path.join(shareDir, 'main', '640x400')).sort()).toEqual([
			'demo.mp4',
			'index.html',
		]);
	});

	it('shows the run in its frame with no error', async () => {
		const browser = await chromium.launch();
		try {
			const page = await covered(await browser.newPage());
			const errors: string[] = [];
			page.on('pageerror', error => errors.push(error.message));
			await page.goto(`file://${path.join(shareDir, 'index.html')}`);
			await page.frameLocator('#page').locator('.play').waitFor();
			expect(errors).toEqual([]);
		} finally {
			await saveCovered();
			await browser.close();
		}
	}, 60_000);

	it('says when no good run is left, and touches no share folder', async () => {
		const other = path.join(dir, 'share-phone');
		await expect(
			quietly(() => main(['share', demoDir, '--out', other, '--sizes', 'phone']))
		).resolves.toMatchObject({
			result: expect.objectContaining({ message: expect.stringContaining('no good run') }),
		});
		expect(existsSync(other)).toBe(false);
	});

	it('writes over an earlier share folder, and refuses one that holds other files', async () => {
		await expect(quietly(() => main(['share', demoDir, '--out', shareDir]))).resolves.toMatchObject(
			{
				result: 0,
			}
		);
		const taken = path.join(dir, 'taken');
		mkdirSync(taken);
		writeFileSync(path.join(taken, 'notes.txt'), 'keep');
		await expect(main(['share', demoDir, '--out', taken])).rejects.toThrow('holds other files');
		expect(readFileSync(path.join(taken, 'notes.txt'), 'utf8')).toBe('keep');
	});
});
