// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll } from 'vite-plus/test';

/**
 * A maker of directories under the system temp directory. The directories it
 * makes are deleted after the tests of the file, failed ones too. Call it at
 * the top level of a test file.
 *
 * `/tmp` is a tmpfs with few inodes, so a test that leaves its directory fills
 * it a little at each run.
 */
export function tempDirs(): (prefix: string) => string {
	const made: string[] = [];
	afterAll(() => {
		for (const dir of made.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});
	return prefix => {
		const dir = mkdtempSync(path.join(tmpdir(), prefix));
		made.push(dir);
		return dir;
	};
}
