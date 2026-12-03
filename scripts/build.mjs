// SPDX-License-Identifier: MIT
// Copyright (c) 2026 nascosto and the demo-maker contributors

// Builds dist/: the compiled modules, and the player as source next to them,
// where report.js reads it. Run it with `pnpm build`, which puts the `tsc` of
// node_modules/.bin on the PATH.
import { execFileSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');

rmSync(path.join(root, 'dist'), { recursive: true, force: true });
execFileSync('tsc', ['-p', 'tsconfig.build.json'], { cwd: root, stdio: 'inherit' });
cpSync(path.join(root, 'src/player'), path.join(root, 'dist/player'), { recursive: true });
