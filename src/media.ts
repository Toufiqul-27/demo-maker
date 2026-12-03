// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

export interface Rgba {
	width: number;
	height: number;
	data: Uint8Array;
}

export type Codec = 'av1' | 'h264';

/** Runs a command, feeds it `input`, and returns its stdout. Fails with its stderr. */
export function run(command: string, args: string[], input?: Uint8Array): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		child.stdout.on('data', chunk => out.push(chunk));
		child.stderr.on('data', chunk => err.push(chunk));
		// After a spawn error, 'close' comes too: the first reason settles the promise.
		child.on('error', error =>
			reject(
				'code' in error && error.code === 'ENOENT'
					? new Error(
							`${command} is not on the PATH: install ffmpeg (it brings ffprobe), built with libsvtav1 and libwebp`
						)
					: error
			)
		);
		child.on('close', (code, signal) => {
			if (code === 0) {
				resolve(Buffer.concat(out));
				return;
			}
			if (signal) {
				// Such as the OOM killer during a long encode: no exit code, no 'error'.
				reject(new Error(`${command} was stopped by ${signal}`));
				return;
			}
			const text = Buffer.concat(err).toString().trim().slice(-2000);
			const encoder = /Unknown encoder '([^']+)'/.exec(text)?.[1];
			const hint =
				encoder === 'libsvtav1'
					? ' This ffmpeg has no AV1 encoder: install one built with libsvtav1, or record with --codec h264.'
					: encoder
						? ` This ffmpeg has no ${encoder}: install a build with it.`
						: '';
			reject(new Error(`${command} exited with ${code}: ${text}${hint}`));
		});
		child.stdin.on('error', () => {});
		child.stdin.end(input);
	});
}

const FFMPEG = ['-hide_banner', '-loglevel', 'error', '-y'];

/** Writes a lossless WebP from raw RGBA or from an encoded image such as a PNG. */
export async function writeWebp(file: string, image: Rgba | Uint8Array) {
	const input =
		image instanceof Uint8Array
			? ['-i', 'pipe:0']
			: [
					'-f',
					'rawvideo',
					'-pix_fmt',
					'rgba',
					'-s',
					`${image.width}x${image.height}`,
					'-i',
					'pipe:0',
				];
	await run(
		'ffmpeg',
		[
			...FFMPEG,
			...input,
			'-pix_fmt',
			'bgra',
			'-c:v',
			'libwebp',
			'-lossless',
			'1',
			'-compression_level',
			'4',
			'-frames:v',
			'1',
			// Absolute: a relative name could start with `-` and read as an option.
			path.resolve(file),
		],
		image instanceof Uint8Array ? image : image.data
	);
}

/**
 * The input options for one image file. A still or a screenshot can come from
 * someone else: only the PNG, WebP and JPEG demuxers may read it, by its
 * content (no concat list, no playlist, no sequence pattern), only from a
 * file, and an absolute path never reads as an option.
 */
const imageInput = (file: string) => [
	'-format_whitelist',
	'png_pipe,webp_pipe,jpeg_pipe',
	'-protocol_whitelist',
	'file',
	'-i',
	path.resolve(file),
];

export async function readRgba(file: string): Promise<Rgba> {
	const probe = await run('ffprobe', [
		'-v',
		'error',
		'-select_streams',
		'v:0',
		'-show_entries',
		'stream=width,height',
		'-of',
		'csv=p=0:s=x',
		...imageInput(file),
	]);
	const [width, height] = probe.toString().trim().split('x').map(Number);
	if (!width || !height) {
		throw new Error(`no image size in ${file}`);
	}
	const data = await run('ffmpeg', [
		...FFMPEG,
		...imageInput(file),
		'-f',
		'rawvideo',
		'-pix_fmt',
		'rgba',
		'pipe:1',
	]);
	return { width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
}

export interface Frame {
	/** Relative to the frame list file. */
	file: string;
	/** Milliseconds after the clip start. */
	t: number;
}

/**
 * A path as the concat list quotes it. A quote in the path would end the
 * quoted name, and what follows would read as list directives. A line break
 * cannot be written in the list at all.
 */
export function concatPath(file: string): string {
	if (/[\r\n]/.test(file)) {
		throw new Error(
			`a frame path with a line break cannot go in the concat list: ${JSON.stringify(file)}`
		);
	}
	return `'${file.replaceAll("'", "'\\''")}'`;
}

/**
 * Encodes frames that arrive only when the page paints. Each frame shows until
 * the next one, so the list gives every frame its own duration and ffmpeg
 * fills a constant rate from it.
 */
export async function encodeFrames(options: {
	frames: Frame[];
	/** Milliseconds; the last frame shows until then. */
	duration: number;
	dir: string;
	out: string;
	codec?: Codec;
	fps?: number;
}) {
	const { frames, duration, dir, out, codec = 'av1', fps = 30 } = options;
	if (frames.length === 0) {
		throw new Error('no frames to encode');
	}
	// Each image opens with the image demuxer's time base of 1/25 s, which snaps
	// every frame time to 40 ms; resampled to 30 fps, that repeats one frame in
	// six. `framerate 1000` on every entry keeps millisecond times.
	const lines = ['ffconcat version 1.0'];
	frames.forEach((frame, i) => {
		const end = i + 1 < frames.length ? frames[i + 1].t : Math.max(duration, frame.t + 1000 / fps);
		lines.push(
			`file ${concatPath(frame.file)}`,
			'option framerate 1000',
			`duration ${((end - frame.t) / 1000).toFixed(4)}`
		);
	});
	// The demuxer drops the duration of the last entry; a repeat makes it count.
	lines.push(`file ${concatPath(frames[frames.length - 1].file)}`, 'option framerate 1000');
	// Absolute, so a relative folder that starts with - is never an option.
	const list = path.resolve(dir, 'frames.ffconcat');
	writeFileSync(list, lines.join('\n') + '\n');
	const video =
		codec === 'av1'
			? ['-c:v', 'libsvtav1', '-preset', '8', '-crf', '38', '-svtav1-params', 'scm=1:tune=0']
			: ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-tune', 'stillimage'];
	await run('ffmpeg', [
		...FFMPEG,
		'-f',
		'concat',
		'-safe',
		'0',
		'-i',
		list,
		'-vf',
		`fps=${fps},scale=trunc(iw/2)*2:trunc(ih/2)*2`,
		'-t',
		(duration / 1000).toFixed(3),
		...video,
		'-pix_fmt',
		'yuv420p',
		'-movflags',
		'+faststart',
		path.resolve(out),
	]);
}

export async function videoDuration(file: string) {
	const out = await run('ffprobe', [
		'-v',
		'error',
		'-show_entries',
		'format=duration',
		'-of',
		'csv=p=0',
		file,
	]);
	return Number(out.toString().trim()) * 1000;
}
