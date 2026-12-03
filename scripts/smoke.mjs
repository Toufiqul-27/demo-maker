// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

// Installs the package as npm users get it, records a clip of a small page with
// the `demo-maker` command, and plays the share page to the end in Chromium.
// The tests run the source; this runs the tarball. `--keep` keeps the folder.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const keep = process.argv.includes('--keep');
const say = text => process.stdout.write(`smoke: ${text}\n`);
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: 'inherit' });
// The page server runs in this process: a synchronous child would block it,
// and the page would never load.
const runAsync = (command, args, cwd) =>
	new Promise((resolve, reject) => {
		spawn(command, args, { cwd, stdio: 'inherit' })
			.on('error', reject)
			.on('exit', code =>
				code === 0 ? resolve(undefined) : reject(new Error(`${command} exited with ${code}`))
			);
	});

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Smoke</title></head>
<body style="font: 16px system-ui; padding: 24px"><h1>Smoke</h1>
<button onclick="document.getElementById('out').textContent = 'Saved'">Save</button>
<p id="out"></p></body></html>`;

const SCRIPT = `import type { DemoScript } from '@slickrock/demo-maker/script';

export default {
	title: 'Smoke',
	kind: 'feature',
	async run(demo) {
		await demo.goto('/');
		await demo.stop('start', { caption: 'The page' });
		await demo.click(demo.page.getByRole('button', { name: 'Save' }), { caption: 'Save it' });
		await demo.stop('saved', { caption: 'Saved', highlight: demo.page.getByText('Saved') });
	},
} satisfies DemoScript;
`;

// Runs in the consumer folder, so that it imports the playwright the package installed.
const PLAY = `import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await page.goto(new URL(process.argv[2], 'file://').href);
await page.locator('.play').click();
await page.waitForFunction(
	() => document.querySelector('.play')?.getAttribute('aria-label') === 'Replay',
	null,
	{ timeout: 60_000 }
);
await browser.close();
if (errors.length > 0) {
	console.error(errors.join('\\n'));
	process.exit(1);
}
`;

const dir = mkdtempSync(path.join(tmpdir(), 'demo-maker-smoke-'));
const server = createServer((_, response) => response.end(PAGE));
try {
	run('pnpm', ['build'], root);
	run('pnpm', ['pack', '--pack-destination', dir], root);
	const tarball = readdirSync(dir).find(name => name.endsWith('.tgz'));
	if (!tarball) {
		throw new Error(`pnpm pack wrote no tarball to ${dir}`);
	}

	// The playwright of the repository, so that the Chromium it installed fits.
	const playwright = JSON.parse(
		readFileSync(path.join(root, 'node_modules/playwright/package.json'), 'utf8')
	).version;
	const consumer = path.join(dir, 'consumer');
	mkdirSync(consumer);
	writeFileSync(
		path.join(consumer, 'package.json'),
		JSON.stringify({
			name: 'smoke',
			private: true,
			type: 'module',
			dependencies: { '@slickrock/demo-maker': `file:../${tarball}`, playwright },
		})
	);
	writeFileSync(path.join(consumer, 'demo.ts'), SCRIPT);
	writeFileSync(path.join(consumer, 'play.mjs'), PLAY);
	run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], consumer);

	await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
	const address = server.address();
	const port = typeof address === 'object' && address ? address.port : 0;
	await runAsync(
		path.join(consumer, 'node_modules/.bin/demo-maker'),
		['record', 'demo.ts', '--after', `http://127.0.0.1:${port}`, '--out', 'demo'],
		consumer
	);

	// A failed side still writes a clip that plays: check the run itself.
	const runDir = path.join(consumer, 'demo', 'main', 'laptop');
	const side = readdirSync(runDir).find(name => {
		try {
			readFileSync(path.join(runDir, name, 'timeline.json'));
			return true;
		} catch {
			return false;
		}
	});
	if (!side) {
		throw new Error('the run wrote no timeline.json');
	}
	const timeline = JSON.parse(readFileSync(path.join(runDir, side, 'timeline.json'), 'utf8'));
	const failed = timeline.events.find(event => event.type === 'fail');
	if (failed) {
		throw new Error(`the run failed: ${failed.message}`);
	}
	const stops = timeline.events.filter(event => event.type === 'stop').map(event => event.name);
	if (stops.join(',') !== 'start,saved') {
		throw new Error(`the run recorded the stops [${stops.join(', ')}], not [start, saved]`);
	}

	// The pages come from their own commands: the review for the team, the share page for the public.
	const bin = path.join(consumer, 'node_modules/.bin/demo-maker');
	run(bin, ['review', 'demo'], consumer);
	if (
		!readFileSync(path.join(consumer, 'demo', 'review.html'), 'utf8').includes(
			'main/laptop/report/index.html'
		)
	) {
		throw new Error('the review page does not show the run');
	}
	run(bin, ['share', 'demo', '--out', 'public'], consumer);
	const share = path.join(consumer, 'public/main/laptop/index.html');
	run('node', ['play.mjs', share], consumer);
	say('the review page shows the run, and the share page played to the end with no errors');
} finally {
	server.close();
	if (keep) {
		say(`kept ${dir}`);
	} else {
		rmSync(dir, { recursive: true, force: true });
	}
}
