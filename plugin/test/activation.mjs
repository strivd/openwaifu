// Run after pack:host and pack:plugin with the absolute OpenClaw JS entry point.
// Exercise the installed plugin under an isolated foreground Gateway, never a service.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const entry = process.argv[2];
assert(entry && isAbsolute(entry), "Pass the absolute path to openclaw.mjs");
const root = mkdtempSync(join(tmpdir(), "ow-hot-"));
let gateway;
try {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = String(server.address().port);
  await new Promise(resolve => server.close(resolve));
  const state = join(root, "state"), file = join(state, "openclaw.json");
  const env = {
    HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root,
    APPDATA: join(root, "Roaming"), LOCALAPPDATA: join(root, "Local"),
    PATH: root + (process.platform === "win32" ? ";" : ":") + process.env.PATH, SystemRoot: process.env.SystemRoot, COMSPEC: process.env.COMSPEC,
    PATHEXT: process.env.PATHEXT, OPENCLAW_HOME: root, OPENCLAW_CONFIG_PATH: file,
    OPENCLAW_STATE_DIR: state, OPENCLAW_GATEWAY_PORT: port, OPENCLAW_NO_RESPAWN: "1",
    OPENCLAW_GATEWAY_TOKEN: randomBytes(32).toString("hex"), OPENWAIFU_LOOPBACK: "1",
    OPENCLAW_DISABLE_BONJOUR: "1", npm_config_offline: "true", CI: "1",
  };
  for (const dir of [state, env.APPDATA, env.LOCALAPPDATA]) mkdirSync(dir);
  const windows = process.platform === "win32";
  env.TEST_NODE = process.execPath;
  env.TEST_ENTRY = entry;
  if (windows) writeFileSync(join(root, "openclaw.cmd"), '@echo off\r\n"%TEST_NODE%" "%TEST_ENTRY%" %*\r\n');
  else writeFileSync(join(root, "openclaw"), '#!/bin/sh\nexec "$TEST_NODE" "$TEST_ENTRY" "$@"\n', { mode: 0o700 });
  const { hostTarget } = await import("../native.mjs");
  const version = JSON.parse(readFileSync("package.json")).version;
  const archive = resolve("dist/openwaifu-" + version + ".tgz");
  assert.equal(spawnSync("tar", ["-xzf", archive, "-C", root]).status, 0);
  const cli = join(root, "package", "openwaifu.mjs");
  function run(...args) {
    const result = spawnSync(process.execPath, args, { env, cwd: root, timeout: 240000, encoding: "utf8" });
    assert.equal(result.status, 0, args[1] + " " + args[2] + " failed");
    // Never include a pairing payload in assertion output.
    assert(!/reload unconfirmed|live change unconfirmed|restart the gateway to apply/i.test(result.stdout + result.stderr));
    return result.stdout;
  }
  run(entry, "setup", "--baseline");
  // Use a real process on each side of the restart. Substitute the service
  // manager so no operation can address the developer's installed daemon.
  const { launch } = await import((await import("node:url")).pathToFileURL(cli));
  const start = async () => {
    const fd = openSync(join(root, "gateway.log"), "a");
    gateway = spawn(process.execPath, [entry, "gateway", "run"], { env, cwd: root, stdio: ["ignore", fd, fd] });
    closeSync(fd);
    for (let i = 0; i < 35; i++) {
      await delay(1000);
      assert.equal(gateway.exitCode, null);
      try {
        if (JSON.parse(run(entry, "gateway", "call", "status", "--timeout", "3000", "--json")).pid === gateway.pid) return;
      } catch { /* loading */ }
    }
    assert.fail("Isolated Gateway did not become ready");
  };
  await start();
  const initial = gateway.pid;
  let restart = false, requests = 0, pairs = 0;
  const options = {
    npx: false, ask: null, log() {}, warn() {}, state: () => true,
    async pause(ms) {
      if (!restart) return delay(ms);
      restart = false;
      const done = once(gateway, "exit");
      gateway.kill();
      await done;
      await start();
    },
    run(args, capture, input) {
      if (args[0] === "gateway" && args[1] === "status") {
        const { pid } = JSON.parse(run(entry, "gateway", "call", "status", "--json"));
        assert.equal(pid, gateway.pid);
        return JSON.stringify({ rpc: { ok: true }, service: { loaded: true, runtime: { pid } } });
      }
      if (args[0] === "gateway" && args[1] === "restart" && !args.includes("--help")) {
        assert.deepEqual(args, ["gateway", "restart", "--safe", "--json"]);
        requests++;
        restart = true;
        return JSON.stringify({ ok: true, restart: { pid: gateway.pid, ok: true } });
      }
      if (args[0] === "gateway") assert.ok(args[1] === "call" || args.includes("--help"));
      if (args[0] === "plugins" && args[1] === "install") return run(entry, "plugins", "install", "--force",
        "--accept-capabilities", "--acknowledge-install-policy-warning", resolve("dist/local/openwaifu-" + hostTarget().id + ".tgz"));
      if (args[0] === "openwaifu" && args[1] === "pair") {
        assert.notEqual(gateway.pid, initial);
        assert.ok(JSON.parse(run(entry, ...args)).token);
        pairs++;
        return;
      }
      return run(entry, ...args);
    }
  };
  await launch(["install"], options);
  assert.equal(requests, 1);
  const active = gateway.pid;
  assert.notEqual(active, initial);
  await launch(["install"], options);
  await launch(["pair", "--json"], options);
  assert.equal(pairs, 1);
  assert.equal(requests, 1);
  assert.equal(gateway.pid, active);
  console.log("Existing Gateway, one restart, changed PID, running channel, no-op reinstall and pairing passed.");
} finally {
  if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
    const done = once(gateway, "exit");
    gateway.kill();
    await done;
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
}
