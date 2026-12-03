// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { closeSync, constants, lstatSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { sizeOf } from './sizes.ts';

/** A box in CSS pixels of the viewport. */
export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}

export interface CursorEvent {
	type: 'cursor';
	t: number;
	x: number;
	y: number;
}

export interface PressEvent {
	type: 'down' | 'up';
	t: number;
	x: number;
	y: number;
}

export interface KeyEvent {
	type: 'key';
	t: number;
	label: string;
}

/** A span where the page only waited for the app. Playback can skip it. */
export interface IdleEvent {
	type: 'idle';
	t: number;
	until: number;
}

export interface StopEvent {
	type: 'stop';
	t: number;
	name: string;
	/** Milliseconds to hold. Ignored when `pause` is set. */
	wait: number;
	pause: boolean;
	caption?: string;
	reason?: string;
	boxes: Box[];
	/** Relative to the side's folder. */
	still: string;
	aria: string;
}

/** An action's caption: shown from `t`, before the action, until the action is done. */
export interface SayEvent {
	type: 'say';
	t: number;
	until: number;
	text: string;
	/** The action's target. */
	boxes: Box[];
	/** Milliseconds playback holds at `t`, so the viewer reads the text before the action. */
	hold: number;
}

export interface FailEvent {
	type: 'fail';
	t: number;
	/** The first line of the error. */
	message: string;
	/** The rest, such as Playwright's call log, which names the locator. */
	detail?: string;
}

export type TimelineEvent =
	| CursorEvent
	| PressEvent
	| KeyEvent
	| IdleEvent
	| StopEvent
	| SayEvent
	| FailEvent;

export interface Timeline {
	version: 1;
	title: string;
	side: string;
	baseUrl: string;
	viewport: { width: number; height: number };
	/** `phone`: a touch screen; the player draws a finger dot for the cursor. */
	device?: 'desktop' | 'phone';
	/** The size the side recorded on, by name. */
	size?: string;
	realTime: boolean;
	/** Times below are milliseconds after this wall-clock time. */
	start: number;
	/** Milliseconds from the start to the last frame of the clip. */
	duration: number;
	/** Relative to the side's folder. */
	video: string;
	events: TimelineEvent[];
}

/** A stop name becomes a file name. */
export const STOP_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** The file names that the recorder gives a stop's still and ARIA snapshot. */
export const stillOf = (name: string) => `stops/${name}.webp`;
export const ariaOf = (name: string) => `aria/${name}.txt`;

/** Whether a size name is one that `sizeOf` gives: it names a folder. */
export function isSizeName(name: unknown): name is string {
	try {
		return typeof name === 'string' && sizeOf(name).name === name;
	} catch {
		return false;
	}
}

/**
 * Refuses a timeline whose fields that name files are not the recorder's own.
 * A run folder can come from another branch or another person, and a review
 * or a share reads and copies files by these names.
 */
export function checkTimeline(timeline: Timeline, file: string): Timeline {
	const bad = (what: string) => new Error(`${file}: ${what}, which a recording does not make`);
	if (typeof timeline !== 'object' || timeline === null) {
		throw bad('not a timeline');
	}
	// A side cut off while it was written can have no clip yet.
	if (timeline.video !== undefined && timeline.video !== 'video.mp4') {
		throw bad(`the clip ${JSON.stringify(timeline.video)}`);
	}
	if (timeline.size !== undefined && !isSizeName(timeline.size)) {
		throw bad(`the size ${JSON.stringify(timeline.size)}`);
	}
	if (timeline.events !== undefined && !Array.isArray(timeline.events)) {
		throw bad('events that are not a list');
	}
	for (const event of timeline.events ?? []) {
		if (event?.type !== 'stop') {
			continue;
		}
		if (typeof event.name !== 'string' || !STOP_NAME.test(event.name)) {
			throw bad(`the stop name ${JSON.stringify(event.name)}`);
		}
		if (event.still !== stillOf(event.name) || event.aria !== ariaOf(event.name)) {
			throw bad(`the files ${JSON.stringify([event.still, event.aria])} of stop ${event.name}`);
		}
	}
	return timeline;
}

/**
 * Reads a timeline.json, checked: see `checkTimeline`. A symlinked file or
 * side folder is refused, as it could bring a file from outside the run.
 */
export function readTimelineFile(file: string): Timeline {
	const refuse = () =>
		new Error(`${file} is a symlink, or in one: a timeline is read only inside its run`);
	if (lstatSync(path.dirname(file)).isSymbolicLink()) {
		throw refuse();
	}
	// O_NOFOLLOW refuses a symlink as the file opens, so no link can be swapped
	// in between a check and the read. Windows has no such flag.
	let fd: number;
	try {
		fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ELOOP') {
			throw refuse();
		}
		throw error;
	}
	try {
		return checkTimeline(JSON.parse(readFileSync(fd, 'utf8')) as Timeline, file);
	} finally {
		closeSync(fd);
	}
}

export const stopsOf = (timeline: Timeline) =>
	timeline.events.filter((event): event is StopEvent => event.type === 'stop');
