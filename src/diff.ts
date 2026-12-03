// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import type { Rgba } from './media.ts';

/** Per-channel tolerance, so antialiasing does not count as a change. */
export const TOLERANCE = 8;

function differs(a: Rgba, b: Rgba, tolerance: number): Uint8Array {
	const mask = new Uint8Array(a.width * a.height);
	for (let i = 0; i < mask.length; i++) {
		const o = i * 4;
		if (
			Math.abs(a.data[o] - b.data[o]) > tolerance ||
			Math.abs(a.data[o + 1] - b.data[o + 1]) > tolerance ||
			Math.abs(a.data[o + 2] - b.data[o + 2]) > tolerance
		) {
			mask[i] = 1;
		}
	}
	return mask;
}

const sameSize = (a: Rgba, b: Rgba) => a.width === b.width && a.height === b.height;

export interface StillDiff {
	/** Pixels that changed from before to after, less the noise. */
	changed: number;
	/** Pixels that differ between the two before runs; -1 when there is no second run. */
	noise: number;
	/** Red where it changed, over a faded after image. Undefined when the sizes differ. */
	overlay?: Rgba;
	note?: string;
}

/**
 * Compares the still of a stop. Pixels that also differ between `before` and
 * `before2` changed with live data or a clock, not with the code, so they do
 * not count.
 */
export function diffStills(
	before: Rgba,
	after: Rgba,
	before2?: Rgba,
	tolerance = TOLERANCE
): StillDiff {
	if (!sameSize(before, after)) {
		return {
			changed: after.width * after.height,
			noise: -1,
			note: `size ${before.width}x${before.height} -> ${after.width}x${after.height}`,
		};
	}
	const changed = differs(before, after, tolerance);
	let noise = -1;
	if (before2 && sameSize(before, before2)) {
		const noisy = differs(before, before2, tolerance);
		noise = 0;
		for (let i = 0; i < noisy.length; i++) {
			if (noisy[i]) {
				noise++;
				changed[i] = 0;
			}
		}
	}
	const overlay = new Uint8Array(after.data.length);
	let count = 0;
	for (let i = 0; i < changed.length; i++) {
		const o = i * 4;
		if (changed[i]) {
			count++;
			overlay[o] = 230;
			overlay[o + 1] = 0;
			overlay[o + 2] = 0;
		} else {
			for (let c = 0; c < 3; c++) {
				overlay[o + c] = Math.round(after.data[o + c] * 0.3 + 255 * 0.7);
			}
		}
		overlay[o + 3] = 255;
	}
	return {
		changed: count,
		noise,
		overlay: { width: after.width, height: after.height, data: overlay },
	};
}

export interface DiffLine {
	kind: ' ' | '-' | '+';
	text: string;
	/** The line also changed between the two before runs: live data, not code. */
	noise?: boolean;
}

/** Above this many cells, the exact table costs too much memory; see `roughScript`. */
const MAX_CELLS = 4_000_000;

/**
 * Edit script of two line lists. The common head and tail are cut first: an
 * ARIA snapshot has thousands of lines, and the table below is their product.
 */
function editScript(a: string[], b: string[]): DiffLine[] {
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) {
		head++;
	}
	let tail = 0;
	while (
		tail < a.length - head &&
		tail < b.length - head &&
		a[a.length - 1 - tail] === b[b.length - 1 - tail]
	) {
		tail++;
	}
	const same = (lines: string[]) => lines.map(text => ({ kind: ' ' as const, text }));
	return [
		...same(a.slice(0, head)),
		...middleScript(a.slice(head, a.length - tail), b.slice(head, b.length - tail)),
		...same(a.slice(a.length - tail)),
	];
}

function middleScript(a: string[], b: string[]): DiffLine[] {
	const n = a.length;
	const m = b.length;
	if (n * m > MAX_CELLS) {
		return roughScript(a, b);
	}
	const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
		}
	}
	const out: DiffLine[] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[i] === b[j]) {
			out.push({ kind: ' ', text: a[i] });
			i++;
			j++;
		} else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
			out.push({ kind: '-', text: a[i++] });
		} else {
			out.push({ kind: '+', text: b[j++] });
		}
	}
	while (i < n) {
		out.push({ kind: '-', text: a[i++] });
	}
	while (j < m) {
		out.push({ kind: '+', text: b[j++] });
	}
	return out;
}

/**
 * A linear diff for a middle too large for the table: a line that the other
 * side holds as often is the same, the rest is removed or added. It loses the
 * order of moved lines, which an exact diff would show.
 */
function roughScript(a: string[], b: string[]): DiffLine[] {
	const left = new Map<string, number>();
	for (const line of b) {
		left.set(line, (left.get(line) ?? 0) + 1);
	}
	const out: DiffLine[] = [];
	for (const line of a) {
		const count = left.get(line) ?? 0;
		if (count > 0) {
			left.set(line, count - 1);
			out.push({ kind: ' ', text: line });
		} else {
			out.push({ kind: '-', text: line });
		}
	}
	const kept = new Map<string, number>();
	for (const line of a) {
		kept.set(line, (kept.get(line) ?? 0) + 1);
	}
	for (const line of b) {
		const count = kept.get(line) ?? 0;
		if (count > 0) {
			kept.set(line, count - 1);
		} else {
			out.push({ kind: '+', text: line });
		}
	}
	return out;
}

/**
 * Marks the changes of `script` that live data explains. In each hunk, the
 * n-th removed line pairs with the n-th added line. A pair is noise when its
 * removed line also changed between the two before runs: a clock reads
 * differently on every run. A line with no pair is noise when the second
 * before run removed or added the same line.
 */
function markNoise(script: DiffLine[], beforeRuns: DiffLine[]) {
	const changedBefore = new Set(
		beforeRuns.filter(line => line.kind === '-').map(line => line.text)
	);
	const addedBefore = new Set(beforeRuns.filter(line => line.kind === '+').map(line => line.text));
	let i = 0;
	while (i < script.length) {
		if (script[i].kind === ' ') {
			i++;
			continue;
		}
		let end = i;
		while (end < script.length && script[end].kind !== ' ') {
			end++;
		}
		const hunk = script.slice(i, end);
		const removed = hunk.filter(line => line.kind === '-');
		const added = hunk.filter(line => line.kind === '+');
		removed.forEach((line, k) => {
			if (changedBefore.has(line.text)) {
				line.noise = true;
				if (added[k]) {
					added[k].noise = true;
				}
			}
		});
		added.slice(removed.length).forEach(line => {
			if (addedBefore.has(line.text)) {
				line.noise = true;
			}
		});
		i = end;
	}
}

export interface TextDiff {
	added: number;
	removed: number;
	/** Changed lines that also changed between the two before runs. Not in `added` or `removed`. */
	noise: number;
	/** Changed lines with `context` unchanged lines around them; `null` marks a gap. */
	lines: (DiffLine | null)[];
}

export function diffText(before: string, after: string, context = 1, before2?: string): TextDiff {
	const script = editScript(before.split('\n'), after.split('\n'));
	if (before2 !== undefined) {
		markNoise(script, editScript(before.split('\n'), before2.split('\n')));
	}
	const keep = new Uint8Array(script.length);
	script.forEach((line, index) => {
		if (line.kind === ' ') {
			return;
		}
		for (
			let k = Math.max(0, index - context);
			k <= Math.min(script.length - 1, index + context);
			k++
		) {
			keep[k] = 1;
		}
	});
	const lines: (DiffLine | null)[] = [];
	let gap = false;
	script.forEach((line, index) => {
		if (!keep[index]) {
			gap = true;
			return;
		}
		if (gap && lines.length > 0) {
			lines.push(null);
		}
		gap = false;
		lines.push(line);
	});
	return {
		added: script.filter(line => line.kind === '+' && !line.noise).length,
		removed: script.filter(line => line.kind === '-' && !line.noise).length,
		noise: script.filter(line => line.kind !== ' ' && line.noise).length,
		lines,
	};
}
