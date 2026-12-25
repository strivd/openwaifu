// Run from plugin/ after packing. Pass an absolute OpenClaw JS entry point.
// Exercise real config, plugin, pairing and CLI commands in a private home.
// Simulate the machine installer, system service and subscription boundaries.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "node:net";
import { once } from "node:events";
import { hostTarget } from "../native.mjs";
import { checkScan } from "../../mobile/tests/terminal-qr.mjs";

// Optional third argument exercises a straight-through new user instead.
const fresh = process.argv[3];
assert.ok([undefined, "chatgpt", "grok"].includes(fresh));
const entry = resolve(process.argv[2]);
assert.ok(existsSync(entry));
const local = resolve("dist/local/openwaifu-" + hostTarget().id + ".tgz");
const cli = resolve(process.argv[4] ?? ("dist/openwaifu-" + JSON.parse(readFileSync("package.json")).version + ".tgz"));
const home = mkdtempSync(join(tmpdir(), "owf-"));
try {
  const state = join(home, ".openclaw");
  const file = join(state, "openclaw.json");
  const packed = join(home, "package");
  const tar = spawnSync("tar", ["-xzf", cli, "-C", home]);
  assert.equal(tar.status, 0);
  const { launch } = await import(pathToFileURL(join(packed, "openwaifu.mjs")));
  const port = createServer().listen(0, "127.0.0.1");
  await once(port, "listening");
  const number = port.address().port;
  port.close();
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, COMSPEC: process.env.COMSPEC,
    HOME: home, USERPROFILE: home, TMPDIR: home, TMP: home, TEMP: home, CI: "1",
    APPDATA: join(home, "Roaming"), LOCALAPPDATA: join(home, "Local"),
    OPENCLAW_HOME: home, OPENCLAW_STATE_DIR: state, OPENCLAW_CONFIG_PATH: file,
    OPENCLAW_GATEWAY_PORT: String(number), OPENCLAW_NO_RESPAWN: "1",
    OPENCLAW_DISABLE_BONJOUR: "1", npm_config_offline: "true",
  };
  delete process.env.OPENCLAW_PROFILE;
  Object.assign(process.env, { OPENCLAW_HOME: home, OPENCLAW_STATE_DIR: state, OPENCLAW_CONFIG_PATH: file });
  for (const path of [env.APPDATA, env.LOCALAPPDATA]) mkdirSync(path);
  let processes = 0;
  const real = (args, input) => {
    processes++;
    const result = spawnSync(process.execPath, [entry, ...args], { cwd: home, env, input,
      encoding: "utf8", timeout: 90000, maxBuffer: 16 * 1024 * 1024 });
    if (result.status !== 0) throw Error("Failed isolated " + args.slice(0, 2).join(" ") +
      (args.includes("pair") ? "" : " " + result.stderr.slice(-500)));
    return result.stdout;
  };
  let installed = false, ready = false, logins = 0, probes = 0, starts = 0, qr;
  const saved = new Set(), orders = new Map();
  const gpt = "openai/gpt-6-astra", grok = "xai/grok-4.7";
  const calls = [];
  function run(args, capture, input) {
    calls.push(args.includes("--help") ? "help" : args.slice(0, 2).join(" "));
    const [group, cmd, op, sub] = args;
    const provider = args[args.indexOf("--provider") + 1];
    if (group === "gateway") {
      if (cmd === "status") return JSON.stringify({ rpc: { ok: ready }, service: { loaded: ready } });
      if (op === "channels.status" && ready) return '{"channels":{"openwaifu":{"running":true}},"channelAccounts":{"openwaifu":[{"accountId":"default","running":true}]}}';
      assert.equal(cmd, "install");
      starts++;
      ready = true;
      return;
    }
    if (group === "models" && !args.includes("--help")) {
      if (op === "list") return JSON.stringify({ agentId: "main", provider,
        profiles: saved.has(provider) ? [{ type: "oauth", provider, id: provider + ":qa" }] : [] });
      if (op === "order") {
        if (sub === "get") return JSON.stringify({ agentId: "main", provider, order: orders.get(provider) ?? null });
        assert.equal(sub, "set");
        orders.set(provider, args.slice(8));
        return;
      }
      if (op === "login") {
        logins++;
        if (!fresh && logins === 1) throw Error("interrupted");
        saved.add(provider);
        return;
      }
      assert.ok(args.includes("--probe"));
      probes++;
      const profileId = args[args.indexOf("--probe-profile") + 1];
      const selected = profileId.split(":")[0];
      return JSON.stringify({ agentId: "main", auth: { probes: { results: [{
        profileId, provider: selected, model: selected === "xai" ? grok : gpt,
        mode: "oauth", source: "profile", status: "ok",
      }] } } });
    }
    if (group === "plugins" && cmd === "install") return real(["plugins", "install",
      "--force", "--accept-capabilities", "--acknowledge-install-policy-warning", local]);
    if (group === "openwaifu" && cmd === "pair") {
      assert.ok(ready);
      qr = real([...args, "--no-open"]);
      return;
    }
    return real(args, input);
  }
  async function invoke(args, answers = []) {
    await launch(args, { npx: false, run, log() {}, warn() {},
      detectClaw: () => { calls.push("--version"); return installed ? real(["--version"]).trim() : null; },
      setupOpenClaw() { assert.ok(!installed); installed = true; },
      ask(prompt) {
        assert.ok(answers.length, "Unexpected prompt " + prompt);
        return answers.shift();
      },
    });
    assert.deepEqual(answers, []);
  }
  async function check(agent) {
    const dir = join(state, "openwaifu", ...(agent ? ["agents", agent] : []));
    await checkScan(qr, JSON.parse(readFileSync(join(dir, "pending.json"))));
    qr = undefined;
  }
  const started = performance.now();
  if (fresh) {
    await invoke(["install"], ["y", fresh === "chatgpt" ? "1" : "2", "y", "y"]);
    assert.deepEqual([logins, probes], [1, 1]);
    assert.equal(calls.filter(k => k === "config file").length, 1);
    assert.equal(calls.filter(k => k === "plugins list").length, 2);
    assert.equal(calls.filter(k => k === "help").length, 2);
  } else {
    await assert.rejects(invoke(["install"], ["y", "1"]), /interrupted/);
    assert.ok(existsSync(file + ".openwaifu-onboarding"));
    await invoke(["onboard"], ["y"]);
  }
  const elapsedMs = Math.round(performance.now() - started);
  await check();
  assert.equal(starts, 1);
  assert.ok(!existsSync(file + ".openwaifu-onboarding"));
  const provider = fresh === "grok" ? "xai" : "openai";
  assert.equal(orders.get(provider)[0], provider + ":qa");
  console.log(fresh ?? "Interrupted setup + resume", "OpenClaw calls", calls.length,
    Object.fromEntries([...new Set(calls)].map(k => [k, calls.filter(c => c === k).length])));
  console.log("Setup, service request and QR passed.");
  const streaming = () => JSON.parse(readFileSync(file)).plugins.entries.openwaifu.config.streaming;
  assert.equal(streaming(), "full");
  assert.equal(JSON.parse(readFileSync(file)).agents.defaults.models[fresh === "grok" ? grok : gpt].streaming, true);
  if (fresh) {
    const agents = calls.filter(k => k === "agents list").length;
    console.log("BENCH " + JSON.stringify({ provider: fresh, elapsedMs, calls: calls.length, processes, agents, probes }));
  } else await testExisting();
  async function testExisting() {
    const codex = { streaming: false, agentRuntime: { id: "codex" } };
    const other = { model: gpt, models: { [gpt]: codex }, workspace: join(home, "other") };
    real(["config", "patch", "--stdin"], JSON.stringify({ agents: { ownership: "explicit",
      defaults: { systemAgent: { agentId: "main" }, models: { [gpt]: codex } },
      entries: { main: { model: gpt, models: { [gpt]: codex }, runtime: { type: "acp", acp: { agent: "codex" } } }, other },
    } }));
    await invoke(["configure", "streaming", "off"]);
    assert.equal(streaming(), "off");
    const before = readFileSync(file);
    await invoke(["install", "openclaw"]);
    await invoke(["onboard"], ["2"]);
    await check("other");
    assert.deepEqual(readFileSync(file), before);
    assert.deepEqual([logins, probes, starts], [2, 1, 1]);
    await invoke(["oauth", "chatgpt", "--set-default"]);
    const config = () => JSON.parse(readFileSync(file)).agents;
    assert.equal(config().entries.main.runtime.type, "embedded");
    assert.equal(config().entries.main.models[gpt].agentRuntime.id, "openclaw");
    assert.equal(config().defaults.models[gpt].agentRuntime.id, "openclaw");
    assert.equal(config().defaults.models[gpt].streaming, true);
    assert.equal(config().entries.main.models[gpt].streaming, true);
    assert.equal(config().entries.other.models[gpt].streaming, false);
    assert.equal(streaming(), "full");
    const unchanged = config().entries.other;
    await invoke(["configure", "streaming", "off"]);
    await invoke(["oauth", "chatgpt"]);
    assert.equal(streaming(), "off");
    await invoke(["configure"], ["3", "2", "y", "n", "0"]);
    assert.equal(config().defaults.model.primary, grok);
    assert.equal(config().entries.main.model.primary, grok);
    assert.equal(config().defaults.models[grok].streaming, true);
    assert.equal(streaming(), "full");
    assert.deepEqual(config().entries.other, unchanged);
    assert.equal(orders.get("xai")[0], "xai:qa");
    console.log("Existing setup, named QR, native override, provider menu and sibling preservation passed.");
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
