#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 nascosto and the demo-maker contributors

# Writes the files that the GitHub release of a version carries: the tarball
# that npm serves, and the SLSA provenance that npm signed when the release
# workflow published it, as a Sigstore bundle and as an in-toto envelope.
#
#   scripts/release-assets.sh <version> <folder>
#
# The provenance comes from the registry, not from a build here, so it can
# only describe the published tarball. The script still refuses a provenance
# whose subject is not that tarball's digest.
set -euo pipefail

version="${1:?usage: release-assets.sh <version> <folder>}"
out="${2:?usage: release-assets.sh <version> <folder>}"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
	echo "not a version: $version" >&2
	exit 1
fi

name="$(node -p 'require("./package.json").name')"
registry="https://registry.npmjs.org"
# The registry can lag minutes behind a publish: v0.4.2 was still a 404 two
# minutes after it. Up to 10 minutes for each file here.
fetch() {
	local url="$1" file="$2"
	local attempts=30
	for ((attempt = 1; attempt <= attempts; attempt++)); do
		if curl -fsSL --proto '=https' "$url" -o "$file"; then
			return 0
		fi
		echo "attempt $attempt failed: $url" >&2
		if ((attempt < attempts)); then
			sleep 20
		fi
	done
	return 1
}

mkdir -p "$out"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fetch "$registry/${name/\//%2f}/$version" "$work/meta.json"
tarball_url="$(jq -r '.dist.tarball' "$work/meta.json")"
integrity="$(jq -r '.dist.integrity' "$work/meta.json")"
base="$(basename "$tarball_url" .tgz)"
tgz="$out/$base.tgz"
fetch "$tarball_url" "$tgz"

sha512_hex="$(sha512sum "$tgz" | cut -d' ' -f1)"
if [[ "sha512-$(openssl dgst -sha512 -binary "$tgz" | base64 -w0)" != "$integrity" ]]; then
	echo "$tgz does not match the registry's integrity $integrity" >&2
	exit 1
fi

fetch "$registry/-/npm/v1/attestations/${name/\//%2f}@$version" "$work/attestations.json"
jq -e '.attestations[] | select(.predicateType == "https://slsa.dev/provenance/v1") | .bundle' \
	"$work/attestations.json" >"$work/bundle.json" || {
	echo "npm has no SLSA provenance for $name@$version" >&2
	exit 1
}

subject="$(jq -r '.dsseEnvelope.payload' "$work/bundle.json" | base64 -d | jq -r '.subject[0].digest.sha512')"
if [[ "$subject" != "$sha512_hex" ]]; then
	echo "the provenance names sha512 $subject, not the tarball's $sha512_hex" >&2
	exit 1
fi

cp "$work/bundle.json" "$tgz.sigstore.json"
jq -c '.dsseEnvelope' "$work/bundle.json" >"$out/$base.intoto.jsonl"
ls -1 "$out"
