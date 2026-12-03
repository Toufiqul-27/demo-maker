// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { describe, expect, it } from 'vite-plus/test';

import { sizeLabel } from '../pages.ts';
import { scriptSizes, SIZES, sizeOf, sizesOf } from '../sizes.ts';

describe('sizes', () => {
	it('names the common screens, with touch for a phone and a tablet', () => {
		expect(sizeOf('phone')).toEqual({ name: 'phone', width: 390, height: 844, touch: true });
		expect(sizeOf('tablet')).toMatchObject({ width: 820, height: 1180, touch: true });
		expect(sizeOf('laptop')).toMatchObject({ width: 1280, height: 800, touch: false });
		expect(sizeOf('desktop')).toMatchObject({ width: 1920, height: 1080, touch: false });
	});

	it('takes any width by height, with a name a folder can hold', () => {
		expect(sizeOf('1080x480')).toEqual({
			name: '1080x480',
			width: 1080,
			height: 480,
			touch: false,
		});
		expect(sizeOf('1080x480:touch')).toEqual({
			name: '1080x480-touch',
			width: 1080,
			height: 480,
			touch: true,
		});
		// The folder name reads back as the same size.
		expect(sizeOf('1080x480-touch')).toEqual(sizeOf('1080x480:touch'));
		for (const bad of ['huge', '1080', '1080x', 'x480', '1080x480:mouse', '1x1', 'toString']) {
			expect(() => sizeOf(bad)).toThrow(/a size is phone, tablet, laptop, desktop or WIDTHxHEIGHT/);
		}
	});

	it('reads a comma list once each, and nothing when the option is not given', () => {
		expect(sizesOf(undefined)).toBeUndefined();
		expect(sizesOf('laptop, phone,laptop')?.map(size => size.name)).toEqual(['laptop', 'phone']);
		expect(() => sizesOf(' , ')).toThrow(/names no size/);
	});

	it("takes a script's sizes, else what its older device and viewport meant, else a laptop", () => {
		expect(scriptSizes({ sizes: ['phone', 'tablet'] })).toEqual([SIZES.phone, SIZES.tablet]);
		expect(scriptSizes({ device: 'phone' })).toEqual([SIZES.phone]);
		expect(scriptSizes({ viewport: { width: 1280, height: 800 } })).toEqual([SIZES.laptop]);
		expect(scriptSizes({ viewport: { width: 1000, height: 700 } })[0].name).toBe('1000x700');
		expect(scriptSizes({})).toEqual([SIZES.laptop]);
	});

	it('labels the tabs of a page', () => {
		expect(sizeLabel('laptop')).toBe('Laptop');
		expect(sizeLabel('1080x480')).toBe('1080 × 480');
		expect(sizeLabel('1080x480-touch')).toBe('1080 × 480 touch');
	});
});
