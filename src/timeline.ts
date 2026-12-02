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

export const stopsOf = (timeline: Timeline) =>
	timeline.events.filter((event): event is StopEvent => event.type === 'stop');
