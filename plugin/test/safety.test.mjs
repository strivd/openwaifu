import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch } from "../launcher/openwaifu.mjs";
import { backupConfig, guardedRunner } from "../launcher/safety.mjs";

function scenario({ existing = true, binary = true, answers = [], plugin = false } = {}) {
  const calls = [], logs = [];
  let signedIn = false, config, order = null, pending;
  const options = {
    progress: () => ({ read: () => pending, begin: alias => { pending = alias; }, finish: () => { pending = null; } }),
    pause: async () => {}, npx: false, state: () => existing, detectClaw: () => binary ? "OpenClaw" : null,
    setupOpenClaw: () => { binary = true; calls.push("installer"); }, backup: () => calls.push("backup"),
    ask(prompt) {
      assert.ok(answers.length, "Unexpected prompt " + prompt);
      return answers.shift();
    },
    log: line => logs.push(line),
    run(args, capture, input) {
      const key = args.slice(0, 2).join(" ");
      calls.push(args.join(" "));
      if (args[2] === "gateway.mode") return '"local"';
      if (args[2] === "channels.status") return '{"channels":{"openwaifu":{"running":true}},"channelAccounts":{"openwaifu":[{"accountId":"default","running":true}]}}';
      if (args[2] === "status") return '{"pid":20}';
      if (args[2] === "--safe") return '{"ok":true,"restart":{"pid":10}}';
      if (args.at(-1) === "--help") return "--safe --agent --provider --method --probe --probe-profile --probe-provider --json";
      if (key === "gateway status") return JSON.stringify({ rpc: { ok: true } });
      if (key === "openwaifu doctor" && capture) return JSON.stringify({ host: "ready", streaming: true, mode: "simple" });
      if (key === "config get") return JSON.stringify(config ?? {});
      if (key === "config patch") {
        if (!args.includes("--dry-run")) {
          const patch = JSON.parse(input);
          if (patch.agents) config = patch.agents;
          else assert.equal(patch.plugins.entries.openwaifu.config.streaming, "full");
        }
        return;
      }
      if (args[2] === "order") {
        if (args[3] === "get") return JSON.stringify({ provider: args[7], agentId: args[5], order });
        order = args.slice(8);
        return;
      }
      if (key === "agents list") return JSON.stringify([existing
        ? { id: "alice", isDefault: true, model: "openai/gpt-6-astra" }
        : { id: "main", isDefault: true, model: config?.defaults.model.primary }]);
      if (key === "models auth") {
        const provider = args[args.indexOf("--provider") + 1];
        if (args[2] === "login") { signedIn = true; return; }
        const profiles = signedIn || (existing && provider === "openai")
          ? [{ id: provider + ":personal", provider, type: "oauth" }] : [];
        return JSON.stringify({ agentId: existing ? "alice" : "main", provider, profiles });
      }
      if (key === "models status") return JSON.stringify({ agentId: "main", auth: { probes: { results: [
        { profileId: "xai:personal", source: "profile", mode: "oauth", provider: "xai", model: "xai/grok-4.8", status: "ok" },
      ] } } });
      if (key === "plugins list") return JSON.stringify({ plugins: plugin ? [{ id: "openwaifu", enabled: true }] : [] });
      if (key === "plugins install") plugin = true;
    },
  };
  return { calls, logs, options };
}

test("existing and detached installations cannot trigger installer, baseline, or agent creation", () => {
  for (const binary of [true, false]) {
    const { calls, options } = scenario({ binary });
    if (binary) launch(["install", "openclaw"], options);
    else assert.throws(() => launch(["install", "openclaw"], options), /state without an executable/);
    assert.deepEqual(calls, []);
  }
});

test("existing profiles skip login and preserve custom rosters even when installation is declined", async () => {
  for (const answer of ["", "yes"]) {
    const { calls, options, logs } = scenario({ answers: [answer] });
    await launch(["install"], options);
    assert.ok(logs.some(line => line.includes("ChatGPT: saved")));
    assert.ok(!calls.some(line => /installer|setup|agents add|auth login|models set|--probe|pair/.test(line)));
    assert.deepEqual(calls.filter(line => /backup|plugins install/.test(line)),
      answer ? ["backup", "plugins install npm:@strivd/openwaifu"] : []);
  }
});

test("fresh guided setup verifies Grok before registration and optional pairing", async () => {
  const { calls, options } = scenario({ existing: false, binary: false, answers: ["y", "2", "y", "y"] });
  await launch(["install"], options);
  assert.equal(calls.filter(line => line === "agents list --json").length, 3);
  assert.deepEqual(calls.filter(line => /installer|setup|auth login|config patch --stdin$|plugins install|openwaifu pair/.test(line) && !line.includes("--help")),
    ["installer", "setup --baseline", "models auth login --agent main --provider xai --method oauth",
      "config patch --stdin", "plugins install npm:@strivd/openwaifu", "config patch --stdin", "config patch --stdin", "openwaifu pair"]);
});

test("declining the installer or choosing an unsupported subscription performs no writes", async () => {
  const missing = scenario({ existing: false, binary: false, answers: [""] });
  await launch(["install"], missing.options);
  assert.deepEqual(missing.calls, []);
  const invalid = scenario({ existing: false, answers: ["3"] });
  await assert.rejects(launch(["install"], invalid.options), /ChatGPT or 2 for Grok/);
  assert.deepEqual(invalid.calls, []);
});

test("only explicit capability consent reaches the plugin install command", async () => {
  const { calls, options } = scenario({ answers: ["yes"] });
  await launch(["install", "--accept-capabilities"], options);
  assert.ok(calls.includes("plugins install npm:@strivd/openwaifu --accept-capabilities"));
});

test("the first write creates a private byte-for-byte backup, and backup failures block writes", t => {
  const dir = mkdtempSync(join(tmpdir(), "ow-safe-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "openclaw.json");
  const original = '{ "agents": {} }\n';
  writeFileSync(path, original);
  const run = guardedRunner(args => {
    if (args[1] === "file") return JSON.stringify({ path });
    writeFileSync(path, "{}");
  }, () => {}, backupConfig);
  run(["models", "auth", "login"]);
  run(["models", "set", "xai/grok-4.7"]);
  const files = readdirSync(dir).filter(file => file.endsWith(".bak"));
  assert.equal(files.length, 1);
  const backup = join(dir, files[0]);
  assert.equal(readFileSync(backup, "utf8"), original);
  if (process.platform !== "win32") assert.equal(statSync(backup).mode & 0o777, 0o600);
  const fail = guardedRunner(assert.fail, assert.fail, () => { throw Error("disk full"); });
  assert.throws(() => fail(["config", "patch", "--stdin"]), /disk full/);
});

test("unrecognized, unsupported and broken executables never trigger a reinstall", () => {
  for (const version of ["unknown", "OpenClaw 2026.9.8", null]) {
    const calls = [];
    assert.throws(() => launch(["install", "openclaw"], {
      npx: false, setupOpenClaw: assert.fail, state: assert.fail,
      run(args) {
        calls.push(args);
        if (!version) throw Error("broken executable");
        return version;
      },
    }), /version|2026.9.9|broken executable/);
    assert.deepEqual(calls, [["--version"]]);
  }
});

test("a profile created while choosing a subscription stops baseline setup", async () => {
  const { options, calls } = scenario({ existing: false, answers: ["1"] });
  let checks = 0;
  options.state = () => ++checks > 1;
  await assert.rejects(launch(["install"], options), /state changed/);
  assert.deepEqual(calls, []);
});

test("onboard pairs an existing installation without invoking the OpenClaw wizard", async () => {
  const { calls, options } = scenario({ plugin: true });
  await launch(["onboard"], options);
  assert.ok(calls.includes("openwaifu doctor"));
  assert.equal(calls.at(-1), "openwaifu pair");
  assert.ok(!calls.some(line => /installer|setup|onboard|backup|auth login|models set/.test(line)));
});

test("fresh installs start a persistent service once and wait for readiness before pairing", async () => {
  const { options, calls, logs } = scenario({ existing: false, answers: ["2"], plugin: true });
  let checks = 0;
  const invoke = options.run;
  options.pause = async () => {};
  options.run = (args, ...rest) => {
    if (args[0] === "gateway" && args[1] === "status")
      return JSON.stringify({ rpc: { ok: false }, service: { loaded: false } });
    if (args[2] === "channels.status" && ++checks < 3) throw Error("starting");
    if (args[2] === "gateway.mode") return '"local"';
    return invoke(args, ...rest);
  };
  await launch(["onboard"], options);
  assert.equal(checks, 3);
  assert.deepEqual(calls.slice(-3), ["gateway install", "gateway call channels.status --timeout 4000 --json", "openwaifu pair"]);
  assert.ok(logs.some(line => line.includes("automatic startup")));
});

test("existing stopped Gateway requires permission, never forces reinstall or pairs after failure", async () => {
  for (const answer of ["", "yes"]) {
    const { options, calls } = scenario({ answers: [answer, "n"], plugin: true });
    const invoke = options.run;
    options.pause = async () => {};
    options.run = (args, ...rest) => {
      if (args[0] === "gateway" && args[1] === "status")
        return JSON.stringify({ rpc: { ok: false }, service: { loaded: true } });
      if (args[2] === "channels.status") throw Error("unavailable");
      if (args[2] === "gateway.mode") return '"local"';
      return invoke(args, ...rest);
    };
    await launch(["onboard"], options);
    assert.equal(calls.includes("gateway start"), !!answer);
    assert.ok(!calls.some(line => /gateway install|openwaifu pair|--force/.test(line)));
  }
});

test("an unreachable remote or busy Gateway is left alone", async () => {
  for (const mode of ["local", "remote"]) {
    const { options, calls } = scenario({ plugin: true });
    const invoke = options.run;
    options.run = (args, ...rest) => {
      if (args[0] === "gateway" && args[1] === "status") return JSON.stringify({
        rpc: { ok: false }, service: { loaded: false }, port: { status: mode === "local" ? "busy" : "free" },
      });
      if (args[2] === "gateway.mode") return JSON.stringify(mode);
      return invoke(args, ...rest);
    };
    await assert.rejects(launch(["onboard"], options), /gateway status/);
    assert.ok(!calls.some(line => /gateway install|gateway start|openwaifu pair/.test(line)));
  }
});

test("interactive pairing selects a configured ID and cancellation never issues a code", async () => {
  for (const answer of ["", "2"]) {
    const { options, calls } = scenario({ plugin: true, answers: [answer] });
    const invoke = options.run;
    options.run = (args, ...rest) => args[0] === "agents"
      ? JSON.stringify([{ id: "main", isDefault: true }, { id: "small" }]) : invoke(args, ...rest);
    await launch(["pair", "--no-open"], options);
    assert.deepEqual(calls.filter(line => line.startsWith("openwaifu pair")),
      answer ? ["openwaifu pair --no-open --agent small"] : []);
  }
});

test("configure offers numbered subscription choices, honors declined changes and can pair", async () => {
  const { options, logs, calls } = scenario({ plugin: true, answers: ["1", "n", "y"] });
  const invoke = options.run;
  options.run = (args, ...rest) => {
    if (args.includes("--probe")) return JSON.stringify({ agentId: "alice", auth: { probes: { results: [{
      profileId: "openai:personal", source: "profile", mode: "oauth", provider: "openai", model: "openai/gpt-6-astra", status: "ok",
    }] } } });
    return invoke(args, ...rest);
  };
  await launch(["configure"], options);
  assert.match(logs.join(" "), /1\. Sign in with ChatGPT[\s\S]+10\. Diagnostics/);
  assert.equal(calls.at(-1), "openwaifu pair");
  assert.ok(!calls.includes("backup"));
});

test("heartbeat menu accepts numbers and booleans, and Enter cancels without making changes", async () => {
  const { options, calls, logs } = scenario({ answers: ["8", "invalid", "2", "8", "on", "8", "", "0"] });
  const original = options.run;
  const changes = [];
  let heartbeat = null;
  options.run = (args, ...rest) => {
    if (args[0] === "openwaifu" && args[1] === "doctor") return JSON.stringify({ host: "ready", streaming: true, mode: "simple", heartbeat });
    if (args[1] === "patch") {
      heartbeat = JSON.parse(rest[1]).plugins.entries.openwaifu.config.heartbeat;
      return;
    }
    if (args[2] === "plugins.entries.openwaifu.config.heartbeat") return JSON.stringify(heartbeat);
    if (args[0] !== "system") return original(args, ...rest);
    changes.push(args[2]);
    return JSON.stringify({ ok: true, enabled: args[2] === "enable" });
  };
  await launch(["configure"], options);
  assert.match(logs.join(" "), /8\. Heartbeat/);
  assert.deepEqual(changes, ["disable", "enable"]);
  const menus = logs.filter(line => line.includes("8. Heartbeat"));
  assert.deepEqual(menus.map(line => line.match(/8\. Heartbeat +· ([^\n]+)/)[1]), ["OpenClaw default", "off", "on", "on"]);
  assert.equal(calls.filter(line => line === "backup").length, 1);
});

test("menu refreshes settings, splits streaming and spoken progress, and routes 9 and 10", async () => {
  const answers = ["5", "3", "y", "6", "3", "y", "7", "false", "y", "9", "10", "0"];
  const { options, logs } = scenario({ answers, plugin: true });
  const original = options.run;
  const settings = { streaming: "off", spokenProgress: true };
  let search, diagnostics = 0;
  options.run = (args, ...rest) => {
    const cmd = args.slice(0, 2).join(" ");
    if (cmd === "openwaifu doctor") return JSON.stringify({ host: "ready", streaming: true,
      agentId: "alice", mode: settings.streaming, spokenProgress: settings.spokenProgress, heartbeat: null });
    if (cmd === "config get" && args[2] === "tools.web.search") return JSON.stringify(search ?? {});
    if (cmd === "config get" && args[2].startsWith("mcp.")) throw Object.assign(Error(), { code: "CONFIG_UNSET" });
    if (cmd === "config patch") {
      const patch = JSON.parse(rest[1]);
      if (patch.tools) search = patch.tools.web.search;
      else Object.assign(settings, patch.plugins.entries.openwaifu.config);
      return;
    }
    if (cmd === "gateway call" && args[2] !== "channels.status") {
      diagnostics++;
      return JSON.stringify({ agentId: "alice", model: { provider: "xai", id: "grok" }, route: { kind: "managed", provider: "grok" } });
    }
    return original(args, ...rest);
  };
  await launch(["configure"], options);
  const menus = logs.filter(line => line.includes("5. Web search"));
  assert.match(menus[0], /7\. Spoken progress +· on \(inactive\)/);
  assert.match(menus[1], /5\. Web search +· grok/);
  assert.match(menus[2], /6\. Streaming +· full/);
  assert.match(menus[3], /7\. Spoken progress +· off/);
  assert.ok(logs.includes("Gateway ready. OpenWaifu channel running."));
  assert.equal(diagnostics, 1);
  assert.deepEqual(answers, []);
});

function pairingScenario(t, answers, roster = [{ id: "main", isDefault: true }]) {
  const stateDir = mkdtempSync(join(tmpdir(), "ow pair "));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const { options, calls, logs } = scenario({ plugin: true, answers });
  const invoke = options.run;
  options.run = (args, ...rest) => {
    if (args[0] === "agents" && args[1] === "list") return JSON.stringify(roster);
    if (args[0] === "openwaifu" && args[1] === "doctor") return JSON.stringify({ stateDir });
    if (args[0] === "agents" && args[1] === "add") {
      const id = args[2];
      assert.deepEqual(args, ["agents", "add", id, "--non-interactive", "--workspace", join(stateDir, "workspace-" + id), "--json"]);
      calls.push("add " + id);
      roster.push({ id });
      return JSON.stringify({ agentId: id });
    }
    return invoke(args, ...rest);
  };
  return { options, calls, logs, stateDir };
}

test("pair creates a blank agent once after confirmation, then reuses the existing agent", async t => {
  const { options, calls } = pairingScenario(t, ["yes"]);
  await launch(["pair", "alice", "--no-open"], options);
  await launch(["pair", "alice"], options);
  assert.deepEqual(calls.filter(x => /^(add |backup|openwaifu pair)/.test(x)), [
    "backup", "add alice", "openwaifu pair --agent alice --no-open", "openwaifu pair --agent alice",
  ]);
});

test("numbered creation works with empty, single and multiple agent lists", async t => {
  for (const roster of [[], [{ id: "main" }], [{ id: "main" }, { id: "alice" }]]) {
    const index = String(roster.length + 1);
    const { options, calls, logs } = pairingScenario(t, [index, "bob", ""], roster);
    await launch(["pair"], options);
    assert(logs.some(line => line.includes(index + ". Create a new agent")));
    assert.equal(calls.at(-1), "openwaifu pair --agent bob");
    assert(calls.includes("add bob"));
  }
});

test("decline, cancel, invalid ID and prior state never write or issue a QR", async t => {
  for (const answers of [["0"], ["2", ""], ["2", "new", "n"], ["2", "../bad"], ["2", "aux"], ["2", "old", "yes"]]) {
    const { options, calls, stateDir } = pairingScenario(t, [...answers]);
    writeFileSync(join(stateDir, "workspace-old"), "keep");
    const pair = launch(["pair"], options);
    if (answers[1] === "old") await assert.rejects(pair, /Prior state exists/);
    else if (answers[1] === "../bad" || answers[1] === "aux") await assert.rejects(pair, /Invalid|different/);
    else await pair;
    assert(!calls.some(x => /^(backup|add |openwaifu pair)/.test(x)));
  }
});

test("a failed or unverified agent addition never issues a QR", async t => {
  for (const output of [null, "{}", '{"agentId":"new"}']) {
    const { options, calls } = pairingScenario(t, ["y"]);
    const invoke = options.run;
    options.run = (args, ...rest) => {
      if (args[0] !== "agents" || args[1] !== "add") return invoke(args, ...rest);
      if (!output) throw Error("already exists");
      return output;
    };
    await assert.rejects(launch(["pair", "new"], options), /already exists|Could not confirm/);
    assert(!calls.some(x => x.startsWith("openwaifu pair")));
  }
});

test("removed agents cannot inherit old phones or pending codes on the shared endpoint", async t => {
  for (const file of ["pending.json", join("phones", "ab".repeat(32))]) {
    const { options, calls, stateDir } = pairingScenario(t, ["y"]);
    mkdirSync(join(stateDir, "openwaifu", "phones"), { recursive: true });
    writeFileSync(join(stateDir, "openwaifu", file), JSON.stringify({ agentId: "former" }));
    await assert.rejects(launch(["pair", "former"], options), /previous phone pairing/);
    assert(!calls.includes("backup"));
  }
});

test("a menu confirmation rechecks the selection after user input", async () => {
  const { options, calls } = scenario({ plugin: true, answers: ["1", "y"] });
  const { ask, run } = options;
  let changed = false;
  options.ask = prompt => {
    const answer = ask(prompt);
    if (answer === "y") changed = true;
    return answer;
  };
  options.run = (args, ...rest) => {
    if (args.includes("--probe")) return JSON.stringify({ agentId: "alice", auth: { probes: { results: [{
      profileId: "openai:personal", source: "profile", mode: "oauth", provider: "openai", model: "openai/gpt-6-astra", status: "ok",
    }] } } });
    if (changed && args[0] === "agents") return JSON.stringify([{ id: "bob", isDefault: true }]);
    return run(args, ...rest);
  };
  await assert.rejects(launch(["configure"], options), /default agent or model changed/);
  assert.ok(!calls.includes("backup"));
});

test("cache captured flag help only within the same launch", () => {
  let requests = 0;
  const run = () => ++requests;
  for (let i = 0; i < 2; i++) {
    const invoke = guardedRunner(run);
    const flags = ["models", "status", "--help"];
    assert.equal(invoke(flags, true), invoke(flags, true));
    assert.notEqual(invoke(flags, true), invoke(["models", "auth", "login", "--help"], true));
    assert.notEqual(invoke(["agents", "list", "--json"], true), invoke(["agents", "list", "--json"], true));
  }
  assert.equal(requests, 8);
});
