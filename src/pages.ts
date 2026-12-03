// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { createHash } from 'node:crypto';

import { escapeHtml } from './report.ts';
import { SIZES } from './sizes.ts';

/** One page a tabbed page can show: a part at a size, or a gallery. */
export interface TabEntry {
	/** The part, or the id of a gallery; the main script is the empty part. */
	part: string;
	/** The tab label of the part: the script's title, or the gallery's. */
	label: string;
	/** The size name; empty for a page with no size, such as a gallery. */
	size: string;
	/** The page to show, relative to the tabbed page. */
	src: string;
}

/** A size's tab label: `Laptop`, `Phone`, `1080 × 480`, `1080 × 480 touch`. */
export function sizeLabel(name: string): string {
	if (Object.hasOwn(SIZES, name)) {
		return name[0].toUpperCase() + name.slice(1);
	}
	const match = /^(\d+)x(\d+)(-touch)?$/.exec(name);
	return match ? `${match[1]} × ${match[2]}${match[3] ? ' touch' : ''}` : name;
}

/** The order of the sizes on a page: a laptop first, the view a review starts from. */
const SIZE_ORDER = ['laptop', 'desktop', 'tablet', 'phone'];
const sizeRank = (name: string) => {
	const rank = SIZE_ORDER.indexOf(name);
	return rank === -1 ? SIZE_ORDER.length : rank;
};

const SCRIPT = `
const data = JSON.parse(document.getElementById('tab-data').textContent);
const state = { part: data[0]?.part ?? '', size: data[0]?.size ?? '' };
const frame = document.getElementById('page');
const sizeList = document.querySelector('[role="tablist"][aria-label="Size"]');
const sizesOf = part => data.filter(item => item.part === part).map(item => item.size);
const render = () => {
	const sizes = sizesOf(state.part);
	if (!sizes.includes(state.size)) {
		state.size = sizes[0] ?? '';
	}
	const entry = data.find(item => item.part === state.part && item.size === state.size);
	if (entry && frame.getAttribute('src') !== entry.src) {
		frame.setAttribute('src', entry.src);
	}
	for (const tab of document.querySelectorAll('[role="tab"]')) {
		const isPart = 'part' in tab.dataset;
		const selected = isPart ? tab.dataset.part === state.part : tab.dataset.size === state.size;
		tab.setAttribute('aria-selected', String(selected));
		tab.tabIndex = selected ? 0 : -1;
		if (!isPart) {
			tab.hidden = !sizes.includes(tab.dataset.size);
		}
	}
	if (sizeList) {
		sizeList.hidden = sizes.filter(Boolean).length < 2;
	}
	// The main part is main in the address, so a part named like a size stays apart.
	history.replaceState(null, '', '#' + [state.part || 'main', state.size].filter(Boolean).join('/'));
};
for (const list of document.querySelectorAll('[role="tablist"]')) {
	const pick = tab => {
		if ('part' in tab.dataset) {
			state.part = tab.dataset.part;
		} else {
			state.size = tab.dataset.size;
		}
		render();
	};
	for (const tab of list.querySelectorAll('[role="tab"]')) {
		tab.addEventListener('click', () => pick(tab));
		tab.addEventListener('keydown', event => {
			const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
			if (!step) {
				return;
			}
			const tabs = [...list.querySelectorAll('[role="tab"]:not([hidden])')];
			const next = tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length];
			pick(next);
			next.focus();
		});
	}
}
let hash = '';
try {
	hash = decodeURIComponent(location.hash.slice(1));
} catch {
	// A broken address opens the first tab.
}
const [first, second] = hash.split('/');
const part = first === 'main' ? '' : first;
if (first && data.some(item => item.part === part)) {
	state.part = part;
	state.size = second ?? state.size;
}
render();
`;

/**
 * A page with a tab for each part and each size, over one frame that shows the
 * chosen page. `#<part>/<size>` in the address opens that tab. A public page
 * allows only its own script.
 */
export function tabsPage(options: {
	title: string;
	entries: TabEntry[];
	isPublic?: boolean;
}): string {
	// The parts keep their given order; within a part, the sizes go in SIZE_ORDER.
	const parts = [...new Map(options.entries.map(entry => [entry.part, entry.label])).entries()];
	const partRank = new Map(parts.map(([part], i) => [part, i]));
	const entries = [...options.entries].sort(
		(a, b) => partRank.get(a.part)! - partRank.get(b.part)! || sizeRank(a.size) - sizeRank(b.size)
	);
	const sizes = [...new Set(entries.map(entry => entry.size).filter(Boolean))].sort(
		(a, b) => sizeRank(a) - sizeRank(b)
	);
	const tablist = (label: string, key: string, items: [string, string][]) =>
		items.length < 2
			? ''
			: `<div role="tablist" aria-label="${label}">${items
					.map(
						([value, text], i) =>
							`<button role="tab" data-${key}="${escapeHtml(value)}" aria-controls="page" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${escapeHtml(text)}</button>`
					)
					.join('')}</div>`;
	const csp = options.isPublic
		? `<meta http-equiv="Content-Security-Policy" content="script-src 'sha256-${createHash('sha256').update(SCRIPT).digest('base64')}'; object-src 'none'; base-uri 'none'; form-action 'none'">\n`
		: '';
	const data = entries.map(({ part, size, src }) => ({ part, size, src }));
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${csp}<title>${escapeHtml(options.title)}</title>
<style>
body { margin: 0; height: 100vh; display: flex; flex-direction: column; font: 14px/1.4 system-ui, sans-serif; background: #111318; color: #e5e7eb; }
header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 8px 12px; border-bottom: 1px solid #2f333b; }
h1 { font-size: 15px; margin: 0; }
[role='tablist'] { display: flex; flex-wrap: wrap; gap: 4px; }
[role='tablist'][hidden], [role='tab'][hidden] { display: none; }
[role='tab'] { font: inherit; min-height: 32px; padding: 4px 12px; border: 1px solid #4b5059; border-radius: 6px; background: #1d2027; color: #e5e7eb; cursor: pointer; }
[role='tab'][aria-selected='true'] { background: #e5e7eb; color: #111318; }
[role='tab']:focus-visible { outline: 2px solid #60a5fa; outline-offset: 2px; }
iframe { flex: 1; width: 100%; border: 0; background: #fff; }
</style></head><body>
<header><h1>${escapeHtml(options.title)}</h1>${tablist('Part', 'part', parts)}${tablist(
		'Size',
		'size',
		sizes.map(size => [size, sizeLabel(size)])
	)}</header>
<iframe id="page" role="tabpanel" title="${escapeHtml(options.title)}" src="${escapeHtml(entries[0]?.src ?? 'about:blank')}"></iframe>
<script id="tab-data" type="application/json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>
<script>${SCRIPT}</script>
</body></html>
`;
}
