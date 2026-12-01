import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

import { MergeConflictError, revParse, treeOf, trialMerge } from '../git.ts';
import { tempDirs } from './tempDir.ts';

const tempDir = tempDirs();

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
		});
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
