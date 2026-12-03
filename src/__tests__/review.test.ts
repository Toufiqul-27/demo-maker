// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

import { gallery } from '../gallery.ts';
import { writeWebp } from '../media.ts';
import { tabsPage } from '../pages.ts';
import { buildReview, buildShare } from '../review.ts';
import { findRuns, latestRuns, readRunInfo, startRun } from '../run.ts';
import { tempDirs } from './tempDir.ts';

const tempDir = tempDirs();

/** A recorded feature run, as `record` leaves it, with no browser: one side and one stop. */
function fakeRun(
	runDir: string,
	info: { part?: string; size?: string; title?: string; at?: string },
	options: { failed?: boolean } = {}
) {
	const script = path.join(path.dirname(runDir), 'demo.ts');
	startRun(runDir, script, info);
	mkdirSync(path.join(runDir, 'demo', 'stops'), { recursive: true });
	const events = [
		{
			type: 'stop',
			t: 100,
			name: 'start',
			wait: 1000,
			pause: false,
			caption: 'The start',
			boxes: [],
			still: 'stops/start.webp',
			aria: 'aria/start.txt',
		},
		...(options.failed ? [{ type: 'fail', t: 200, message: 'Timeout' }] : []),
	];
	writeFileSync(
		path.join(runDir, 'demo', 'timeline.json'),
		JSON.stringify({
			version: 1,
			title: info.title ?? 'A demo',
			side: 'after',
			baseUrl: 'http://x',
			viewport: { width: 1280, height: 800 },
			realTime: false,
			start: 0,
			duration: 300,
			video: 'video.mp4',
			events,
		})
	);
	writeFileSync(path.join(runDir, 'demo', 'video.mp4'), 'clip');
}

describe('the runs of a demo', () => {
	it('finds each run under a demo folder, and skips stages, failures and copies', () => {
		const demo = tempDir('demo-find-');
		fakeRun(path.join(demo, 'main', 'laptop'), { size: 'laptop' });
		fakeRun(path.join(demo, 'add-team', 'phone'), { part: 'add-team', size: 'phone' });
		fakeRun(path.join(demo, 'main', 'laptop.failed'), { size: 'laptop' });
		fakeRun(path.join(demo, 'main', 'laptop.new'), { size: 'laptop' });
		mkdirSync(path.join(demo, 'notes'));
		expect(
			findRuns(demo)
				.map(run => path.relative(demo, run.dir))
				.sort()
		).toEqual([path.join('add-team', 'phone'), path.join('main', 'laptop')]);
		expect(readRunInfo(path.join(demo, 'add-team', 'phone'))).toMatchObject({
			part: 'add-team',
			size: 'phone',
		});
	});

	it('leaves a try out of a demo, and reads the size of an older run from its timeline', () => {
		const demo = tempDir('demo-try-');
		fakeRun(path.join(demo, 'main', 'laptop'), { size: 'laptop', at: '2026-01-01T00:00:00Z' });
		const tried = path.join(demo, 'tried');
		fakeRun(tried, { size: 'laptop', at: '2026-02-01T00:00:00Z' });
		writeFileSync(
			path.join(tried, 'run.json'),
			JSON.stringify({
				...JSON.parse(readFileSync(path.join(tried, 'run.json'), 'utf8')),
				try: true,
			})
		);
		expect(latestRuns(demo).map(run => path.basename(run.dir))).toEqual(['laptop']);
		// The try folder itself still shows its run.
		expect(latestRuns(tried).map(run => run.dir)).toEqual([tried]);

		const old = tempDir('demo-old-');
		fakeRun(old, {});
		writeFileSync(path.join(old, 'run.json'), '{}');
		const timeline = path.join(old, 'demo', 'timeline.json');
		writeFileSync(
			timeline,
			JSON.stringify({ ...JSON.parse(readFileSync(timeline, 'utf8')), device: 'phone' })
		);
		expect(latestRuns(old)[0].info.size).toBe('phone');
	});

	it('keeps the newest run of each part and size, main part first', () => {
		const demo = tempDir('demo-latest-');
		fakeRun(path.join(demo, 'old'), { size: 'laptop', at: '2026-01-01T00:00:00Z' });
		fakeRun(path.join(demo, 'new'), { size: 'laptop', at: '2026-02-01T00:00:00Z' });
		fakeRun(path.join(demo, 'part'), {
			part: 'a-part',
			size: 'laptop',
			at: '2026-01-01T00:00:00Z',
		});
		expect(latestRuns(demo).map(run => path.basename(run.dir))).toEqual(['new', 'part']);
	});
});

describe('the tabs page', () => {
	it('gives each part and size a tab, laptop first, and keeps the parts in order', () => {
		const page = tabsPage({
			title: 'Share <a> game',
			entries: [
				{ part: '', label: 'Share a game', size: 'phone', src: 'main/phone/report/index.html' },
				{ part: '', label: 'Share a game', size: 'laptop', src: 'main/laptop/report/index.html' },
				{
					part: 'add-team',
					label: 'Add a team',
					size: 'laptop',
					src: 'add-team/laptop/report/index.html',
				},
			],
		});
		expect(page).toContain('<title>Share &lt;a&gt; game</title>');
		expect(page).toMatch(
			/data-part=""[^>]*>Share a game<\/button><button role="tab" data-part="add-team"/
		);
		expect(page).toMatch(
			/data-size="laptop"[^>]*>Laptop<\/button><button role="tab" data-size="phone"/
		);
		// It opens on the first part at a laptop.
		expect(page).toContain('src="main/laptop/report/index.html"');
		expect(page).not.toContain('Content-Security-Policy');
	});

	it('allows only its own script on a public page', () => {
		const page = tabsPage({
			title: 'T',
			entries: [{ part: '', label: 'T', size: 'laptop', src: 'a.html' }],
			isPublic: true,
		});
		expect(page).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+'; object-src 'none'/);
		// One part and one size need no tabs.
		expect(page).not.toContain('<button role="tab"');
	});
});

describe('review and share', () => {
	it('builds the reports of the newest runs into one page, with a gallery tab', async () => {
		const demo = tempDir('demo-review-');
		fakeRun(path.join(demo, 'main', 'laptop'), { size: 'laptop', title: 'Share a game' });
		fakeRun(path.join(demo, 'main', 'phone'), { size: 'phone', title: 'Share a game' });
		const shots = tempDir('demo-shots-');
		for (const side of ['before', 'after']) {
			mkdirSync(path.join(shots, side));
			await writeWebp(path.join(shots, side, 'home.webp'), {
				width: 2,
				height: 2,
				data: new Uint8Array(16).fill(side === 'before' ? 255 : 0),
			});
		}
		const page = await buildReview({
			demoDir: demo,
			galleries: [{ before: path.join(shots, 'before'), after: path.join(shots, 'after') }],
		});
		expect(page).toBe(path.join(demo, 'review.html'));
		const html = readFileSync(page, 'utf8');
		expect(html).toContain('<title>Share a game</title>');
		expect(html).toContain('"src":"main/phone/report/index.html"');
		expect(html).toMatch(/data-part=":gallery-1"[^>]*>Screenshots</);
		expect(existsSync(path.join(demo, 'main', 'laptop', 'report', 'index.html'))).toBe(true);
		expect(existsSync(path.join(demo, 'review-gallery-1', 'diff', 'home.webp.webp'))).toBe(true);
	});

	it('refuses a demo folder with no run', async () => {
		await expect(buildReview({ demoDir: tempDir('demo-empty-') })).rejects.toThrow(/holds no run/);
	});

	it('shares the good runs of the chosen parts and sizes, and nothing internal', () => {
		const demo = tempDir('demo-share-');
		fakeRun(path.join(demo, 'main', 'laptop'), { size: 'laptop', title: 'Share a game' });
		fakeRun(path.join(demo, 'main', 'phone'), { size: 'phone' }, { failed: true });
		fakeRun(path.join(demo, 'add-team', 'laptop'), { part: 'add-team', size: 'laptop' });
		const out = tempDir('demo-public-');
		const { page, left } = buildShare({ demoDir: demo, out, parts: [''] });
		expect(left).toEqual([path.join(demo, 'main', 'phone')]);
		const html = readFileSync(page, 'utf8');
		expect(html).toContain('"src":"main/laptop/index.html"');
		expect(html).not.toContain('add-team');
		const run = readFileSync(path.join(out, 'main', 'laptop', 'index.html'), 'utf8');
		expect(run).not.toContain('stops/start.webp');
		expect(run).not.toContain('"name":"start"');
		expect(run).toContain('The start');
	});

	it("keeps a host's own files in the share folder", () => {
		const demo = tempDir('demo-share-');
		fakeRun(path.join(demo, 'main', 'laptop'), { size: 'laptop' });
		const out = tempDir('demo-public-');
		buildShare({ demoDir: demo, out });
		writeFileSync(path.join(out, 'CNAME'), 'demos.example.com');
		buildShare({ demoDir: demo, out });
		expect(readFileSync(path.join(out, 'CNAME'), 'utf8')).toBe('demos.example.com');
		expect(existsSync(path.join(out, 'main', 'laptop', 'index.html'))).toBe(true);
		expect(existsSync(`${out}.new`)).toBe(false);
	});

	it('never writes a gallery over its sources or into a folder of other files', async () => {
		const shots = tempDir('demo-shots-');
		for (const side of ['before', 'after']) {
			mkdirSync(path.join(shots, side));
			await writeWebp(path.join(shots, side, 'a.png'), {
				width: 2,
				height: 2,
				data: new Uint8Array(16).fill(200),
			});
		}
		const sources = { before: path.join(shots, 'before'), after: path.join(shots, 'after') };
		await expect(gallery({ ...sources, out: shots })).rejects.toThrow(/is or holds/);
		await expect(gallery({ ...sources, out: sources.after })).rejects.toThrow(/is or holds/);
		expect(existsSync(path.join(shots, 'before', 'a.png'))).toBe(true);
		const mine = tempDir('demo-mine-');
		writeFileSync(path.join(mine, 'notes.txt'), 'mine');
		await expect(gallery({ ...sources, out: mine })).rejects.toThrow(/holds other files/);
		const out = path.join(tempDir('demo-gallery-'), 'g');
		await gallery({ ...sources, out });
		// An earlier gallery is fine to write over.
		await gallery({ ...sources, out });
		expect(existsSync(path.join(out, 'diff', 'a.png.webp'))).toBe(true);
	});

	it('never writes into a folder that holds other files', () => {
		const demo = tempDir('demo-share-');
		fakeRun(path.join(demo, 'main', 'laptop'), { size: 'laptop' });
		const out = tempDir('demo-public-');
		writeFileSync(path.join(out, 'notes.txt'), 'mine');
		expect(() => buildShare({ demoDir: demo, out })).toThrow(/holds other files/);
		expect(readFileSync(path.join(out, 'notes.txt'), 'utf8')).toBe('mine');
		// An earlier share folder is fine to replace.
		const again = tempDir('demo-public-');
		buildShare({ demoDir: demo, out: again });
		expect(() => buildShare({ demoDir: demo, out: again })).not.toThrow();
	});
});
