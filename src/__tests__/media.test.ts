// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { existsSync, renameSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vite-plus/test';

import { concatPath, encodeFrames, readRgba, run, videoDuration, writeWebp } from '../media.ts';
import { tempDirs } from './tempDir.ts';

const tempDir = tempDirs();

const WIDTH = 320;
const HEIGHT = 64;

/** 60 JPEG frames of a box that moves 4 px a frame, as a 60 fps screencast gives. */
async function movingBox(dir: string, count = 60) {
	await run('ffmpeg', [
		'-hide_banner',
		'-loglevel',
		'error',
		'-f',
		'lavfi',
		'-i',
		`color=c=white:s=${WIDTH}x${HEIGHT}:r=60:d=${count / 60}`,
		'-f',
		'lavfi',
		'-i',
		'color=c=black:s=16x32:r=60',
		'-filter_complex',
		'[0][1]overlay=x=t*240:y=16:shortest=1',
		'-q:v',
		'2',
		path.join(dir, 'f%06d.jpg'),
	]);
	return Array.from({ length: count }, (_, i) => ({
		file: `f${String(i + 1).padStart(6, '0')}.jpg`,
		t: (i * 1000) / 60,
	}));
}

/** The left edge of the box in each frame of a clip. */
async function boxEdges(file: string) {
	const raw = await run('ffmpeg', [
		'-hide_banner',
		'-loglevel',
		'error',
		'-i',
		file,
		'-f',
		'rawvideo',
		'-pix_fmt',
		'gray',
		'pipe:1',
	]);
	const size = WIDTH * HEIGHT;
	const edges: number[] = [];
	for (let offset = 0; offset + size <= raw.length; offset += size) {
		const row = offset + 32 * WIDTH;
		let x = 0;
		while (x < WIDTH && raw[row + x] > 128) {
			x++;
		}
		edges.push(x);
	}
	return edges;
}

describe('concatPath', () => {
	it('quotes a path so that a quote in it cannot end the name', () => {
		expect(concatPath('/runs/a.png')).toBe("'/runs/a.png'");
		expect(concatPath("/runs/it's/a.png")).toBe("'/runs/it'\\''s/a.png'");
		expect(() => concatPath('/runs/a\nfile /etc/passwd')).toThrow(/line break/);
	});
});

describe('encodeFrames', () => {
	it("encodes frames whose names hold a quote, as encodeFrames' callers may give", async () => {
		const dir = tempDir('demo-media-');
		const frames = (await movingBox(dir, 6)).slice(0, 6).map(frame => {
			const file = `it's ${frame.file}`;
			renameSync(path.join(dir, frame.file), path.join(dir, file));
			return { ...frame, file };
		});
		const out = path.join(dir, 'out.mp4');
		await encodeFrames({ frames, duration: 1000, dir, out, codec: 'h264' });
		expect(await videoDuration(out)).toBeGreaterThan(500);
	}, 60_000);

	it('keeps an even motion: no repeated frame and no jump', async () => {
		const dir = tempDir('demo-media-');
		const frames = await movingBox(dir);
		const out = path.join(dir, 'out.mp4');
		await encodeFrames({ frames, duration: 1000, dir, out, codec: 'h264' });
		const edges = await boxEdges(out);
		const steps = edges
			.slice(1)
			.map((edge, i) => edge - edges[i])
			.filter((_, i) => edges[i + 1] < WIDTH - 20);
		// 240 px a second at 30 fps is 8 px a frame.
		expect(steps.length).toBeGreaterThan(20);
		for (const step of steps) {
			expect(step).toBeGreaterThanOrEqual(6);
			expect(step).toBeLessThanOrEqual(10);
		}
	}, 60_000);

	it('shows the last frame until the end of the clip', async () => {
		const dir = tempDir('demo-media-');
		const frames = (await movingBox(dir, 6)).slice(0, 6);
		const out = path.join(dir, 'out.mp4');
		await encodeFrames({ frames, duration: 2000, dir, out, codec: 'h264' });
		expect(Math.abs((await videoDuration(out)) - 2000)).toBeLessThan(1000 / 30 + 1);
	}, 60_000);
});

describe('run', () => {
	it('says what to install when a tool is not on the PATH', async () => {
		await expect(run('demo-maker-no-such-tool', [])).rejects.toThrow(
			'demo-maker-no-such-tool is not on the PATH: install ffmpeg'
		);
	});

	it('fails when a signal stops the tool, as the OOM killer does', async () => {
		await expect(run('sh', ['-c', 'kill -9 $$'])).rejects.toThrow('sh was stopped by SIGKILL');
	});
});

describe('writeWebp', () => {
	it('writes to a relative name that starts with a dash, as a file and not an option', async () => {
		const dir = tempDir('demo-media-');
		vi.spyOn(process, 'cwd').mockReturnValue(dir);
		await writeWebp('-still.webp', { width: 2, height: 1, data: new Uint8Array(8).fill(255) });
		vi.mocked(process.cwd).mockRestore();
		expect(existsSync(path.join(dir, '-still.webp'))).toBe(true);
		expect((await readRgba(path.join(dir, '-still.webp'))).width).toBe(2);
	});
});
