#!/usr/bin/env bash
# Local tests do not use a live account, relay, or OpenClaw installation.
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/check-boundary.mjs
# Mobile integration tests also run the local relay.
(cd relay && npm ci && npm test)
(cd mobile && npm ci && npm test && npm run build)
node scripts/check-boundary.mjs --built
(
  cd plugin
  npm test
  # The CLI suite builds its own host. Always produce release packages last.
  if [[ "${1:-}" == "--cli" ]]; then npm run test:cli; fi
  node ../scripts/build-npm-host.mjs
  npm run pack:plugin
  npm run pack:host
  npm run test:packages
)
