// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { execFileSync, type SpawnSyncReturns } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { describe, expect, it, vi } from 'vite-plus/test';

import { MergeConflictError, revParse, treeOf, trialMerge } from '../git.ts';
import { tempDirs } from './tempDir.ts';

const tempDir = tempDirs();

/** When set, `git merge-tree` cannot start, as when the system is out of processes. */
const spawnFailure = vi.hoisted(() => ({ error: undefined as Error | undefined }));

vi.mock(import('node:child_process'), async importOriginal => {
	const actual = await importOriginal();
	const spawnSync = (command: string, args: readonly string[], options: object) =>
		spawnFailure.error && args[0] === 'merge-tree'
			? ({
					pid: 0,
					output: [],
					stdout: null,
					stderr: null,
					status: null,
					signal: null,
					error: spawnFailure.error,
				} as unknown as SpawnSyncReturns<string>)
			: actual.spawnSync(command, args, options);
	return { ...actual, spawnSync: spawnSync as typeof actual.spawnSync };
});

const repo = () => {
	const dir = tempDir('demo-git-');
	const git = (...args: string[]) =>
		execFileSync('git', args, {
			cwd: dir,
			encoding: 'utf8',
			env: {
				...process.env,
				GIT_AUTHOR_NAME: 'Test',
				GIT_AUTHOR_EMAIL: 'test@example.com',
				GIT_COMMITTER_NAME: 'Test',
				GIT_COMMITTER_EMAIL: 'test@example.com',
			},
		}).trim();
	const commit = (file: string, text: string, message: string) => {
		writeFileSync(path.join(dir, file), text);
		git('add', file);
		git('commit', '-q', '-m', message);
	};
	git('init', '-q', '-b', 'main');
	commit('a.txt', 'one\n', 'first');
	return { dir, git, commit };
};

describe('trialMerge', () => {
	it('uses the branch head when the branch holds main', () => {
		const { dir, git, commit } = repo();
		git('switch', '-q', '-c', 'feature');
		commit('b.txt', 'feature\n', 'feature');
		const sides = trialMerge(dir, 'main', 'feature');
		expect(sides).toMatchObject({
			trial: false,
			before: revParse(dir, 'main'),
			after: revParse(dir, 'feature'),
			tree: treeOf(dir, 'feature'),
		});
		expect(sides.tree).not.toBe(treeOf(dir, 'main'));
	});

	it('merges the branch onto a main that moved, and moves no ref', () => {
		const { dir, git, commit } = repo();
		git('switch', '-q', '-c', 'feature');
		commit('b.txt', 'feature\n', 'feature');
		git('switch', '-q', 'main');
		commit('c.txt', 'main\n', 'main moved');
		const refs = git('for-each-ref');
		const head = revParse(dir, 'HEAD');
		const sides = trialMerge(dir, 'main', 'feature');
		expect(sides.trial).toBe(true);
		expect(sides.before).toBe(revParse(dir, 'main'));
		expect(git('ls-tree', '--name-only', sides.after).split('\n')).toEqual([
			'a.txt',
			'b.txt',
			'c.txt',
		]);
		expect(git('rev-list', '--parents', '-n', '1', sides.after).split(' ').slice(1)).toEqual([
			revParse(dir, 'main'),
			revParse(dir, 'feature'),
		]);
		expect(git('for-each-ref')).toBe(refs);
		expect(revParse(dir, 'HEAD')).toBe(head);

		git('merge', '-q', '--no-edit', 'feature');
		expect(treeOf(dir, 'HEAD')).toBe(sides.tree);
	});

	it('makes the trial merge with no git identity, and does not sign it', () => {
		const { dir, git, commit } = repo();
		git('switch', '-q', '-c', 'feature');
		commit('b.txt', 'feature\n', 'feature');
		git('switch', '-q', 'main');
		commit('c.txt', 'main\n', 'main moved');
		// As on a CI runner: no user.name or user.email, and git must not guess
		// one. A signing key would ask for a passphrase or fail.
		vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
		vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
		vi.stubEnv('GIT_CONFIG_COUNT', '3');
		vi.stubEnv('GIT_CONFIG_KEY_0', 'user.useConfigOnly');
		vi.stubEnv('GIT_CONFIG_VALUE_0', 'true');
		vi.stubEnv('GIT_CONFIG_KEY_1', 'commit.gpgSign');
		vi.stubEnv('GIT_CONFIG_VALUE_1', 'true');
		vi.stubEnv('GIT_CONFIG_KEY_2', 'gpg.program');
		vi.stubEnv('GIT_CONFIG_VALUE_2', 'false');
		for (const name of ['NAME', 'EMAIL']) {
			vi.stubEnv(`GIT_AUTHOR_${name}`, undefined);
			vi.stubEnv(`GIT_COMMITTER_${name}`, undefined);
		}
		expect(trialMerge(dir, 'main', 'feature').trial).toBe(true);
	});

	it('makes the same trial merge from the same commits at another time', async () => {
		const { dir, git, commit } = repo();
		git('switch', '-q', '-c', 'feature');
		commit('b.txt', 'feature\n', 'feature');
		git('switch', '-q', 'main');
		commit('c.txt', 'main\n', 'main moved');
		const first = trialMerge(dir, 'main', 'feature').after;
		await sleep(1100);
		expect(trialMerge(dir, 'main', 'feature').after).toBe(first);
		expect(git('show', '-s', '--format=%an %cn %ct', first)).toBe(
			`demo-maker demo-maker ${git('show', '-s', '--format=%ct', 'main')}`
		);
	});

	it('reports a git that cannot start as a git error', () => {
		const { dir, git, commit } = repo();
		git('switch', '-q', '-c', 'feature');
		commit('b.txt', 'feature\n', 'feature');
		git('switch', '-q', 'main');
		commit('c.txt', 'main\n', 'main moved');
		spawnFailure.error = new Error('spawn git EAGAIN');
		try {
			expect(() => trialMerge(dir, 'main', 'feature')).toThrow(
				'git merge-tree failed: spawn git EAGAIN'
			);
		} finally {
			spawnFailure.error = undefined;
		}
	});

	it('stops on a conflict and names the paths', () => {
		const { dir, git, commit } = repo();
		git('switch', '-q', '-c', 'feature');
		commit('a.txt', 'feature\n', 'feature');
		git('switch', '-q', 'main');
		commit('a.txt', 'main\n', 'main');
		expect(() => trialMerge(dir, 'main', 'feature')).toThrow(MergeConflictError);
		try {
			trialMerge(dir, 'main', 'feature');
		} catch (error) {
			expect((error as MergeConflictError).paths).toEqual(['a.txt']);
			expect((error as Error).message).toContain('rebase first');
		}
	});
});
