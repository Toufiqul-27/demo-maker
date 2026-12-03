// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

// `pnpm coverage`: the statement and branch coverage of all the source, the
// player included. Vitest measures the code that runs in Node. The player runs
// in the pages that the tests open in Chromium, so the tests keep Chromium's
// coverage of it (src/__tests__/playerCoverage.ts), and this script maps it to
// src/player/player.ts. Type stripping keeps each character in its place, so
// an offset in the page's script is the same offset in player.ts.
//
// It fails when the totals fall below the floors below.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import convert from 'ast-v8-to-istanbul';
import libCoverage from 'istanbul-lib-coverage';
import { parseAstAsync } from 'vite-plus';

const FLOOR = { statements: 90, branches: 80 };

const root = path.join(import.meta.dirname, '..');
const out = path.join(root, 'coverage');
const playerDir = path.join(out, 'player');
rmSync(out, { recursive: true, force: true });

execFileSync(
	'vp',
	[
		'test',
		'run',
		'--coverage',
		'--coverage.provider=v8',
		'--coverage.include=src/**',
		'--coverage.exclude=src/__tests__/**',
		'--coverage.exclude=src/player/**',
		'--coverage.reporter=json',
	],
	{ cwd: root, stdio: 'inherit', env: { ...process.env, PLAYER_COVERAGE: playerDir } }
);

const map = libCoverage.createCoverageMap(
	JSON.parse(readFileSync(path.join(out, 'coverage-final.json'), 'utf8'))
);

const playerFile = path.join(root, 'src/player/player.ts');
const code = stripTypeScriptTypes(readFileSync(playerFile, 'utf8'));
const ast = await parseAstAsync(code);
const files = readdirSync(playerDir);
if (files.length === 0) {
	throw new Error('no page kept coverage of the player');
}
for (const file of files) {
	for (const entry of JSON.parse(readFileSync(path.join(playerDir, file), 'utf8'))) {
		if (entry.source !== code) {
			throw new Error(`a page's player script is not src/player/player.ts as it is now (${file})`);
		}
		map.merge(
			await convert({
				code,
				ast,
				coverage: { url: pathToFileURL(playerFile).href, functions: entry.functions },
			})
		);
	}
}

const pct = (covered, total) => (total === 0 ? 100 : (covered * 100) / total);
const rows = map.files().map(file => {
	const summary = map.fileCoverageFor(file).toSummary();
	return [path.relative(root, file), summary.statements.pct, summary.branches.pct];
});
for (const [file, statements, branches] of rows.sort((a, b) => a[1] - b[1])) {
	process.stdout.write(
		`${String(statements).padStart(6)}%  ${String(branches).padStart(6)}%  ${file}\n`
	);
}
const total = map.getCoverageSummary();
const result = {
	statements: pct(total.statements.covered, total.statements.total),
	branches: pct(total.branches.covered, total.branches.total),
};
process.stdout.write(
	`Total: statements ${result.statements.toFixed(1)}% (${total.statements.covered}/${total.statements.total}), ` +
		`branches ${result.branches.toFixed(1)}% (${total.branches.covered}/${total.branches.total})\n`
);
const low = Object.entries(FLOOR).filter(([key, floor]) => result[key] < floor);
if (low.length > 0) {
	console.error(`Below the floor: ${low.map(([key, floor]) => `${key} < ${floor}%`).join(', ')}`);
	process.exitCode = 1;
}
