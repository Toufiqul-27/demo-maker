// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { Page } from 'playwright';

/**
 * Chromium's coverage of the player, for `pnpm coverage`. The player runs in
 * the page, where Node's coverage cannot see it. With `PLAYER_COVERAGE` set to
 * a folder, a page given to `covered` records which code of its scripts ran,
 * and keeps the entries of the player's script in that folder when the page
 * closes or `saveCovered` runs. Without it, both do nothing.
 */
const dir = process.env.PLAYER_COVERAGE;

// A line of the player's first comment, which type stripping keeps.
const MARK = 'The report page inlines this file';

const pages = new Set<Page>();

async function save(page: Page) {
	if (!dir || !pages.delete(page)) {
		return;
	}
	const entries = (await page.coverage.stopJSCoverage()).filter(entry =>
		entry.source?.includes(MARK)
	);
	if (entries.length > 0) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, `${randomUUID()}.json`), JSON.stringify(entries));
	}
}

export async function covered(page: Page): Promise<Page> {
	if (!dir) {
		return page;
	}
	await page.coverage.startJSCoverage({ resetOnNavigation: false });
	pages.add(page);
	const close = page.close.bind(page);
	page.close = async options => {
		await save(page);
		return close(options);
	};
	return page;
}

/** Keeps the coverage of the pages still open: call it before the browser closes. */
export async function saveCovered() {
	await Promise.all([...pages].map(page => save(page)));
}
