#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 nascosto and the demo-maker contributors

# Builds a released version again from its tag and checks that the tarball is
# the same, bit for bit, as the one npm serves.
#
#   scripts/reproduce.sh <version>
#
# It needs git, Node, pnpm and npm, and runs in a temporary worktree, so the
# checkout is not changed.
set -euo pipefail

version="${1:?usage: reproduce.sh <version>}"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
	echo "not a version: $version" >&2
	exit 1
fi

root="$(git rev-parse --show-toplevel)"
name="$(node -p 'require(process.argv[1]).name' "$root/package.json")"
work="$(mktemp -d)"
trap 'git -C "$root" worktree remove --force "$work/src" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT

git -C "$root" fetch --quiet origin "refs/tags/v$version:refs/tags/v$version"
git -C "$root" worktree add --quiet --detach "$work/src" "v$version"
(
	cd "$work/src"
	pnpm install --frozen-lockfile --silent
	pnpm --silent build
	npm pack --silent --pack-destination "$work" >/dev/null
)

built="sha512-$(openssl dgst -sha512 -binary "$work"/*.tgz | openssl base64 -A)"
published="$(npm view "$name@$version" dist.integrity)"
echo "built:     $built"
echo "published: $published"
if [[ "$built" != "$published" ]]; then
	echo "v$version does not reproduce" >&2
	exit 1
fi
echo "v$version reproduces bit for bit"
