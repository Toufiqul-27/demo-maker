// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import fc from 'fast-check';
import { describe, expect, it } from 'vite-plus/test';

import { cursorPath, paceOf, type Point, STEP_MS, travelMs } from '../pace.ts';

describe('pace', () => {
	it('scales every time with the pace name', () => {
		const normal = paceOf('normal');
		const calm = paceOf('calm');
		const brisk = paceOf('brisk');
		expect(calm.dwell).toBeGreaterThan(normal.dwell);
		expect(brisk.dwell).toBeLessThan(normal.dwell);
		expect(travelMs(500, calm)).toBeGreaterThan(travelMs(500, brisk));
	});

	it('types ten characters in about half a second at normal pace', () => {
		const ms = paceOf('normal').typing * 10;
		expect(ms).toBeGreaterThan(400);
		expect(ms).toBeLessThan(700);
	});

	it('lets one action override one time', () => {
		expect(paceOf('normal', { dwell: 0 })).toMatchObject({ dwell: 0, typing: 55 });
	});

	it('takes longer for a longer move, up to the cap', () => {
		const pace = paceOf('normal');
		expect(travelMs(100, pace)).toBeLessThan(travelMs(600, pace));
		expect(travelMs(5000, pace)).toBe(pace.travelMax);
	});

	it('makes an eased path that ends on the target', () => {
		const pace = paceOf('normal');
		const from = { x: 0, y: 0 };
		const to = { x: 600, y: 0 };
		const points = cursorPath(from, to, pace);
		expect(points.length).toBe(Math.round(travelMs(600, pace) / STEP_MS));
		expect(points.at(-1)).toEqual(to);
		const first = points[0].x;
		const middle =
			points[Math.floor(points.length / 2)].x - points[Math.floor(points.length / 2) - 1].x;
		expect(first).toBeLessThan(middle);
		expect(Math.max(...points.map(point => Math.abs(point.y)))).toBeGreaterThan(0);
	});

	it('does not move for a zero distance', () => {
		expect(cursorPath({ x: 5, y: 5 }, { x: 5, y: 5 }, paceOf())).toEqual([{ x: 5, y: 5 }]);
	});

	it('moves the cursor slower at a calmer pace', () => {
		expect(paceOf('calm').travelPerPixel).toBeGreaterThan(paceOf('brisk').travelPerPixel);
	});

	it('refuses a pace name it does not know, which a script with stripped types can pass', () => {
		expect(() => paceOf('slow' as 'calm')).toThrow('pace is calm, normal or brisk, not slow');
	});
});

describe('cursorPath, for any move', () => {
	const point = fc.record({
		x: fc.integer({ min: -2000, max: 2000 }),
		y: fc.integer({ min: -2000, max: 2000 }),
	});
	const paceName = fc.constantFrom('calm' as const, 'normal' as const, 'brisk' as const);

	const offSegment = (p: Point, a: Point, b: Point) => {
		const dx = b.x - a.x;
		const dy = b.y - a.y;
		const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
		return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
	};

	it('ends on the target, with one point a step, and stays near the line', () => {
		fc.assert(
			fc.property(point, point, paceName, (from, to, name) => {
				const pace = paceOf(name);
				const points = cursorPath(from, to, pace);
				expect(points.at(-1)).toEqual(to);
				const distance = Math.hypot(to.x - from.x, to.y - from.y);
				if (distance < 1) {
					expect(points).toHaveLength(1);
					return;
				}
				expect(points).toHaveLength(Math.max(1, Math.round(travelMs(distance, pace) / STEP_MS)));
				const bow = Math.min(40, distance * 0.08);
				for (const p of points) {
					expect(offSegment(p, from, to)).toBeLessThanOrEqual(bow + 1e-6);
				}
			})
		);
	});
});
