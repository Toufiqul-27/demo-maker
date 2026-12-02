import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vite-plus/test';

import { checkOut, failuresOf, main, readOverrides, settleRun } from '../cli.ts';
import { startServer, type TestServer } from './fixtures/server.ts';
import { tempDirs } from './tempDir.ts';

const tempDir = tempDirs();
let server: TestServer;

beforeAll(async () => {
	server = await startServer('after', 100);
});
afterAll(() => server.close());

describe('demo CLI', () => {
	it('runs a script file and writes a report, then rebuilds it', async () => {
		const dir = tempDir('demo-cli-');
		const script = path.join(dir, 'demo.ts');
		writeFileSync(
			script,
			`import type { DemoScript } from '@slickrock/demo-maker/script';
export default {
	title: 'CLI',
	viewport: { width: 640, height: 400 },
	async run(demo) {
		await demo.goto('/');
		await demo.stop('start');
	},
} satisfies DemoScript;
`
		);
		writeFileSync(path.join(dir, 'stops.json'), JSON.stringify({ start: { caption: 'Hi' } }));
		const out = path.join(dir, 'run');
		await expect(main(['run', script, '--base', server.url, '--out', out])).resolves.toBe(0);
		expect(existsSync(path.join(out, 'demo', 'video.mp4'))).toBe(true);
		expect(existsSync(path.join(out, 'report', 'index.html'))).toBe(true);
		expect(readOverrides(undefined, script)).toEqual({ start: { caption: 'Hi' } });

		writeFileSync(
			path.join(dir, 'stops.json'),
			JSON.stringify({ start: { caption: 'Changed later' } })
		);
		await expect(main(['report', out])).resolves.toBe(0);
		expect(readFileSync(path.join(out, 'report', 'index.html'), 'utf8')).toContain('Changed later');

		writeFileSync(path.join(out, 'run.json'), JSON.stringify({ label: 'kept label' }));
		await expect(main(['report', out])).resolves.toBe(0);
		expect(readFileSync(path.join(out, 'report', 'index.html'), 'utf8')).toContain('kept label');
	}, 60_000);

	it('records one clip with no before for a new feature', async () => {
		const dir = tempDir('demo-cli-feature-');
		const script = path.join(dir, 'demo.ts');
		writeFileSync(
			script,
			`export default {
	title: 'New',
	kind: 'feature',
	viewport: { width: 640, height: 400 },
	async run(demo) {
		await demo.goto('/');
		await demo.stop('seen-' + demo.side);
	},
};
`
		);
		const out = path.join(dir, 'run');
		await expect(main(['record', script, '--after', server.url, '--out', out])).resolves.toBe(0);
		expect(existsSync(path.join(out, 'demo', 'video.mp4'))).toBe(true);
		expect(existsSync(path.join(out, 'before'))).toBe(false);
		expect(existsSync(path.join(out, 'report', 'share', 'demo.mp4'))).toBe(true);
		const html = readFileSync(path.join(out, 'report', 'index.html'), 'utf8');
		expect(html).toContain('"compare":false');
		// The one clip is of the after app, so the script goes its after way.
		expect(html).toContain('seen-after');
	}, 60_000);

	it('starts a run from an empty folder, so an old side cannot join it', async () => {
		const dir = tempDir('demo-cli-');
		const script = path.join(dir, 'demo.ts');
		writeFileSync(
			script,
			`export default { title: 'Fresh', viewport: { width: 640, height: 400 }, async run(demo) { await demo.goto('/'); await demo.stop('start'); } };\n`
		);
		const out = path.join(dir, 'run');
		mkdirSync(path.join(out, 'before2'), { recursive: true });
		writeFileSync(path.join(out, 'source.json'), JSON.stringify({ script }));
		writeFileSync(path.join(out, 'before2', 'timeline.json'), '{}');
		await expect(main(['run', script, '--base', server.url, '--out', out])).resolves.toBe(0);
		expect(existsSync(path.join(out, 'before2'))).toBe(false);
	}, 60_000);

	it('refuses a file with no script', async () => {
		const dir = tempDir('demo-cli-');
		const script = path.join(dir, 'empty.ts');
		writeFileSync(script, 'export default {};\n');
		await expect(main(['run', script, '--base', server.url, '--out', dir])).rejects.toThrow(
			'must export default a demo script'
		);
	});

	it('prints usage and fails with no command', async () => {
		await expect(main([])).resolves.toBe(1);
	});

	it('prints usage and succeeds with --help', async () => {
		await expect(main(['--help'])).resolves.toBe(0);
	});
});

describe('the run helpers a project runner uses', () => {
	const runIn = (folder: string, events: object[]) => {
		mkdirSync(path.join(folder, 'after'), { recursive: true });
		writeFileSync(path.join(folder, 'source.json'), '{}');
		writeFileSync(path.join(folder, 'after', 'timeline.json'), JSON.stringify({ events }));
	};

	it('keeps a good run in place when the next one fails, and replaces it with a good one', () => {
		const dir = tempDir('demo-helpers-');
		const out = path.join(dir, 'run');
		runIn(out, [{ type: 'stop', t: 1 }]);
		const failed = path.join(dir, 'run.new');
		runIn(failed, [{ type: 'fail', t: 2500, message: 'Timeout', detail: 'Call log' }]);
		expect(failuresOf(failed)).toEqual(['after stopped at 2.5 s: Timeout\nCall log']);
		expect(settleRun(failed, out, true)).toBe(`${out}.failed`);
		expect(failuresOf(out)).toEqual([]);

		const good = path.join(dir, 'run.new');
		runIn(good, [{ type: 'stop', t: 1 }]);
		expect(settleRun(good, out, false)).toBe(out);
		expect(existsSync(`${out}.failed`)).toBe(false);
	});
});

describe('demo CLI, with an earlier run', () => {
	const GOOD = `export default { title: 'Good', viewport: { width: 640, height: 400 }, async run(demo) { await demo.goto('/'); await demo.stop('start'); } };\n`;

	/** A folder with a script and a good run of it in `run`. */
	const withRun = async () => {
		const dir = tempDir('demo-cli-');
		const script = path.join(dir, 'demo.ts');
		writeFileSync(script, GOOD);
		const out = path.join(dir, 'run');
		await expect(main(['run', script, '--base', server.url, '--out', out])).resolves.toBe(0);
		return { dir, script, out, report: path.join(out, 'report', 'index.html') };
	};

	const stderrOf = async (run: () => Promise<unknown>) => {
		let text = '';
		const spy = vi.spyOn(process.stderr, 'write').mockImplementation(chunk => {
			text += String(chunk);
			return true;
		});
		try {
			return { result: await run().catch((error: unknown) => error), text };
		} finally {
			spy.mockRestore();
		}
	};

	it('touches nothing when the command, a flag or a value is wrong', async () => {
		const { script, out, report } = await withRun();
		const before = readFileSync(report, 'utf8');
		for (const args of [
			['recrod', script, '--after', server.url, '--out', out],
			['run', script, '--out', out],
			['record', script, '--after', server.url, '--out', out],
			['run', script, '--base', server.url, '--out', out, '--codec', 'vp9'],
			['run', script, '--base', server.url, '--out', out, '--side', '..'],
			['run', script, '--base', server.url, '--out', out, '--side', ''],
		]) {
			const { result } = await stderrOf(() => main(args));
			expect(result === 1 || result instanceof Error, args.join(' ')).toBe(true);
			expect(readFileSync(report, 'utf8'), args.join(' ')).toBe(before);
		}
	}, 120_000);

	it('refuses an --out that holds files of something else', async () => {
		const dir = tempDir('demo-cli-');
		const script = path.join(dir, 'demo.ts');
		writeFileSync(script, GOOD);
		mkdirSync(path.join(dir, 'demo'));
		writeFileSync(path.join(dir, 'demo', 'keep.ts'), 'keep');
		await expect(main(['run', script, '--base', server.url, '--out', dir])).rejects.toThrow(
			'which a run does not make'
		);
		expect(readFileSync(path.join(dir, 'demo', 'keep.ts'), 'utf8')).toBe('keep');
	});

	it('keeps the last good run when a run fails, and says why in full', async () => {
		const { dir, out, report } = await withRun();
		const good = readFileSync(report, 'utf8');
		// A file of its own: an import is cached by its path.
		const bad = path.join(dir, 'bad.ts');
		writeFileSync(
			bad,
			`export default { title: 'Bad', viewport: { width: 640, height: 400 }, async run(demo) { await demo.goto('/'); await demo.stop('start'); await demo.page.locator('#nothing-here').click({ timeout: 300 }); } };\n`
		);
		const { result, text } = await stderrOf(() =>
			main(['run', bad, '--base', server.url, '--out', out])
		);
		expect(result).toBe(1);
		expect(text).toContain('demo stopped at');
		expect(text).toContain('#nothing-here');
		expect(readFileSync(report, 'utf8')).toBe(good);
		expect(existsSync(`${out}.failed/report/index.html`)).toBe(true);
		expect(existsSync(`${out}.new`)).toBe(false);
	}, 120_000);

	it('replaces a failed run with the next one, and drops the old failure after a good run', async () => {
		const { dir, script, out } = await withRun();
		const bad = path.join(dir, 'bad2.ts');
		writeFileSync(
			bad,
			`export default { title: 'Bad', viewport: { width: 640, height: 400 }, async run(demo) { await demo.goto('/'); await demo.page.locator('#nothing-here').click({ timeout: 300 }); } };\n`
		);
		await stderrOf(() => main(['run', bad, '--base', server.url, '--out', out]));
		expect(existsSync(`${out}.failed`)).toBe(true);
		await expect(main(['run', script, '--base', server.url, '--out', out])).resolves.toBe(0);
		expect(existsSync(`${out}.failed`)).toBe(false);
		// A run that failed is no good run to keep: the next failure replaces it.
		await stderrOf(() => main(['run', bad, '--base', server.url, '--out', `${out}-2`]));
		const { text } = await stderrOf(() =>
			main(['run', bad, '--base', server.url, '--out', `${out}-2`])
		);
		expect(text).not.toContain('the last good run stays');
		expect(existsSync(`${out}-2.failed`)).toBe(false);
	}, 180_000);

	it('refuses a run folder that also holds the script, as an older version allowed', async () => {
		const { dir, out } = await withRun();
		writeFileSync(path.join(out, 'demo.ts'), GOOD);
		await expect(
			main(['run', path.join(out, 'demo.ts'), '--base', server.url, '--out', out])
		).rejects.toThrow('holds demo.ts, which a run does not make');
		expect(existsSync(path.join(out, 'demo.ts'))).toBe(true);
		// A hidden file such as .DS_Store does not count.
		const plain = path.join(dir, 'plain');
		mkdirSync(plain);
		writeFileSync(path.join(plain, '.DS_Store'), '');
		expect(() => checkOut(plain)).not.toThrow();
		expect(() => checkOut(process.cwd())).toThrow("holds this shell's folder");
	}, 60_000);

	it('records run --side before as one clip that the script sees as before', async () => {
		const dir = tempDir('demo-cli-');
		const script = path.join(dir, 'side.ts');
		writeFileSync(
			script,
			`export default { title: 'Side', viewport: { width: 640, height: 400 }, async run(demo) { await demo.goto('/'); await demo.stop(demo.side); } };\n`
		);
		const out = path.join(dir, 'run');
		await expect(
			main(['run', script, '--base', server.url, '--out', out, '--side', 'before'])
		).resolves.toBe(0);
		const timeline = JSON.parse(readFileSync(path.join(out, 'demo', 'timeline.json'), 'utf8')) as {
			events: { type: string; name?: string }[];
		};
		expect(timeline.events.find(event => event.type === 'stop')?.name).toBe('before');
	}, 60_000);

	it('keeps a symlinked --out a symlink, and records where it points', async () => {
		const { dir, script } = await withRun();
		const real = path.join(dir, 'real');
		const link = path.join(dir, 'link');
		symlinkSync(real, link);
		mkdirSync(real);
		await expect(main(['run', script, '--base', server.url, '--out', link])).resolves.toBe(0);
		expect(lstatSync(link).isSymbolicLink()).toBe(true);
		expect(existsSync(path.join(real, 'report', 'index.html'))).toBe(true);
	}, 60_000);

	it('says when a report folder is missing', async () => {
		await expect(main(['report', path.join(tempDir('demo-cli-'), 'nothing')])).rejects.toThrow(
			'no run folder at'
		);
	});

	it('shows the noise run to the script as before, the side it repeats', async () => {
		const dir = tempDir('demo-cli-');
		const script = path.join(dir, 'demo.ts');
		writeFileSync(
			script,
			`export default { title: 'Sides', viewport: { width: 640, height: 400 }, async run(demo) { if (demo.side !== 'before' && demo.side !== 'after') { throw new Error('side ' + demo.side); } await demo.goto('/'); await demo.stop('start'); } };\n`
		);
		const out = path.join(dir, 'run');
		await expect(
			main(['record', script, '--before', server.url, '--after', server.url, '--out', out])
		).resolves.toBe(0);
		const noise = JSON.parse(readFileSync(path.join(out, 'before2', 'timeline.json'), 'utf8')) as {
			events: { type: string }[];
		};
		expect(noise.events.some(event => event.type === 'fail')).toBe(false);
	}, 180_000);

	it('records the noise run of a change, and its masking reaches the report', async () => {
		const dir = tempDir('demo-cli-');
		const script = path.join(dir, 'demo.ts');
		// The heading reads and looks different on every run, like a clock. Its
		// text is hidden: glyphs of another width would change pixels outside it.
		writeFileSync(
			script,
			`export default { title: 'Clock', viewport: { width: 640, height: 400 }, async run(demo) { await demo.goto('/'); await demo.page.evaluate(() => { const h1 = document.querySelector('h1'); const c = () => Math.floor(Math.random() * 256); h1.textContent = 'Now ' + Math.random(); h1.style.color = 'transparent'; h1.style.background = 'rgb(' + c() + ',' + c() + ',' + c() + ')'; }); await demo.stop('start'); } };\n`
		);
		const out = path.join(dir, 'run');
		await expect(
			main(['record', script, '--before', server.url, '--after', server.url, '--out', out])
		).resolves.toBe(0);
		expect(existsSync(path.join(out, 'before2', 'timeline.json'))).toBe(true);
		const html = readFileSync(path.join(out, 'report', 'index.html'), 'utf8');
		const data = JSON.parse(
			/<script id="demo-data" type="application\/json">(.*?)<\/script>/s.exec(html)![1]
		) as { rows: { status: string; aria: { noise: number } }[] };
		expect(data.rows[0].status).toBe('unchanged');
		expect(data.rows[0].aria.noise).toBeGreaterThan(0);
	}, 180_000);
});
