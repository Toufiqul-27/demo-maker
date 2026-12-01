import { describe, expect, it } from 'vite-plus/test';

import { cursorPath, paceOf, STEP_MS, travelMs } from '../pace.ts';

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
});
