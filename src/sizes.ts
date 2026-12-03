// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

/** A screen that a run records on. */
export interface Size {
	/** `phone`, `tablet`, `laptop`, `desktop`, or `WIDTHxHEIGHT` (with `-touch` for a touch screen). */
	name: string;
	width: number;
	height: number;
	/** A touch screen: the app gets its touch layout, and the player draws a finger dot. */
	touch: boolean;
}

/** The named sizes. A run can also ask for any `WIDTHxHEIGHT`. */
export const SIZES = {
	phone: { name: 'phone', width: 390, height: 844, touch: true },
	tablet: { name: 'tablet', width: 820, height: 1180, touch: true },
	laptop: { name: 'laptop', width: 1280, height: 800, touch: false },
	desktop: { name: 'desktop', width: 1920, height: 1080, touch: false },
} as const satisfies Record<string, Size>;

const CUSTOM = /^(\d{2,5})x(\d{2,5})(?:[:-](touch))?$/;

/** A size by name, or `WIDTHxHEIGHT` with `:touch` for a touch screen. */
export function sizeOf(spec: string): Size {
	// Own keys only: `toString` is no size.
	if (Object.hasOwn(SIZES, spec)) {
		return (SIZES as Record<string, Size>)[spec];
	}
	const match = CUSTOM.exec(spec);
	if (!match) {
		throw new Error(
			`a size is ${Object.keys(SIZES).join(', ')} or WIDTHxHEIGHT (1080x480, 1080x480:touch), not "${spec}"`
		);
	}
	const touch = match[3] === 'touch';
	// The name goes in a folder name, so it has no colon.
	return {
		name: `${match[1]}x${match[2]}${touch ? '-touch' : ''}`,
		width: Number(match[1]),
		height: Number(match[2]),
		touch,
	};
}

/** A comma list of sizes, or nothing when the option is not given. */
export function sizesOf(value: string | undefined): Size[] | undefined {
	if (value === undefined) {
		return undefined;
	}
	const sizes = value
		.split(',')
		.map(spec => spec.trim())
		.filter(Boolean)
		.map(sizeOf);
	if (!sizes.length) {
		throw new Error('--sizes names no size');
	}
	return [...new Map(sizes.map(size => [size.name, size])).values()];
}

/**
 * The sizes a script asks for: its `sizes`, or what its older `device` and
 * `viewport` fields meant, or a laptop.
 */
export function scriptSizes(script: {
	sizes?: string[];
	device?: 'desktop' | 'phone';
	viewport?: { width: number; height: number };
}): Size[] {
	if (script.sizes?.length) {
		return script.sizes.map(sizeOf);
	}
	if (script.device === 'phone') {
		return [SIZES.phone];
	}
	const viewport = script.viewport;
	if (viewport) {
		const named = Object.values(SIZES).find(
			size => !size.touch && size.width === viewport.width && size.height === viewport.height
		);
		return [named ?? sizeOf(`${viewport.width}x${viewport.height}`)];
	}
	return [SIZES.laptop];
}
