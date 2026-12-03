// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

// For each dependency, pnpm and each pinned action: the newest stable version
// that is at least 7 days old, next to the version in use. pnpm-workspace.yaml
// refuses a younger npm version, and Dependabot waits as long; this shows what
// an update by hand may take. The actions need the GitHub CLI, signed in.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
const STABLE = /^v?\d+\.\d+\.\d+$/;
const byVersion = (a, b) => {
	const pa = a.replace(/^v/, '').split('.').map(Number);
	const pb = b.replace(/^v/, '').split('.').map(Number);
	return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
};
const out = line => process.stdout.write(`${line}\n`);
const row = (name, now, newest, at) =>
	out(
		`${name.padEnd(36)} ${String(now).padEnd(12)} ${newest ?? 'none'} (${at?.slice(0, 10) ?? '-'})`
	);

out(`${'package or action'.padEnd(36)} ${'in use'.padEnd(12)} newest at least 7 days old`);

const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const packages = {
	...pkg.dependencies,
	...pkg.devDependencies,
	pnpm: pkg.packageManager.split('@')[1],
};
for (const [name, range] of Object.entries(packages)) {
	const raw = JSON.parse(
		execFileSync('npm', ['view', name, 'time', '--json'], { encoding: 'utf8' })
	);
	const time = Array.isArray(raw) ? Object.assign({}, ...raw) : raw;
	const newest = Object.keys(time)
		.filter(version => STABLE.test(version) && Date.parse(time[version]) <= cutoff)
		.sort(byVersion)
		.at(-1);
	row(name, range, newest, newest && time[newest]);
}

const workflows = path.join(root, '.github/workflows');
const actions = new Map();
for (const file of readdirSync(workflows)) {
	const text = readFileSync(path.join(workflows, file), 'utf8');
	for (const [, repo, version] of text.matchAll(
		/uses: ([\w.-]+\/[\w.-]+)(?:\/[\w./-]+)?@[0-9a-f]{40} # (v[\d.]+)/g
	)) {
		actions.set(repo, version);
	}
}
for (const [repo, version] of actions) {
	const releases = JSON.parse(
		execFileSync(
			'gh',
			[
				'api',
				`repos/${repo}/releases?per_page=100`,
				'--jq',
				'[.[] | {tag_name, draft, prerelease, published_at}]',
			],
			{ encoding: 'utf8' }
		)
	);
	const newest = releases
		.filter(
			release =>
				!release.draft &&
				!release.prerelease &&
				STABLE.test(release.tag_name) &&
				Date.parse(release.published_at) <= cutoff
		)
		.sort((a, b) => byVersion(a.tag_name, b.tag_name))
		.at(-1);
	const sha =
		newest &&
		execFileSync('gh', ['api', `repos/${repo}/commits/${newest.tag_name}`, '--jq', '.sha'], {
			encoding: 'utf8',
		}).trim();
	row(repo, version, newest && `${newest.tag_name} ${sha}`, newest?.published_at);
}
