// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

export type PaceName = 'calm' | 'normal' | 'brisk';

/** All times are milliseconds. */
export interface Pace {
	/** Cursor travel: base time, time a pixel, and the cap. */
	travelBase: number;
	travelPerPixel: number;
	travelMax: number;
	/** Hold on the target before a press, so the eye arrives first. */
	dwell: number;
	/** Time between two typed characters. */
	typing: number;
	/** The page must be quiet this long before the action counts as settled. */
	settleQuiet: number;
	/** A beat after the page settles, before the next action. */
	beat: number;
	/** One smooth scroll. */
	scroll: number;
}

const NORMAL: Pace = {
	travelBase: 350,
	travelPerPixel: 0.4,
	travelMax: 800,
	dwell: 200,
	typing: 55,
	settleQuiet: 300,
	beat: 400,
	scroll: 600,
};

const SCALE: Record<PaceName, number> = { calm: 1.5, normal: 1, brisk: 0.6 };

export function paceOf(name: PaceName = 'normal', override: Partial<Pace> = {}): Pace {
	const scale = SCALE[name];
	// A script runs with its types stripped, not checked: a misspelled name gets
	// here, and would make every time NaN.
	if (scale === undefined) {
		throw new Error(`pace is calm, normal or brisk, not ${String(name)}`);
	}
	const scaled = Object.fromEntries(
		Object.entries(NORMAL).map(([key, value]) =>
			// A rate is the inverse of a time: a calmer pace moves fewer pixels a millisecond.
			[key, key === 'travelPerPixel' ? value * scale : Math.round(value * scale)]
		)
	) as unknown as Pace;
	return { ...scaled, ...override };
}

export const travelMs = (distance: number, pace: Pace) =>
	Math.round(Math.min(pace.travelMax, pace.travelBase + distance * pace.travelPerPixel));

export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export interface Point {
	x: number;
	y: number;
}

/** One frame of browser time at 60 Hz. */
export const STEP_MS = 16;

/**
 * The points of an eased cursor move from `from` to `to`, one per step. The path
 * bows a little to the side, as a hand does; a straight line reads as a robot.
 */
export function cursorPath(from: Point, to: Point, pace: Pace): Point[] {
	const dx = to.x - from.x;
	const dy = to.y - from.y;
	const distance = Math.hypot(dx, dy);
	if (distance < 1) {
		return [to];
	}
	const steps = Math.max(1, Math.round(travelMs(distance, pace) / STEP_MS));
	const bow = Math.min(40, distance * 0.08);
	const nx = -dy / distance;
	const ny = dx / distance;
	const points: Point[] = [];
	for (let i = 1; i <= steps; i++) {
		const progress = easeInOut(i / steps);
		const lift = Math.sin(progress * Math.PI) * bow;
		points.push({
			x: from.x + dx * progress + nx * lift,
			y: from.y + dy * progress + ny * lift,
		});
	}
	points[points.length - 1] = to;
	return points;
}
