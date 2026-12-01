import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

import {
	branchSlug,
	demoHome,
	markMerged,
	readMeta,
	recordRun,
	runDir,
	runKey,
	type RunMeta,
	statusOf,
	writeIndex,
	writeStatus,
} from '../store.ts';
import { tempDirs } from './tempDir.ts';

const tempDir = tempDirs();

const run = (key: string, over: Partial<RunMeta> = {}): RunMeta => ({
	key,
	main: 'a'.repeat(40),
	branch: 'b'.repeat(40),
	after: 'c'.repeat(40),
	tree: 't1',
	trial: true,
	at: '2026-11-30T10:00:00Z',
	title: 'Team levels',
	...over,
});

describe('store', () => {
	it('keys a run by its main and branch commits', () => {
		expect(runKey('a1b2c3d4e5', 'f6e7d8c9b0')).toBe('a1b2c3d-f6e7d8c');
		expect(branchSlug('feat/team-levels')).toBe('feat--team-levels');
		expect(branchSlug('feat/x')).not.toBe(branchSlug('feat-x'));
		expect(demoHome({ DEMO_HOME: '/x' })).toBe('/x');
	});

	it('adds runs and replaces a run with the same key', () => {
		const home = tempDir('demo-store-');
		recordRun(home, 'feat/a', run('k1'));
		recordRun(home, 'feat/a', run('k2'));
		recordRun(home, 'feat/a', run('k1', { title: 'Again' }));
		const meta = readMeta(home, 'feat/a')!;
		expect(meta.runs.map(r => [r.key, r.title])).toEqual([
			['k2', 'Team levels'],
			['k1', 'Again'],
		]);
		expect(runDir(home, 'feat/a', 'k1')).toBe(path.join(home, 'feat--a', 'runs', 'k1'));
	});

	it('keeps two branches with similar names apart', () => {
		const home = tempDir('demo-store-');
		recordRun(home, 'feat/x', run('k1'));
		expect(markMerged(home, 'feat-x', { sha: 'm', tree: 't', pr: 9 })).toBeUndefined();
		expect(readMeta(home, 'feat/x')!.merged).toBeUndefined();
	});

	it('gives no stale warning for a run of explicit commits', () => {
		const meta = { branch: 'feat/a', runs: [run('k1', { explicit: true })] };
		expect(statusOf(meta, meta.runs[0], { main: 'z', branch: 'y' })).toEqual({});
	});

	it('warns when main or the branch moved after a run', () => {
		const meta = { branch: 'feat/a', runs: [run('k1')] };
		expect(statusOf(meta, meta.runs[0], { main: 'a'.repeat(40), branch: 'b'.repeat(40) })).toEqual(
			{}
		);
		expect(statusOf(meta, meta.runs[0], { main: 'z', branch: 'y' })).toEqual({
			stale: ['main', 'the branch'],
		});
	});

	it('marks the run whose trial tree equals the merge tree as merged', () => {
		const home = tempDir('demo-store-');
		recordRun(home, 'feat/a', run('k1', { tree: 'old' }));
		recordRun(home, 'feat/a', run('k2', { tree: 'merged-tree' }));
		const meta = markMerged(home, 'feat/a', {
			sha: 'm'.repeat(40),
			tree: 'merged-tree',
			pr: 1504,
		})!;
		expect(meta.runs.map(r => r.asMerged)).toEqual([false, true]);
		expect(statusOf(meta, meta.runs[1]).merged).toBe(
			'Merged (#1504) as shown: the merge has the tree of this run.'
		);
		expect(statusOf(meta, meta.runs[0]).merged).toContain('main moved after this run');
		expect(markMerged(home, 'feat/none', { sha: 'x', tree: 'y' })).toBeUndefined();
	});

	it('writes a status file that a report reads', () => {
		const home = tempDir('demo-store-');
		recordRun(home, 'feat/a', run('k1'));
		mkdirSync(runDir(home, 'feat/a', 'k1'), { recursive: true });
		writeStatus(home, 'feat/a', { main: 'z' });
		expect(readFileSync(path.join(runDir(home, 'feat/a', 'k1'), 'status.js'), 'utf8')).toBe(
			'window.DEMO_STATUS = {"stale":["main"]};\n'
		);
	});

	it('lists every demo, newest first, with escaped titles', () => {
		const home = tempDir('demo-store-');
		recordRun(home, 'feat/old', run('k1', { at: '2026-11-01T00:00:00Z', title: 'Old' }));
		recordRun(home, 'feat/new', run('k2', { at: '2026-11-29T00:00:00Z', title: '<b>New</b>' }));
		const html = readFileSync(writeIndex(home), 'utf8');
		expect(html.indexOf('&lt;b&gt;New')).toBeGreaterThan(0);
		expect(html.indexOf('&lt;b&gt;New')).toBeLessThan(html.indexOf('>Old<'));
		expect(html).toContain('feat--new/runs/k2/report/index.html');
	});
});
