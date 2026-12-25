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
  run(entry, "plugins", "install", "--force", "--accept-capabilities", "--acknowledge-install-policy-warning",
    resolve("dist/local/openwaifu-" + hostTarget().id + ".tgz"));
  const log = join(root, "gateway.log"), fd = openSync(log, "w");
  gateway = spawn(process.execPath, [entry, "gateway", "run"], { env, cwd: root, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  const logs = () => readFileSync(log, "utf8");
  async function expectLive(offset, marker) {
    for (let i = 0; i < 180; i++) {
      assert.equal(gateway.exitCode, null);
      assert.equal(gateway.signalCode, null);
      const text = logs().slice(offset);
      assert(!text.includes("EPERM"), "Gateway permission error");
      if (text.includes(marker)) return console.log("Live Gateway", gateway.pid, marker);
      await delay(500);
    }
    assert.fail("No live acknowledgement for " + marker);
  }
  function checkStatus(probe = false) {
    const result = JSON.parse(run(entry, "gateway", "call", "channels.status", "--json",
      ...(probe ? ["--params", '{"probe":true}'] : [])));
    const account = result.channelAccounts.openwaifu.find(a => a.accountId === "default");
    assert.equal(account.running, true);
    assert.equal(result.channels.openwaifu.running, true);
    assert(!account.lastError);
    console.log("OpenWaifu account and summary running");
  }
  await expectLive(0, "OpenWaifu settings");
  checkStatus();
  for (const [option, value, marker] of [
    ["progress", "false", "spokenProgress=false"],
    ["streaming", "off", "streaming=off spokenProgress=false"],
    ["heartbeat", "off", "restored Gateway heartbeat paused"],
    ["progress", "on", "streaming=off spokenProgress=true"],
    ["streaming", "full", "streaming=full spokenProgress=true"],
    ["heartbeat", "true", "restored Gateway heartbeat enabled"],
  ]) {
    const offset = logs().length;
    run(cli, "configure", option, value);
    await expectLive(offset, marker);
  }
  // Use the actual packed launcher with scripted interactive answers.
  const script = join(root, "pair.mjs");
  writeFileSync(script, `import { launch } from "./package/openwaifu.mjs";
    const answers = JSON.parse(process.argv[2]);
    await launch(process.argv.slice(3), { npx: false, ask() {
      if (!answers.length) throw Error("Unexpected pairing prompt");
      return answers.shift();
    } });
    if (answers.length) throw Error("Unused pairing answers");`);
  const pair = (answers, ...args) => run(script, JSON.stringify(answers), "pair", ...args, "--no-open");
  const code = id => JSON.parse(run(cli, "pair", id, "--json"));
  const config = () => JSON.parse(readFileSync(file, "utf8")).agents;
  const before = config();
  assert(pair(["y"], "alice").includes("Scan in OpenWaifu"));
  const created = config();
  assert.deepEqual(created.entries.main, before.entries.main);
  // OpenClaw can make the implicit owner explicit when adding a second agent.
  for (const key of ["systemAgent", "heartbeat"]) {
    if (before.defaults?.[key]?.agentId === undefined && created.defaults[key]?.agentId === "main")
      (before.defaults[key] ??= {}).agentId = "main";
  }
  assert.deepEqual(created.defaults, before.defaults);
  assert(!created.entries.alice.model);
  assert.notEqual(created.entries.alice.workspace, created.entries.main.workspace);
  const first = code("alice");
  assert(pair([], "alice").includes("Scan in OpenWaifu"));
  const next = code("alice");
  assert(first.host && first.host === next.host && first.token !== next.token);
  pair(["n"], "declined");
  assert.deepEqual(config(), created);
  assert(pair(["3", "bob", "y"]).includes("Scan in OpenWaifu"));
  assert(code("bob").host !== first.host);
  assert.equal(gateway.exitCode, null);
  console.log("Agent creation, reuse, cancellation and separate endpoints passed");
  checkStatus();
  checkStatus(true);
  run(entry, "gateway", "health");
  assert(!logs().includes("EPERM"));
} finally {
  if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
    const done = once(gateway, "exit");
    gateway.kill();
    await done;
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
}
