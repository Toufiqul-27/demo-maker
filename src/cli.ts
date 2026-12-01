#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import type { Codec } from './media.ts';
import { runSide } from './recorder.ts';
import { buildReport, type StopOverrides } from './report.ts';
import type { DemoScript, Device } from './script.ts';

const USAGE = `Usage:
  demo-maker run <script.ts> --base <url> --out <run dir> [--side <name>]
  demo-maker record <script.ts> [--before <url>] --after <url> --out <run dir> [--no-noise-run]
  demo-maker report <run dir>

record follows the script's kind. A change (the default) records before,
before2 and after. A feature records one clip from --after. compare is another
name for record.

Options:
  --storage-state <file>  Playwright storage state, for a signed-in session
  --stops <file>          stops.json: wait, pause, caption and reason by stop name
  --codec av1|h264        clip codec (default av1)
  --device phone          record on a 390 by 844 touch screen, in place of the script's device
  --headed                show the browser`;

export async function loadScript(file: string): Promise<DemoScript> {
	const module = (await import(pathToFileURL(path.resolve(file)).href)) as { default?: DemoScript };
	const script = module.default;
	if (!script || typeof script.run !== 'function') {
		throw new Error(`${file} must export default a demo script with a run() function`);
	}
	return script;
}

/** The `--device` value, checked. */
export function deviceOf(value: string | undefined): Device | undefined {
	if (value !== undefined && value !== 'desktop' && value !== 'phone') {
		throw new Error(`--device is desktop or phone, not ${value}`);
	}
	return value;
}

export function readOverrides(file: string | undefined, scriptFile?: string): StopOverrides {
	const candidate =
		file ?? (scriptFile ? path.join(path.dirname(scriptFile), 'stops.json') : undefined);
	if (!candidate || !existsSync(candidate)) {
		return {};
	}
	return JSON.parse(readFileSync(candidate, 'utf8')) as StopOverrides;
}

const SIDES = ['demo', 'before', 'before2', 'after', 'report', 'run.json'];

/**
 * Empties a run folder and notes which script makes it. The report reads every
 * side folder it finds, so a side left by an older run would join this one.
 */
export function startRun(runDir: string, scriptFile: string) {
	for (const side of SIDES) {
		rmSync(path.join(runDir, side), { recursive: true, force: true });
	}
	mkdirSync(runDir, { recursive: true });
	writeFileSync(
		path.join(runDir, 'source.json'),
		JSON.stringify({ script: path.resolve(scriptFile) })
	);
}

/** The script that made a run, so a rebuilt report finds the stops.json beside it. */
export function scriptOf(runDir: string): string | undefined {
	const file = path.join(runDir, 'source.json');
	return existsSync(file)
		? (JSON.parse(readFileSync(file, 'utf8')) as { script: string }).script
		: undefined;
}

export async function main(argv: string[]) {
	const { positionals, values } = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			base: { type: 'string' },
			before: { type: 'string' },
			after: { type: 'string' },
			out: { type: 'string' },
			side: { type: 'string' },
			stops: { type: 'string' },
			codec: { type: 'string' },
			device: { type: 'string' },
			'storage-state': { type: 'string' },
			'no-noise-run': { type: 'boolean' },
			headed: { type: 'boolean' },
			help: { type: 'boolean' },
		},
	});
	const [command, target] = positionals;
	if (values.help || !command || !target) {
		process.stdout.write(`${USAGE}\n`);
		return command && target ? 0 : 1;
	}
	const codec = (values.codec ?? 'av1') as Codec;
	const device = deviceOf(values.device);
	const common = { storageState: values['storage-state'], headed: values.headed, codec, device };

	if (command === 'report') {
		const runDir = path.resolve(target);
		const file = await buildReport({
			runDir,
			overrides: readOverrides(values.stops, scriptOf(runDir)),
		});
		process.stdout.write(`${file}\n`);
		return 0;
	}
	if (!values.out) {
		throw new Error('--out is required');
	}
	const runDir = path.resolve(values.out);
	const script = await loadScript(target);
	const overrides = readOverrides(values.stops, target);
	startRun(runDir, target);

	if (command === 'run') {
		if (!values.base) {
			throw new Error('--base is required');
		}
		const side = values.side ?? 'demo';
		await runSide({
			script,
			baseUrl: values.base,
			outDir: path.join(runDir, side),
			side,
			...common,
		});
		process.stdout.write(`${await buildReport({ runDir, overrides })}\n`);
		return 0;
	}
	if (command === 'record' || command === 'compare') {
		const feature = script.kind === 'feature';
		if (!values.after || (!feature && !values.before)) {
			throw new Error(feature ? '--after is required' : '--before and --after are required');
		}
		const sides: [string, string][] = [];
		if (feature) {
			sides.push(['demo', values.after]);
		} else {
			sides.push(['before', values.before!]);
			if (!values['no-noise-run']) {
				sides.push(['before2', values.before!]);
			}
			sides.push(['after', values.after]);
		}
		for (const [side, baseUrl] of sides) {
			process.stderr.write(`demo: recording ${side} from ${baseUrl}\n`);
			// A feature's one clip is of the after app, so the script sees `after`.
			await runSide({
				script,
				baseUrl,
				outDir: path.join(runDir, side),
				side: side === 'demo' ? 'after' : side,
				...common,
			});
		}
		process.stdout.write(`${await buildReport({ runDir, overrides })}\n`);
		return 0;
	}
	process.stdout.write(`${USAGE}\n`);
	return 1;
}

if (import.meta.main) {
	main(process.argv.slice(2)).then(
		code => process.exit(code),
		error => {
			process.stderr.write(`demo: ${error instanceof Error ? error.message : error}\n`);
			process.exit(1);
		}
	);
}
