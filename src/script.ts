// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import type { Locator, Page } from 'playwright';

import type { Pace, PaceName } from './pace.ts';
import type { Size } from './sizes.ts';

export interface ActionOptions {
	/** The pace of this action only. */
	pace?: PaceName | Partial<Pace>;
	/**
	 * What the action does, shown before it starts, with its target outlined.
	 * Playback holds there long enough to read it. A stop's caption is for what
	 * the screen shows once the action is done.
	 */
	caption?: string;
}

export interface TypeOptions extends ActionOptions {
	/** Select the field's text and delete it before typing. */
	clear?: boolean;
}

export interface DragOptions extends ActionOptions {
	/** `false` keeps the button down at the target, for a stop mid-drag; `release()` ends it. The default releases. */
	release?: boolean;
	/** Where to press on the source, from its top left corner. The default is its middle. */
	sourcePosition?: { x: number; y: number };
}

export interface StopOptions {
	/** Milliseconds to hold. The default is the script's `wait`. */
	wait?: number;
	/** Hold until the viewer continues. */
	pause?: boolean;
	caption?: string;
	highlight?: Locator | Locator[];
	/** Why this stop is expected to differ between before and after. */
	reason?: string;
	/** Elements to paint over in the still, such as a map that loads its tiles in any order. */
	mask?: Locator[];
}

/** What a script drives. Each action moves the visible cursor at the demo pace. */
export interface Demo {
	/** The Playwright page, for steps the Demo API does not cover. */
	readonly page: Page;
	/**
	 * The side that runs: `before`, `before2` or `after` from `record` (a feature
	 * runs as `after`), and the `--side` name, `demo` by default, from `run`.
	 */
	readonly side: string;
	/** The base URL of this run, for an app on another host. */
	readonly baseUrl: string;
	/** The size of this run, for a step that a touch screen or a small one does another way. */
	readonly size: Size;
	/** `phone` on a touch size, `desktop` on the others. Older scripts read this; `size` says more. */
	readonly device: Device;
	/** Goes to a path relative to the base URL. The time the page loads is idle. */
	goto(path: string, options?: ActionOptions): Promise<void>;
	click(target: Locator, options?: ActionOptions): Promise<void>;
	hover(target: Locator, options?: ActionOptions): Promise<void>;
	/** Clicks the field, then types one character at a time. */
	type(target: Locator, text: string, options?: TypeOptions): Promise<void>;
	/** Presses a key or a chord, for example `Control+Enter`, and shows it as a badge. */
	press(keys: string, options?: ActionOptions): Promise<void>;
	/** Scrolls the target into the middle of its scroll area, smoothly. */
	scroll(target: Locator, options?: ActionOptions): Promise<void>;
	/** Presses on `source`, moves to `target` with the button down, and releases. */
	drag(source: Locator, target: Locator, options?: DragOptions): Promise<void>;
	/** Releases the button that a `drag` with `release: false` kept down. */
	release(options?: ActionOptions): Promise<void>;
	/** Marks a named point. Playback holds here; the run keeps a still and an ARIA snapshot. */
	stop(name: string, options?: StopOptions): Promise<void>;
	/** Holds in real time. Playback does not skip it. */
	wait(ms: number): Promise<void>;
}

export interface DemoScript {
	title: string;
	/**
	 * `change` (the default): a before clip and an after clip of the same
	 * action. `feature`: one clip of something new, which has no before.
	 */
	kind?: 'change' | 'feature';
	/**
	 * The sizes to record when the command names none: `phone`, `tablet`,
	 * `laptop`, `desktop`, or `WIDTHxHEIGHT` (`:touch` for a touch screen). The
	 * default is a laptop.
	 */
	sizes?: string[];
	/** Older scripts: `phone` means `sizes: ['phone']`. */
	device?: Device;
	/** Older scripts: a size of this width and height. */
	viewport?: { width: number; height: number };
	pace?: PaceName;
	/** The default hold of a stop, in milliseconds. */
	wait?: number;
	/** Start playback in real time, with no idle span skipped. */
	realTime?: boolean;
	/** CSS selectors to hide on every page, such as a banner that is no part of the demo. */
	hide?: string[];
	/** CSS selectors to paint over in every still. The clip still shows them. */
	mask?: string[];
	run(demo: Demo): Promise<void>;
}

/**
 * Types a script. It returns its input, so a script that cannot resolve this
 * package can export the object and use `import type` only.
 */
export const defineDemo = (script: DemoScript): DemoScript => script;

export type Device = 'desktop' | 'phone';

export const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
/** A common phone, upright, in CSS pixels. */
export const PHONE_VIEWPORT = { width: 390, height: 844 };
export const DEFAULT_WAIT = 2000;
