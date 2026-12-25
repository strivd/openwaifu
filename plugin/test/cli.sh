#!/usr/bin/env bash
# Use only local archives and disposable profiles, including the fresh registry test.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
profile=$(mktemp -d /tmp/openwaifu-cli.XXXXXXXX)
trap 'rm -rf "$profile"' EXIT
mkdir "$profile/state" "$profile/bin"
# This offline schema suite skips channels. Supply only the channel health
# response here. activation.mjs exercises the same check on real Gateways.
export TEST_CLAW_BIN="$(command -v openclaw)"
cat > "$profile/bin/openclaw" <<'SH'
#!/bin/sh
if [ "$1" = "--profile" ]; then
  case "$*" in *" gateway call channels.status --timeout 4000 --json") shift 2;; esac
fi
if [ "$*" = "gateway call channels.status --timeout 4000 --json" ]; then
  echo '{"channels":{"openwaifu":{"running":true}},"channelAccounts":{"openwaifu":[{"accountId":"default","running":true}]}}'
else
  exec "$TEST_CLAW_BIN" "$@"
fi
SH
chmod 700 "$profile/bin/openclaw"
# Avoid connecting to a developer's running default Gateway during label lookups.
port=$(node -e 'const s = require("node:net").createServer(); s.listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close() })')
profile_test() {
  env -i HOME="$profile" PATH="$profile/bin:$PATH" TEST_CLAW_BIN="$TEST_CLAW_BIN" TMPDIR="$profile" CI=1 TERM_PROGRAM="${test_terminal:-}" \
    OPENCLAW_HOME="$profile" OPENCLAW_STATE_DIR="$profile/state" \
    OPENCLAW_CONFIG_PATH="$profile/state/openclaw.json" OPENCLAW_GATEWAY_PORT="$port" OPENCLAW_DISABLE_BONJOUR=1 \
    OPENCLAW_NO_RESPAWN=1 OPENCLAW_SKIP_CHANNELS=1 OPENCLAW_SKIP_CRON=1 \
    npm_config_offline=true "$@"
}
openclaw_test() { profile_test openclaw "$@"; }
./build.sh host
if [[ -n "${OPENWAIFU_TEST_ARCHIVE:-}" ]]; then
  archive=$OPENWAIFU_TEST_ARCHIVE
else
  archive="$profile/$(npm pack --silent --offline --pack-destination "$profile")"
fi
openclaw_test plugins install --force --accept-capabilities --acknowledge-install-policy-warning "$archive"
openclaw_test plugins inspect openwaifu --runtime --json > "$profile/plugin.json"
openclaw_test openwaifu doctor | grep -q 'native host ready'
test ! -e "$profile/state/openwaifu/identity"
openclaw_test openwaifu pair > "$profile/terminal"
grep -Fq 'Reply alerts are off on this host' "$profile/terminal"
if [[ -d ../mobile/node_modules/jsqr ]]; then
  node ../mobile/tests/terminal-qr.mjs "$profile/terminal" "$profile/state/openwaifu/pending.json"
fi
test_terminal=Apple_Terminal openclaw_test openwaifu pair --no-open > "$profile/apple"
if [[ -d ../mobile/node_modules/jsqr ]]; then
  node ../mobile/tests/terminal-qr.mjs "$profile/apple" "$profile/state/openwaifu/pending.json"
fi
openclaw_test openwaifu pair --json > "$profile/qr.json"
node --input-type=module - "$profile" <<'JS'
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const read = file => readFileSync(process.argv[2] + "/" + file, "utf8");
const plugin = JSON.parse(read("plugin.json"));
assert.equal(plugin.plugin.status, "loaded");
assert.deepEqual(plugin.plugin.toolNames, []);
assert.deepEqual(plugin.plugin.channelIds, ["openwaifu"]);
// Channel inspection can use a setup-only registration. Check the actual CLI below.
const manifest = JSON.parse(read("state/extensions/openwaifu/openclaw.plugin.json"));
assert.equal(manifest.activation.onStartup, true);
assert.deepEqual(Object.keys(manifest.configSchema.properties).sort(), ["agentId", "heartbeat", "pushRelay", "spokenProgress", "streaming"]);
assert.equal(manifest.toolMetadata, undefined);
assert.equal(manifest.contracts, undefined);
assert.match(read("terminal"), /▄/);
assert.ok(!read("terminal").includes("█"), "Don't rely on full-block font glyphs");
assert.ok(!read("terminal").includes("\x1b[4m"));
assert.ok(read("apple").includes("\x1b[38;5;16;48;5;231m"));
assert.ok(read("apple").includes("\x1b[38;5;231;48;5;16m"));
const uncovered = read("apple").replace(/\x1b\[4m▄+\x1b\[24m/g, "");
assert.ok(read("apple").includes("▄") && !/[▄█]/.test(uncovered));
assert.ok(!uncovered.includes("\x1b[4m"), "Underline only the lower half blocks");
const qr = JSON.parse(read("qr.json"));
assert.deepEqual(Object.keys(qr).sort(), ["device", "expires", "host", "push", "token", "v"]);
assert.equal(qr.device, 1);
assert.equal(qr.v, 1);
assert.equal(qr.push, 1);
assert.match(qr.host, /^[a-f0-9]{64}$/);
assert.match(qr.token, /^[a-f0-9]{64}$/);
const ttl = qr.expires - Math.floor(Date.now() / 1000);
assert.ok(ttl > 0 && ttl <= 300);
const pending = read("state/openwaifu/pending.json");
assert.ok(!pending.includes(qr.token));
assert.equal(JSON.parse(pending).digest, createHash("sha256").update(qr.token).digest("hex"));
JS
phone=$(printf 'ab%.0s' {1..32})
grant="$profile/state/openwaifu/phones/$phone"
touch "$grant"
openclaw_test openwaifu devices > "$profile/devices"
grep -Fxq "$phone" "$profile/devices"
openclaw_test openwaifu devices --sessions > "$profile/sessions"
grep -Fxq "agent:main:openwaifu:$phone" "$profile/sessions"
openclaw_test openwaifu revoke "$phone"
test ! -e "$grant"
openclaw_test openwaifu devices > "$profile/devices"
grep -Fxq 'No paired phones.' "$profile/devices"
pending="$profile/state/openwaifu/pending.json"
cp "$pending" "$profile/before"
openclaw_test openwaifu onboard -- --help > "$profile/wizard-help"
grep -q 'Usage:' "$profile/wizard-help"
cmp "$pending" "$profile/before"
if openclaw_test openwaifu onboard -- --invalid-openwaifu-test-option > "$profile/failed" 2>&1; then
  echo "Invalid onboarding options unexpectedly succeeded" >&2
  exit 1
fi
cmp "$pending" "$profile/before"
openclaw_test openwaifu onboard -- --non-interactive --accept-risk --auth-choice skip \
  --mode local --gateway-port "$port" --skip-bootstrap --skip-channels --no-install-daemon --skip-daemon \
  --skip-health --skip-hooks --skip-search --skip-skills --skip-ui \
  --workspace "$profile/workspace" > "$profile/onboard"
grep -q 'Scan in OpenWaifu' "$profile/onboard"
if [[ -d ../mobile/node_modules/jsqr ]]; then
  node ../mobile/tests/terminal-qr.mjs "$profile/onboard" "$pending"
fi
if cmp -s "$pending" "$profile/before"; then exit 1; fi
openclaw_test config set agents.list '[{"id":"main","identity":{"name":"Local Agent"}},{"id":"alice","identity":{"name":"Alice"}}]' --strict-json > /dev/null
openclaw_test config set plugins.entries.openwaifu.config.pushRelay https://relay.test > /dev/null
openclaw_test openwaifu pair --no-open > "$profile/enabled"
grep -Fq 'turn on Notifications in this agent' "$profile/enabled"
openclaw_test openwaifu pair --json > "$profile/labeled.json"
node --input-type=module - "$profile/labeled.json" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const qr = JSON.parse(readFileSync(process.argv[2], "utf8"));
assert.equal(qr.label, "Local Agent");
assert.deepEqual(Object.keys(qr).sort(), ["device", "expires", "host", "label", "push", "token", "v"]);
JS
cp "$pending" "$profile/default-before"
npm run pack:plugin --silent
launcher="$PWD/dist/openwaifu-$(node -p 'require("./package.json").version').tgz"
install_test() {
  profile_test env SHELL=/bin/bash npm_config_prefix="$profile/global" npm_config_cache="$profile/cache" \
    npx --yes --package="$launcher" openwaifu "$@"
}
install_test help > "$profile/help"
install_test -h | cmp - "$profile/help"
install_test --help | cmp - "$profile/help"
grep -q 'npx openwaifu install' "$profile/help"
test ! -e "$profile/global/bin/openwaifu"
test ! -e "$profile/.bashrc"
install_test install > "$profile/installed"
grep -q 'registered in OpenClaw' "$profile/installed"
cmp "$pending" "$profile/default-before"
test ! -e "$profile/state/openwaifu/agents/alice/pending.json"
mv "$profile/cache" "$profile/old-cache"
# Test shell setup without inheriting the developer's own global launcher.
# Restore the toolchain PATH after resolution so Node and OpenClaw stay available.
profile_test bash -ec '
  toolchain=$PATH
  PATH=/usr/bin:/bin
  . "$HOME/.bashrc"
  test "$(command -v openwaifu)" = "$HOME/global/bin/openwaifu"
  PATH="$PATH:$toolchain"
  openwaifu pair alice
' > "$profile/launcher"
grep -q 'Scan in OpenWaifu to grant this phone access to agent alice' "$profile/launcher"
cmp "$pending" "$profile/default-before"
if [[ -d ../mobile/node_modules/jsqr ]]; then
  node ../mobile/tests/terminal-qr.mjs "$profile/launcher" "$profile/state/openwaifu/agents/alice/pending.json"
fi
profile_test "$profile/global/bin/openwaifu" devices > "$profile/devices"
grep -Fxq 'No paired phones.' "$profile/devices"
cli="$profile/global/bin/openwaifu"
# Use the packed launcher to exercise OpenClaw's real schema and patch semantics.
profile_test "$cli" configure streaming full
profile_test "$cli" configure progress off
profile_test "$cli" configure search native
openclaw_test config get tools.web.search --json > "$profile/search.json"
openclaw_test config get plugins.entries.openwaifu.config --json > "$profile/settings.json"
node --input-type=module - "$profile" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = name => JSON.parse(readFileSync(process.argv[2] + "/" + name, "utf8"));
assert.equal(read("search.json").provider, undefined);
assert.equal(read("search.json").openaiCodex.mode, "live");
assert.equal(read("search.json").openaiCodex.enabled, true);
assert.equal(read("settings.json").streaming, "full");
assert.equal(read("settings.json").spokenProgress, false);
assert.equal(read("settings.json").pushRelay, "https://relay.test");
JS
profile_test "$cli" configure search off
profile_test "$cli" configure search auto
openclaw_test config get tools.web.search.enabled --json | grep -Fxq false
profile_test "$cli" doctor > "$profile/doctor"
grep -q 'Full' "$profile/doctor"
cmp "$pending" "$profile/default-before"
profile_test "$cli" revoke > "$profile/empty"
grep -Fxq 'No paired phones.' "$profile/empty"
openclaw_test openwaifu pair alice --json > "$profile/targeted.json"
node --input-type=module - "$profile" <<'JS'
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const read = file => JSON.parse(readFileSync(process.argv[2] + "/" + file, "utf8"));
const qr = read("targeted.json");
assert.equal(qr.label, "Alice");
assert.deepEqual(Object.keys(qr).sort(), ["device", "expires", "host", "label", "push", "token", "v"]);
const pending = read("state/openwaifu/agents/alice/pending.json");
assert.notEqual(qr.host, read("labeled.json").host);
assert.equal(pending.agentId, "alice");
assert.equal(pending.digest, createHash("sha256").update("alice:" + qr.token).digest("hex"));
const dir = process.argv[2] + "/state/openwaifu/";
writeFileSync(dir + "agents/alice/phones/" + "ab".repeat(32), JSON.stringify({ agentId: pending.agentId, push: "" }));
writeFileSync(dir + "phones/" + "ab".repeat(32), "");
writeFileSync(dir + "phones/" + "ab".repeat(32) + ".ios", "");
writeFileSync(dir + "agents/alice/phones/" + "ab".repeat(32) + ".android", "");
JS
alice="$profile/state/openwaifu/agents/alice/pending.json"
cp "$alice" "$profile/before"
if openclaw_test openwaifu pair --agent missing --json > "$profile/failed" 2>&1; then exit 1; fi
grep -q "Unknown OpenClaw agent" "$profile/failed"
if openclaw_test openwaifu pair alice --agent main > "$profile/failed" 2>&1; then exit 1; fi
grep -q 'only one OpenClaw agent' "$profile/failed"
for args in "--agent alice --agent main" "--agent=main --agent=alice" "--open --no-open" "--no-open --open"; do
  if openclaw_test openwaifu pair $args > "$profile/failed" 2>&1; then exit 1; fi
  grep -q 'Specify only one' "$profile/failed"
done
cmp "$alice" "$profile/before"
cmp "$pending" "$profile/default-before"
profile_test "$profile/global/bin/openwaifu" devices > "$profile/devices"
grep -Fxq "$phone" "$profile/devices"
target=$(grep -Fx "alice/$phone" "$profile/devices")
openclaw_test openwaifu devices --sessions > "$profile/sessions"
grep -Fxq "agent:alice:openwaifu:$phone" "$profile/sessions"
grep -Fxq "agent:main:openwaifu:$phone" "$profile/sessions"
bad=$(printf 'cd%.0s' {1..32})
echo "invalid" > "$profile/state/openwaifu/phones/$bad"
if profile_test "$cli" devices --sessions > "$profile/partial" 2> "$profile/failed"; then exit 1; fi
grep -q "$bad" "$profile/failed"
cmp "$profile/sessions" "$profile/partial"
rm "$profile/state/openwaifu/phones/$bad"
if profile_test "$cli" revoke "main/$bad" > "$profile/failed" 2>&1; then exit 1; fi
test ! -e "$profile/state/openwaifu/agents/main"
if profile_test "$cli" revoke < /dev/null > "$profile/failed" 2>&1; then exit 1; fi
grep -q 'interactive terminal' "$profile/failed"
named="$profile/state/openwaifu/agents/alice/phones/$phone"
test -f "$grant" && test -f "$named"
if command -v expect > /dev/null; then
  profile_test env -u CI TERM=xterm-256color NO_COLOR=1 expect test/revoke.exp "$cli"
  test ! -e "$named"
  test ! -e "$named.android"
  test -f "$grant"
  test -f "$grant.ios"
  printf '{"agentId":"alice","push":""}' > "$named"
fi
profile_test "$cli" revoke "$target"
test ! -e "$profile/state/openwaifu/agents/alice/phones/$phone"
test -e "$grant"
profile_test "$cli" pair main --json > "$profile/main.json"
node -e 'require("node:assert/strict").equal(require(process.argv[1]).agentId, "main")' "$pending"
profile_test "$cli" pair --json > "$profile/default.json"
cmp "$alice" "$profile/before"
node --input-type=module - "$profile/default.json" "$pending" <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
assert.equal(JSON.parse(readFileSync(process.argv[2])).label, "Local Agent");
assert.equal(JSON.parse(readFileSync(process.argv[3])).agentId, undefined);
JS
openclaw_test config set plugins.entries.openwaifu.config.agentId ghost > /dev/null
cp "$pending" "$profile/before-invalid"
if profile_test "$cli" pair --json > "$profile/failed" 2>&1; then exit 1; fi
grep -q 'No valid default' "$profile/failed"
cmp "$pending" "$profile/before-invalid"
openclaw_test config unset plugins.entries.openwaifu.config.agentId > /dev/null
# Construct a separate roster without a system agent in the disposable fixture.
node --input-type=module - "$profile/state/openclaw.json" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const path = process.argv[2];
const config = JSON.parse(readFileSync(path));
config.agents = { ownership: "explicit", list: [{ id: "alice" }, { id: "bob" }] };
delete config.talk;
writeFileSync(path, JSON.stringify(config));
JS
if openclaw_test openwaifu pair --json > "$profile/failed" 2>&1; then exit 1; fi
grep -q 'No valid default' "$profile/failed"
cmp "$pending" "$profile/before-invalid"
openclaw_test openwaifu pair bob --json > "$profile/bob.json"
test -f "$profile/state/openwaifu/agents/bob/pending.json"

# Use the same isolated HOME and let OpenClaw resolve the named state root.
named_test() { profile_test env -u OPENCLAW_STATE_DIR -u OPENCLAW_CONFIG_PATH "$@"; }
named_test openclaw --profile demo plugins install --force --accept-capabilities --acknowledge-install-policy-warning "$archive"
named_test "$cli" --profile demo pair --json > "$profile/demo.json"
test -f "$profile/.openclaw-demo/openwaifu/pending.json"
touch "$profile/.openclaw-demo/openwaifu/phones/$bad"
named_test openclaw --profile demo plugins install --force --accept-capabilities --acknowledge-install-policy-warning "$archive"
named_test env OPENCLAW_PROFILE=demo "$cli" devices > "$profile/demo-devices"
grep -Fxq "$bad" "$profile/demo-devices"
named_test "$cli" revoke "$bad" --profile=demo
test ! -e "$profile/.openclaw-demo/openwaifu/phones/$bad"
test -e "$grant"
# Also exercise removal and reinstallation with retained state.
cp "$profile/state/openwaifu/identity" "$profile/identity-before"
openclaw_test plugins uninstall openwaifu --force
openclaw_test plugins install --force --accept-capabilities --acknowledge-install-policy-warning "$archive"
openclaw_test plugins enable openwaifu
openclaw_test openwaifu doctor | grep -q 'native host ready'
cmp "$profile/state/openwaifu/identity" "$profile/identity-before"
test -e "$grant"
if command -v expect > /dev/null; then
  npm run pack:host --silent
  node test/fresh.mjs
fi
echo "OpenClaw channel discovery, default and per-agent pairing, labels, revocation and onboarding passed."
