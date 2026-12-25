#!/usr/bin/env bash
# Exercise the contributor build on the same files that would be shared.
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
node scripts/export-source.mjs "$scratch/source"
cd "$scratch/source"
git init -q
git add -A
unset OPENWAIFU_HIYORI_VOICE_DIR OPENWAIFU_LIVE2D_DIR OPENWAIFU_NEUTTS_DIR
# Test a generic contributor build even on an official release machine.
unset OPENWAIFU_HOSTED_FIREBASE_PROJECT OPENWAIFU_FIREBASE_DIR OPENWAIFU_APNS
unset VITE_OPENWAIFU_PUSH_RELAY VITE_OPENWAIFU_LEGACY_PUSH_RELAY
(cd website && npm ci && npm run build)
(cd relay && npm ci && npm test)
(cd mobile && npm ci && npm test && npm run build)
node scripts/check-boundary.mjs --built
node scripts/scan-secrets.mjs website/dist
node scripts/scan-secrets.mjs mobile/dist
