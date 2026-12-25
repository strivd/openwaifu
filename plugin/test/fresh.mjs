import { createServer } from "node:net";
import { once } from "node:events";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import hosted from "../../relay/hosted.json" with { type: "json" };
import { hostTarget } from "../native.mjs";
import { withRegistry } from "./registry.mjs";

const home = mkdtempSync(join(tmpdir(), "ow-fresh-"));
try {
  await withRegistry(async (registry, downloads) => {
    const prefix = join(home, "global");
    const cli = join(prefix, "bin/openwaifu");
    const state = join(home, ".openclaw");
    const listener = createServer().listen(0, "127.0.0.1");
    await once(listener, "listening");
    const port = String(listener.address().port);
    listener.close();
    const env = {
      OPENCLAW_GATEWAY_PORT: port, OPENCLAW_LAUNCHD_LABEL: "test.ow." + process.pid, OPENCLAW_SYSTEMD_UNIT: "ow-test-" + process.pid + ".service",
      PATH: process.env.PATH, HOME: home, TMPDIR: home, TERM: "xterm-256color", SHELL: "/bin/bash",
      NO_COLOR: "1", OPENCLAW_HOME: home, OPENCLAW_NO_RESPAWN: "1", OPENCLAW_DISABLE_BONJOUR: "1",
      OPENCLAW_SKIP_CHANNELS: "1", OPENCLAW_SKIP_CRON: "1", npm_config_prefix: prefix,
      npm_config_cache: join(home, "cache"), npm_config_registry: registry, NPM_CONFIG_REGISTRY: registry,
      npm_config_audit: "false", npm_config_fund: "false",
    };
    writeFileSync(join(home, ".npmrc"), "registry=" + registry + "\nfetch-retries=0\n");
    const run = (cmd, args) => promisify(execFile)(cmd, args, { env, cwd: home, timeout: 100_000 });
    // An empty profile requires an interactive subscription choice.
    await assert.rejects(run("npx", ["--yes", "openwaifu", "install"]), error => {
      assert.match(error.stdout + error.stderr, /terminal for guided subscription setup/);
      assert.doesNotMatch(error.stdout, /registered in OpenClaw/);
      return true;
    });
    assert.ok(existsSync(cli));
    await run("expect", [resolve("test/install.exp"), "cancel"]);
    const config = join(state, "openclaw.json");
    assert.ok(!existsSync(config));
    await run(cli, ["install", "openclaw"]);
    const baseline = readFileSync(config);
    await run(cli, ["install", "openclaw"]);
    assert.deepEqual(readFileSync(config), baseline);
    await assert.rejects(run(cli, ["pair", "--json"]), error => {
      assert.equal(error.stdout, "");
      assert.match(error.stderr, /openwaifu install/);
      return true;
    });
    await run("expect", [resolve("test/install.exp")]);
    assert.equal(JSON.parse(readFileSync(config)).plugins.entries.openwaifu.config.pushRelay, hosted.origin);
    const backups = globSync("openwaifu-*.bak", { cwd: state });
    assert.equal(backups.length, 1);
    assert.deepEqual(readFileSync(join(state, backups[0])), baseline);
    assert.deepEqual(downloads, new Set(["openwaifu", "@strivd/openwaifu", hostTarget().name]));
    assert.ok(!existsSync(join(state, "openwaifu/identity")));
    const [bin] = globSync("npm/projects/*/node_modules/" + hostTarget().name + "/bin/openwaifu-host", { cwd: state });
    assert.ok(bin);
    rmSync(join(state, bin));
    await assert.rejects(run(cli, ["install"]), error => {
      assert.match(error.stderr, /Cannot load|host check failed/);
      assert.doesNotMatch(error.stdout, /registered in OpenClaw/);
      return true;
    });
    console.log("Fresh npx install, approval, JSON and missing-host checks passed.");
  });
} finally {
  rmSync(home, { recursive: true, force: true });
}
