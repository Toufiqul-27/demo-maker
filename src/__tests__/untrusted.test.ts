// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vite-plus/test';

import { main } from '../cli.ts';
import { revParse } from '../git.ts';
import { buildReport, escapeHtml } from '../report.ts';
import { buildReview, buildShare } from '../review.ts';
import { settleRun } from '../run.ts';
import { demoDir, readMeta, recordRun, type RunMeta, writeIndex } from '../store.ts';
import { startServer, type TestServer } from './fixtures/server.ts';
import { tempDirs } from './tempDir.ts';

// A run folder, a store or a share folder can come from another branch or
// another person. These tests tamper with one recorded run in each way that a
// security review found, and check that nothing outside the chosen folders is
// read, written or deleted.

const tempDir = tempDirs();
let before: TestServer;
let after: TestServer;
let recorded: string;

const quiet = async (run: () => Promise<unknown>) => {
	const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
	const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
	try {
		return await run();
	} finally {
		out.mockRestore();
		err.mockRestore();
	}
};

beforeAll(async () => {
	before = await startServer('before', 50);
	after = await startServer('after', 50);
	const dir = tempDir('demo-untrusted-');
	const script = path.join(dir, 'demo.ts');
	writeFileSync(
		script,
		"export default { title: 'Tampered', sizes: ['640x400'], async run(demo) { await demo.goto('/'); await demo.stop('seen', { caption: 'Seen' }); } };\n"
	);
	recorded = path.join(dir, 'demo');
	const code = await quiet(() =>
		main(['record', script, '--before', before.url, '--after', after.url, '--out', recorded])
	);
	expect(code).toBe(0);
}, 120_000);

afterAll(async () => {
	await before.close();
	await after.close();
});

/** A copy of the recorded demo, and its one run folder. */
function copy(): { root: string; demo: string; run: string } {
	const root = tempDir('demo-untrusted-copy-');
	const demo = path.join(root, 'demo');
	cpSync(recorded, demo, { recursive: true });
	return { root, demo, run: path.join(demo, 'main', '640x400') };
}

const editJson = (file: string, change: (value: Record<string, unknown>) => void) => {
	const value = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
	change(value);
	writeFileSync(file, JSON.stringify(value));
};

const victim = (root: string) => {
	const dir = path.join(root, 'victim');
	mkdirSync(dir);
	writeFileSync(path.join(dir, 'keep.txt'), 'mine');
	return dir;
};

describe('a share of tampered runs', () => {
	it('refuses a part or a size that leads out of the share folder, and deletes nothing', () => {
		const { root, demo, run } = copy();
		const target = victim(root);
		editJson(path.join(run, 'run.json'), info => {
			info.part = '../../victim';
		});
		expect(() => buildShare({ demoDir: demo, out: path.join(root, 'site') })).toThrow(/the part/);
		editJson(path.join(run, 'run.json'), info => {
			info.part = '';
			info.size = '../../victim';
		});
		expect(() => buildShare({ demoDir: demo, out: path.join(root, 'site') })).toThrow(/the size/);
		expect(readFileSync(path.join(target, 'keep.txt'), 'utf8')).toBe('mine');
	});

	it('refuses a clip named outside the run, or a clip that is a symlink out of it', () => {
		const { root, demo, run } = copy();
		writeFileSync(path.join(root, 'secret.env'), 'TOKEN=1');
		const timeline = path.join(run, 'after', 'timeline.json');
		const original = readFileSync(timeline, 'utf8');
		editJson(timeline, value => {
			value.video = '../../../../secret.env';
		});
		expect(() => buildShare({ demoDir: demo, out: path.join(root, 'site') })).toThrow(/the clip/);
		writeFileSync(timeline, original);
		rmSync(path.join(run, 'after', 'video.mp4'));
		symlinkSync(path.join(root, 'secret.env'), path.join(run, 'after', 'video.mp4'));
		expect(() => buildShare({ demoDir: demo, out: path.join(root, 'site2') })).toThrow(
			/outside its run/
		);
		expect(existsSync(path.join(root, 'site2', 'main'))).toBe(false);
	});

	it('refuses a share mark that names a path it did not write', () => {
		const { root, demo } = copy();
		const target = victim(root);
		const site = path.join(root, 'site');
		mkdirSync(site);
		writeFileSync(path.join(site, '.demo-share'), '../victim\n');
		expect(() => buildShare({ demoDir: demo, out: site })).toThrow(/share does not write/);
		expect(readFileSync(path.join(target, 'keep.txt'), 'utf8')).toBe('mine');
	});

	it('refuses a timeline that is a symlink out of the run', () => {
		const { root, demo, run } = copy();
		const timeline = path.join(run, 'after', 'timeline.json');
		cpSync(timeline, path.join(root, 'outside.json'));
		rmSync(timeline);
		symlinkSync(path.join(root, 'outside.json'), timeline);
		expect(() => buildShare({ demoDir: demo, out: path.join(root, 'site') })).toThrow(
			/is a symlink/
		);
	});

	it('puts no field of an event on the page that the player does not draw', () => {
		const { root, demo, run } = copy();
		editJson(path.join(run, 'after', 'timeline.json'), value => {
			for (const event of value.events as Record<string, unknown>[]) {
				event.secret = 'EVENT-SECRET';
			}
		});
		const { page } = buildShare({ demoDir: demo, out: path.join(root, 'site') });
		const html = readFileSync(
			path.join(path.dirname(page), 'main', '640x400', 'index.html'),
			'utf8'
		);
		expect(html).not.toContain('EVENT-SECRET');
		expect(html).toContain('Seen');
	});

	it('replaces a stage that 0.4.1 left, which holds only what share writes', () => {
		const { root, demo } = copy();
		const site = path.join(root, 'site');
		mkdirSync(path.join(`${site}.new`, 'main'), { recursive: true });
		writeFileSync(path.join(`${site}.new`, 'index.html'), 'old');
		expect(buildShare({ demoDir: demo, out: site }).page).toBe(path.join(site, 'index.html'));
	});

	it('replaces a share mark that is a symlink, and writes nothing through it', () => {
		const { root, demo } = copy();
		const target = victim(root);
		const site = path.join(root, 'site');
		mkdirSync(site);
		symlinkSync(path.join(target, 'keep.txt'), path.join(site, '.demo-share'));
		buildShare({ demoDir: demo, out: site });
		expect(readFileSync(path.join(target, 'keep.txt'), 'utf8')).toBe('mine');
	});

	it("keeps a folder of the user's own that is named like its stage", () => {
		const { root, demo } = copy();
		const site = path.join(root, 'site');
		const stage = `${site}.new`;
		mkdirSync(stage);
		writeFileSync(path.join(stage, 'notes.txt'), 'mine');
		expect(() => buildShare({ demoDir: demo, out: site })).toThrow(/did not make it/);
		expect(readFileSync(path.join(stage, 'notes.txt'), 'utf8')).toBe('mine');
	});
});

describe('a review of a tampered run', () => {
	it('refuses a stop whose name or files lead out of the run', async () => {
		const { run } = copy();
		const timeline = path.join(run, 'before', 'timeline.json');
		const original = readFileSync(timeline, 'utf8');
		const setStop = (change: (stop: Record<string, unknown>) => void) =>
			editJson(timeline, value => {
				const stop = (value.events as Record<string, unknown>[]).find(
					event => event.type === 'stop'
				)!;
				change(stop);
			});
		setStop(stop => {
			stop.aria = '../../../../../.aws/credentials';
		});
		await expect(buildReport({ runDir: run })).rejects.toThrow(/the files/);
		writeFileSync(timeline, original);
		setStop(stop => {
			stop.name = '../../escape';
		});
		await expect(buildReport({ runDir: run })).rejects.toThrow(/the stop name/);
	});

	it('refuses a still that is a symlink out of the run', async () => {
		const { root, run } = copy();
		writeFileSync(path.join(root, 'secret.txt'), 'secret');
		const aria = path.join(run, 'after', 'aria', 'seen.txt');
		rmSync(aria);
		symlinkSync(path.join(root, 'secret.txt'), aria);
		await expect(buildReport({ runDir: run })).rejects.toThrow(/outside its run/);
	});

	it('replaces a page, a review or a run.json that is a symlink, and writes nothing through it', async () => {
		const { root, demo, run } = copy();
		const target = victim(root);
		const keep = path.join(target, 'keep.txt');
		const info = path.join(target, 'info.json');
		writeFileSync(info, readFileSync(path.join(run, 'run.json')));
		rmSync(path.join(run, 'run.json'));
		symlinkSync(info, path.join(run, 'run.json'));
		mkdirSync(path.join(run, 'report'), { recursive: true });
		symlinkSync(keep, path.join(run, 'report', 'index.html'));
		symlinkSync(keep, path.join(demo, 'review.html'));
		await buildReport({ runDir: run, run: { label: 'rebuilt' } });
		await buildReview({ demoDir: demo });
		expect(readFileSync(keep, 'utf8')).toBe('mine');
		expect(readFileSync(info, 'utf8')).not.toContain('rebuilt');
	});

	it('refuses a report folder that is a symlink, and writes nothing through it', async () => {
		const { root, run } = copy();
		const target = victim(root);
		rmSync(path.join(run, 'report'), { recursive: true, force: true });
		symlinkSync(target, path.join(run, 'report'));
		await expect(buildReport({ runDir: run })).rejects.toThrow(/is a symlink/);
		expect(existsSync(path.join(target, 'index.html'))).toBe(false);
	});
});

describe('a run settled beside folders it did not make', () => {
	it("keeps the user's own <out>.old", () => {
		const { root, run } = copy();
		const stage = path.join(root, 'stage');
		cpSync(run, stage, { recursive: true });
		const old = `${run}.old`;
		mkdirSync(old);
		writeFileSync(path.join(old, 'notes.txt'), 'mine');
		expect(() => settleRun(stage, run, false)).toThrow(/did not make it/);
		expect(readFileSync(path.join(old, 'notes.txt'), 'utf8')).toBe('mine');
	});
});

describe('a tampered store', () => {
	const meta = (key: string): RunMeta => ({
		key,
		main: 'a'.repeat(40),
		branch: 'b'.repeat(40),
		after: 'b'.repeat(40),
		tree: 'c'.repeat(40),
		trial: false,
		at: '2026-12-02T10:00:00.000Z',
		title: 'Demo',
	});

	it('keeps a run whose script has no title, and reads its store again', () => {
		const home = tempDir('demo-store-');
		const untitled = { ...meta('aaaaaaa-bbbbbbb'), title: undefined } as unknown as RunMeta;
		recordRun(home, 'feat/x', untitled);
		recordRun(home, 'feat/x', meta('ccccccc-ddddddd'));
		expect(readMeta(home, 'feat/x')?.runs.map(run => run.title)).toEqual(['', 'Demo']);
	});

	it('refuses a run key that is not a folder name', () => {
		const home = tempDir('demo-store-');
		expect(() => recordRun(home, 'feat/x', meta('../../escape'))).toThrow(/not a folder name/);
	});

	it('leaves out a meta whose pull request or key is not what the store writes', () => {
		const home = tempDir('demo-store-');
		recordRun(home, 'feat/x', meta('aaaaaaa-bbbbbbb'));
		const file = path.join(demoDir(home, 'feat/x'), 'meta.json');
		editJson(file, value => {
			value.merged = { sha: 'a', tree: 'b', pr: '<img src=x onerror=alert(1)>', at: 'now' };
		});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const index = readFileSync(writeIndex(home), 'utf8');
		expect(index).not.toContain('<img');
		expect(warn).toHaveBeenCalledWith(expect.stringMatching(/not a number/));
	});
});

describe('small hardening', () => {
	it('escapes a single quote', () => {
		expect(escapeHtml(`it's "x" <b>&`)).toBe('it&#39;s &quot;x&quot; &lt;b&gt;&amp;');
	});

	it('reads a ref that starts with a dash as a ref, not an option', () => {
		const file = path.join(tempDir('demo-git-'), 'written');
		expect(() => revParse(process.cwd(), `--output=${file}`)).toThrow();
		expect(existsSync(file)).toBe(false);
	});
});
