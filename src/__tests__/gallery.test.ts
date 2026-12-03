// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vite-plus/test';

import { gallery } from '../gallery.ts';
import { writeWebp } from '../media.ts';
import { tempDirs } from './tempDir.ts';

const tempDir = tempDirs();

/** A screenshot of one color, as a WebP file with the given name. */
async function shot(dir: string, name: string, rgb: [number, number, number], width = 8) {
	mkdirSync(dir, { recursive: true });
	const data = new Uint8Array(width * 6 * 4);
	for (let i = 0; i < data.length; i += 4) {
		data.set([...rgb, 255], i);
	}
	await writeWebp(path.join(dir, name), { width, height: 6, data });
}

/** The heading of each section, in page order: the name and its state. */
const headings = (html: string) =>
	[...html.matchAll(/<h2>(.*?) <small>(.*?)<\/small><\/h2>/g)].map(([, name, state]) => [
		name,
		state,
	]);

describe('gallery', () => {
	it('refuses an after folder that is not there', async () => {
		const dir = tempDir('demo-gallery-');
		await expect(
			gallery({
				before: path.join(dir, 'before'),
				after: path.join(dir, 'after'),
				out: path.join(dir, 'out'),
			})
		).rejects.toThrow(/no folder/);
	});

	it('refuses an after folder with no screenshots', async () => {
		const dir = tempDir('demo-gallery-');
		mkdirSync(path.join(dir, 'after'));
		writeFileSync(path.join(dir, 'after', 'notes.txt'), 'not a screenshot');
		await expect(
			gallery({
				before: path.join(dir, 'before'),
				after: path.join(dir, 'after'),
				out: path.join(dir, 'out'),
			})
		).rejects.toThrow(/has no screenshots/);
	});

	it('pairs each screenshot by name, and says what changed, what is new and what is gone', async () => {
		const dir = tempDir('demo-gallery-');
		const before = path.join(dir, 'before');
		const after = path.join(dir, 'after');
		await shot(before, 'changed.webp', [255, 0, 0]);
		await shot(after, 'changed.webp', [0, 0, 255]);
		await shot(before, 'same.webp', [0, 128, 0]);
		await shot(after, 'same.webp', [0, 128, 0]);
		await shot(before, 'resized.webp', [0, 128, 0]);
		await shot(after, 'resized.webp', [0, 128, 0], 10);
		await shot(after, 'added.webp', [0, 0, 0]);
		await shot(before, 'removed.webp', [0, 0, 0]);
		const out = path.join(dir, 'out');
		const html = readFileSync(
			await gallery({ before, after, out, title: 'Tabs & <panels>' }),
			'utf8'
		);

		expect(html).toContain('<title>Tabs &amp; &lt;panels&gt;</title>');
		expect(html).toContain('4 screenshots, 2 with a change; only in before: removed.webp.');
		const order = headings(html);
		expect(Object.fromEntries(order)).toEqual({
			'added.webp': 'new',
			'changed.webp': '48 pixels changed (100.00 %)',
			'resized.webp': 'size 8x6 -&gt; 10x6',
			'same.webp': 'no change',
		});
		// A pair with no count (new, or of two sizes) comes first, then the most changed.
		expect(order.map(([name]) => name).slice(2)).toEqual(['changed.webp', 'same.webp']);

		const section = (name: string) =>
			html.slice(
				html.indexOf(`<h2>${name}`),
				html.indexOf('</section>', html.indexOf(`<h2>${name}`))
			);
		expect(section('added.webp')).not.toContain('before/added.webp');
		expect(section('resized.webp')).not.toContain('diff/');
		expect(section('changed.webp')).toContain('diff/changed.webp.webp');
		expect(existsSync(path.join(out, 'diff', 'changed.webp.webp'))).toBe(true);
		expect(existsSync(path.join(out, 'before', 'removed.webp'))).toBe(false);
	});

	it('shows every screenshot as new when there is no before folder', async () => {
		const dir = tempDir('demo-gallery-');
		const after = path.join(dir, 'after');
		await shot(after, 'home.webp', [0, 0, 0]);
		const html = readFileSync(
			await gallery({ before: path.join(dir, 'before'), after, out: path.join(dir, 'out') }),
			'utf8'
		);
		expect(html).toContain('1 screenshots, 1 with a change. Changes first.');
		expect(headings(html)).toEqual([['home.webp', 'new']]);
		expect(html).toContain('<title>Before and after</title>');
	});
});
