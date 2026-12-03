// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import path from 'node:path';

import fc from 'fast-check';
import { describe, expect, it } from 'vite-plus/test';

import { diffStills, diffText } from '../diff.ts';
import { readRgba, type Rgba, writeWebp } from '../media.ts';
import { tempDirs } from './tempDir.ts';

const tempDir = tempDirs();

const image = (width: number, height: number, paint?: (x: number, y: number) => number[]): Rgba => {
	const data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const [r, g, b] = paint?.(x, y) ?? [255, 255, 255];
			data.set([r, g, b, 255], (y * width + x) * 4);
		}
	}
	return { width, height, data };
};

const inBox = (x: number, y: number, x0: number, y0: number, size: number) =>
	x >= x0 && x < x0 + size && y >= y0 && y < y0 + size;

describe('diffStills', () => {
	it('finds no change in the same image', () => {
		const a = image(20, 10);
		expect(diffStills(a, image(20, 10), image(20, 10))).toMatchObject({ changed: 0, noise: 0 });
	});

	it('ignores a change within the tolerance', () => {
		const a = image(20, 10);
		const b = image(20, 10, () => [250, 250, 250]);
		expect(diffStills(a, b).changed).toBe(0);
	});

	it('counts a real change and marks it red', () => {
		const a = image(20, 10);
		const b = image(20, 10, (x, y) => (inBox(x, y, 0, 0, 2) ? [0, 0, 0] : [255, 255, 255]));
		const diff = diffStills(a, b);
		expect(diff.changed).toBe(4);
		expect(Array.from(diff.overlay!.data.slice(0, 4))).toEqual([230, 0, 0, 255]);
		expect(diff.overlay!.data[4 * 5]).toBe(255);
	});

	it('masks pixels that also differ between the two before runs', () => {
		const tile = (x: number, y: number) => (inBox(x, y, 10, 0, 3) ? [0, 100, 0] : [255, 255, 255]);
		const label = (x: number, y: number) => (inBox(x, y, 0, 0, 2) ? [0, 0, 0] : [255, 255, 255]);
		const before = image(20, 10);
		const before2 = image(20, 10, tile);
		const after = image(20, 10, (x, y) => (inBox(x, y, 10, 0, 3) ? tile(x, y) : label(x, y)));
		const diff = diffStills(before, after, before2);
		expect(diff.noise).toBe(9);
		expect(diff.changed).toBe(4);
	});

	it('reports a size change', () => {
		expect(diffStills(image(20, 10), image(20, 12))).toMatchObject({
			changed: 240,
			note: 'size 20x10 -> 20x12',
		});
	});

	it('round-trips a still through lossless WebP', async () => {
		const file = path.join(tempDir('demo-diff-'), 'still.webp');
		const original = image(33, 17, (x, y) => [(x * 7) % 256, (y * 13) % 256, (x * y) % 256]);
		await writeWebp(file, original);
		const back = await readRgba(file);
		expect(diffStills(original, back, undefined, 0).changed).toBe(0);
	});
});

describe('diffText', () => {
	it('shows a renamed button as one removed and one added line', () => {
		const before = ['- heading "Teams"', '- button "Save"', '- table', '- row "Lions"'].join('\n');
		const after = ['- heading "Teams"', '- button "Save team"', '- table', '- row "Lions"'].join(
			'\n'
		);
		const diff = diffText(before, after);
		expect(diff).toMatchObject({ added: 1, removed: 1 });
		expect(diff.lines).toEqual([
			{ kind: ' ', text: '- heading "Teams"' },
			{ kind: '-', text: '- button "Save"' },
			{ kind: '+', text: '- button "Save team"' },
			{ kind: ' ', text: '- table' },
		]);
	});

	it('marks a gap between two distant changes', () => {
		const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].join('\n');
		const after = ['A', 'b', 'c', 'd', 'e', 'f', 'G'].join('\n');
		const diff = diffText(before, after);
		expect(diff.lines).toContain(null);
	});

	it('handles thousands of lines with one change', () => {
		const lines = Array.from({ length: 20_000 }, (_, i) => `- row "${i}"`);
		const after = [...lines];
		after[10_000] = '- row "changed"';
		expect(diffText(lines.join('\n'), after.join('\n'))).toMatchObject({ added: 1, removed: 1 });
	});

	it('is empty for the same text', () => {
		expect(diffText('a\nb', 'a\nb')).toEqual({ added: 0, removed: 0, noise: 0, lines: [] });
	});

	it('counts a clock that reads differently on every run as noise', () => {
		const page = (clock: string, label: string) =>
			['- heading "Teams"', `- text "Updated ${clock}"`, `- button "${label}"`].join('\n');
		const diff = diffText(
			page('3 min ago', 'Save'),
			page('5 min ago', 'Save team'),
			1,
			page('4 min ago', 'Save')
		);
		expect(diff).toMatchObject({ added: 1, removed: 1, noise: 2 });
		expect(diff.lines.filter(line => line?.noise).map(line => line!.kind)).toEqual(['-', '+']);
	});

	it('stays fast and small for changes far apart in a long snapshot', () => {
		const lines = Array.from({ length: 25_000 }, (_, i) => `- row "${i}"`);
		const after = [...lines];
		after[0] = '- row "first"';
		after[24_999] = '- row "last"';
		const began = performance.now();
		const diff = diffText(lines.join('\n'), after.join('\n'));
		expect(performance.now() - began).toBeLessThan(2000);
		expect(diff).toMatchObject({ added: 2, removed: 2 });
	});
});

describe('diffText, for any two texts', () => {
	// Few distinct lines, so that the texts share lines and the diff has work to do.
	const text = fc
		.array(fc.constantFrom('a', 'b', 'c', 'd', ''), { maxLength: 40 })
		.map(lines => lines.join('\n'));
	const everything = 1_000_000;
	const side = (diff: ReturnType<typeof diffText>, drop: '+' | '-') =>
		diff.lines
			.filter(line => line !== null && line.kind !== drop)
			.map(line => line?.text)
			.join('\n');

	it('rebuilds each side from the shown lines', () => {
		fc.assert(
			fc.property(text, text, (before, after) => {
				const diff = diffText(before, after, everything);
				if (before === after) {
					expect(diff).toEqual({ added: 0, removed: 0, noise: 0, lines: [] });
					return;
				}
				expect(diff.lines).not.toContain(null);
				expect(side(diff, '+')).toBe(before);
				expect(side(diff, '-')).toBe(after);
				expect(diff.added - diff.removed).toBe(
					after.split('\n').length - before.split('\n').length
				);
			})
		);
	});

	it('counts no noise when the second before run is the same, and only noise when it is the after', () => {
		fc.assert(
			fc.property(text, text, (before, after) => {
				const plain = diffText(before, after);
				expect(diffText(before, after, 1, before)).toEqual(plain);
				expect(diffText(before, after, 1, after)).toMatchObject({
					added: 0,
					removed: 0,
					noise: plain.added + plain.removed,
				});
			})
		);
	});
});

describe('diffStills, for any two images', () => {
	const pair = fc
		.record({ width: fc.integer({ min: 1, max: 6 }), height: fc.integer({ min: 1, max: 6 }) })
		.chain(({ width, height }) => {
			const rgba = fc
				.uint8Array({ minLength: width * height * 4, maxLength: width * height * 4 })
				.map((data): Rgba => ({ width, height, data }));
			return fc.tuple(rgba, rgba);
		});

	it('counts the same change both ways, and none against itself', () => {
		fc.assert(
			fc.property(pair, ([a, b]) => {
				const changed = diffStills(a, b).changed;
				expect(changed).toBe(diffStills(b, a).changed);
				expect(changed).toBeGreaterThanOrEqual(0);
				expect(changed).toBeLessThanOrEqual(a.width * a.height);
				expect(diffStills(a, a).changed).toBe(0);
			})
		);
	});

	it('counts no change that the second before run also shows', () => {
		fc.assert(
			fc.property(pair, ([a, b]) => {
				const diff = diffStills(a, b, b);
				expect(diff.changed).toBe(0);
				expect(diff.noise).toBe(diffStills(a, b).changed);
			})
		);
	});
});
