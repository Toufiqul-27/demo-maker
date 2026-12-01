import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

import { main, readOverrides } from '../cli.ts';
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
});
