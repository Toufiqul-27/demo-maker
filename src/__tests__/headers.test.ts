// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

const root = path.join(import.meta.dirname, '../..');

describe('source headers', () => {
	it('gives each source file its license and copyright in its first lines', () => {
		const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
			.split('\0')
			.filter(file => /\.(?:ts|mjs|sh|css)$/.test(file));
		expect(files.length).toBeGreaterThan(20);
		const missing = files.filter(file => {
			const head = readFileSync(path.join(root, file), 'utf8').split('\n', 4).join('\n');
			return !head.includes('SPDX-License-Identifier: MIT') || !head.includes('Copyright (c)');
		});
		expect(missing).toEqual([]);
	});
});
