// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { execFileSync, spawnSync } from 'node:child_process';

const git = (cwd: string, args: string[], env?: NodeJS.ProcessEnv) =>
	execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		...(env ? { env: { ...process.env, ...env } } : {}),
	}).trim();

/**
 * The trial merge is a commit that nothing points to and nobody pushes. So it
 * needs no identity of the person (a CI runner has none, and git refuses to
 * commit without one) and no signature (a signing key can ask for a passphrase).
 */
const TRIAL_IDENTITY = {
	GIT_AUTHOR_NAME: 'demo-maker',
	GIT_AUTHOR_EMAIL: 'demo-maker@localhost',
	GIT_COMMITTER_NAME: 'demo-maker',
	GIT_COMMITTER_EMAIL: 'demo-maker@localhost',
};

export const revParse = (cwd: string, ref: string) =>
	git(cwd, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]);

export const treeOf = (cwd: string, ref: string) =>
	git(cwd, ['rev-parse', '--verify', '--end-of-options', `${ref}^{tree}`]);

export const isAncestor = (cwd: string, ancestor: string, of: string) =>
	spawnSync('git', ['merge-base', '--is-ancestor', ancestor, of], { cwd }).status === 0;

export class MergeConflictError extends Error {
	readonly paths: string[];
	constructor(paths: string[]) {
		super(
			`the branch does not merge onto main without conflicts; rebase first (${paths.join(', ')})`
		);
		this.paths = paths;
	}
}

export interface Sides {
	/** The main tip: what main has now. */
	before: string;
	/** The branch head when it holds main, else a trial merge commit of the branch onto main. */
	after: string;
	/** The tree of `after`; a real merge with the same tree is "as merged". */
	tree: string;
	main: string;
	branch: string;
	trial: boolean;
}

/**
 * Before is the main tip. After is the branch merged onto it. The trial merge
 * touches no worktree and no ref: `git merge-tree` writes only a tree object,
 * and `git commit-tree` a commit that nothing points to.
 */
export function trialMerge(cwd: string, mainRef: string, branchRef: string): Sides {
	const main = revParse(cwd, mainRef);
	const branch = revParse(cwd, branchRef);
	if (isAncestor(cwd, main, branch)) {
		return { before: main, after: branch, tree: treeOf(cwd, branch), main, branch, trial: false };
	}
	const result = spawnSync(
		'git',
		['merge-tree', '--write-tree', '--name-only', '--no-messages', main, branch],
		{
			cwd,
			encoding: 'utf8',
		}
	);
	if (result.error) {
		throw new Error(`git merge-tree failed: ${result.error.message}`);
	}
	const [tree, ...rest] = result.stdout.trim().split('\n');
	if (result.status === 1) {
		throw new MergeConflictError(rest.filter(Boolean));
	}
	if (result.status !== 0) {
		throw new Error(`git merge-tree failed: ${result.stderr.trim()}`);
	}
	// The current time would give a new sha at each call for the same two
	// commits. The later parent date is the same each time, and is plausible.
	const dates = git(cwd, ['show', '-s', '--no-show-signature', '--format=%ct', main, branch]);
	const date = `@${Math.max(...dates.split('\n').map(Number))} +0000`;
	const after = git(
		cwd,
		[
			'commit-tree',
			'--no-gpg-sign',
			tree,
			'-p',
			main,
			'-p',
			branch,
			'-m',
			`Trial merge of ${branchRef} onto ${mainRef} for a demo`,
		],
		{ ...TRIAL_IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
	);
	return { before: main, after, tree, main, branch, trial: true };
}
