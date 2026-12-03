// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

import { diffStills } from './diff.ts';
import { readRgba, writeWebp } from './media.ts';
import { escapeHtml } from './report.ts';
import { writeReplacing } from './run.ts';

/** The screenshot files a gallery pairs. */
const SHOT = /\.(png|webp|jpe?g)$/i;

/** What a gallery folder holds: a folder that holds other things is refused. */
const GALLERY_MARK = '.demo-gallery';

const inside = (dir: string, parent: string) =>
	dir === parent || dir.startsWith(`${parent}${path.sep}`);

/**
 * Refuses an `out` that a gallery would harm: it empties its before, after
 * and diff folders, so `out` must not be, hold or sit in a source folder, and
 * must be new, empty or an earlier gallery.
 */
function checkGalleryOut(out: string, sources: string[]) {
	const target = path.resolve(out);
	for (const source of sources.map(dir => path.resolve(dir))) {
		if (inside(target, source) || inside(source, target)) {
			throw new Error(`--out ${out} is or holds ${source}: pick a folder of its own`);
		}
	}
	if (
		existsSync(target) &&
		readdirSync(target).length > 0 &&
		!existsSync(path.join(target, GALLERY_MARK))
	) {
		throw new Error(`${out} holds other files: pick an empty folder, or an earlier gallery folder`);
	}
}

interface Row {
	name: string;
	/** Why there is no comparison: new, or the sizes differ. */
	status?: string;
	comparison?: string;
	changed?: number;
	share?: number;
}

/**
 * Writes a gallery of screenshots for a review, and returns its page: each
 * file of `before` beside the file of the same name in `after`, and the
 * comparison, the after image faded with the changed pixels in red. Pairs with
 * changes come first. It copies the images, so the gallery outlives a folder
 * that gets wiped.
 */
export async function gallery(options: {
	before: string;
	after: string;
	out: string;
	title?: string;
}): Promise<string> {
	const { before, after, out, title = 'Before and after' } = options;
	if (!existsSync(after)) {
		throw new Error(`no folder ${after}`);
	}
	checkGalleryOut(out, [before, after]);
	const names = readdirSync(after)
		.filter(name => SHOT.test(name))
		.sort();
	if (!names.length) {
		throw new Error(`${after} has no screenshots`);
	}
	for (const folder of ['before', 'after', 'diff']) {
		rmSync(path.join(out, folder), { recursive: true, force: true });
		mkdirSync(path.join(out, folder), { recursive: true });
	}
	const rows: Row[] = [];
	for (const name of names) {
		cpSync(path.join(after, name), path.join(out, 'after', name));
		const old = path.join(before, name);
		if (!existsSync(old)) {
			rows.push({ name, status: 'new' });
			continue;
		}
		cpSync(old, path.join(out, 'before', name));
		const result = diffStills(await readRgba(old), await readRgba(path.join(after, name)));
		if (!result.overlay) {
			rows.push({ name, status: result.note ?? 'the sizes differ' });
			continue;
		}
		// The whole name: a.png and a.webp each get a comparison of their own.
		const comparison = `${name}.webp`;
		await writeWebp(path.join(out, 'diff', comparison), result.overlay);
		rows.push({
			name,
			comparison,
			changed: result.changed,
			share: result.changed / (result.overlay.width * result.overlay.height),
		});
	}
	const gone = existsSync(before)
		? readdirSync(before).filter(name => SHOT.test(name) && !names.includes(name))
		: [];
	rows.sort((a, b) => (b.changed ?? Infinity) - (a.changed ?? Infinity));
	const figure = (src: string, caption: string) =>
		`<figure><a href="${src}"><img src="${src}" alt="${escapeHtml(caption)}" loading="lazy"></a><figcaption>${escapeHtml(caption)}</figcaption></figure>`;
	const sections = rows.map(row => {
		const name = encodeURIComponent(row.name);
		const state =
			row.changed === undefined
				? row.status!
				: row.changed === 0
					? 'no change'
					: `${row.changed.toLocaleString('en-US')} pixels changed (${(row.share! * 100).toFixed(2)} %)`;
		const images = [
			...(row.status === 'new' ? [] : [figure(`before/${name}`, 'Before')]),
			figure(`after/${name}`, 'After'),
			...(row.comparison
				? [
						figure(
							`diff/${encodeURIComponent(row.comparison)}`,
							'Comparison: changed pixels in red'
						),
					]
				: []),
		];
		return `<section><h2>${escapeHtml(row.name)} <small>${escapeHtml(state)}</small></h2><div class="row">${images.join('')}</div></section>`;
	});
	const changed = rows.filter(row => (row.changed ?? 0) > 0 || row.status === 'new').length;
	writeReplacing(path.join(out, GALLERY_MARK), '');
	const page = path.join(out, 'index.html');
	writeReplacing(
		page,
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body { font: 14px/1.4 system-ui, sans-serif; margin: 16px; color: #111; background: #fff; }
h1 { font-size: 20px; } h2 { font-size: 15px; margin: 24px 0 8px; } small { color: #555; font-weight: normal; }
.row { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; align-items: start; }
figure { margin: 0; } img { width: 100%; border: 1px solid #ccc; } figcaption { color: #555; }
</style></head><body>
<h1>${escapeHtml(title)}</h1>
<p>${rows.length} screenshots, ${changed} with a change${gone.length ? `; only in before: ${gone.map(escapeHtml).join(', ')}` : ''}. Changes first.</p>
${sections.join('\n')}
</body></html>
`
	);
	return page;
}
