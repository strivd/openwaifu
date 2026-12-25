#!/usr/bin/env bash
# Local tests do not use a live account, relay, or OpenClaw installation.
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/check-boundary.mjs
# Mobile integration tests also run the local relay.
(cd relay && npm ci && npm test)
(cd mobile && npm ci && npm test && npm run build)
node scripts/check-boundary.mjs --built
(cd plugin && npm test && npm run build)
# CLI installation and pairing exercise a disposable local profile.
if [[ "${1:-}" == "--cli" ]]; then
  (cd plugin && npm run test:cli)
fi
