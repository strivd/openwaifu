import assert from "node:assert/strict";
import test from "node:test";
import { launch } from "../launcher/openwaifu.mjs";

const simple = { host: "ready", mode: "simple", streaming: true, agentId: "alice" };
const status = {
  agentId: "alice", model: { provider: "xai", id: "grok-4.7", runtime: "openclaw" },
  route: { kind: "managed", provider: "grok", testable: true },
  providers: [{ id: "grok", configured: true }], private: "must-not-print",
};
const success = { status: "ok", provider: "grok", content: "must-not-print", latencyMs: 66 };

function fixture({ host = simple, search, saved, plugins = [], route = status, response = success,
  profile, probe, offline = false, fail } = {}) {
  const calls = [], patches = [], output = [];
  const log = text => output.push(text);
  function run(args, capture, input) {
    if (profile) {
      assert.deepEqual(args.slice(0, 2), ["--profile", profile]);
      args = args.slice(2);
    }
    calls.push(args);
    const key = args.slice(0, 2).join(" ");
    if (fail === key) throw Error("OpenClaw failed");
    if (key === "config patch") {
      assert.equal(capture, true);
      assert.deepEqual(args, ["config", "patch", "--stdin"]);
      patches.push(JSON.parse(input));
      return;
    }
    if (key === "plugins install" || key === "mcp add" || key === "mcp configure") return;
    assert.equal(capture, true);
    assert.equal(args.at(-1), "--json");
    if (key === "config get") {
      const value = {
        "tools.web.search": search, "mcp.servers.openwaifu-exa": saved,
        agents: { defaults: { models: { "xai/grok-4.7": { agentRuntime: { id: "openclaw" } } } } },
      }[args[2]];
      if (value === undefined) throw Object.assign(Error("unset"), { code: "CONFIG_UNSET" });
      return JSON.stringify(value);
    }
    if (key === "plugins list") return JSON.stringify({ plugins });
    if (key === "--version --json") return "2026.9.9\n";
    if (key === "openwaifu doctor") return JSON.stringify(host);
    if (key === "models status") {
      assert.equal(args[3], "alice");
      return JSON.stringify({ resolvedDefault: "xai/grok-4.7", auth: { token: "must-not-print" } });
    }
    if (key === "gateway call") {
      if (offline) throw Error("Cannot connect");
      assert.equal(JSON.parse(args[4]).agentId, "alice");
      return JSON.stringify(args[2] === "webSearch.status" ? route : response);
    }
    if (key === "mcp probe") return JSON.stringify(probe);
    throw Error("Unexpected command " + key);
  }
  return { calls, patches, output, invoke: (...args) => launch(profile ? ["--profile", profile, ...args] : args,
    { npx: false, backup() {}, run, warn: log, log }) };
}

test("auto preserves explicit search decisions, including disabled and cached routes", () => {
  for (const search of [{ enabled: false }, { provider: "brave" },
    { openaiCodex: { enabled: false } }, { openaiCodex: { enabled: true, mode: "cached" } }]) {
    const f = fixture({ search });
    f.invoke("configure", "search", "auto");
    assert.deepEqual(f.patches, []);
  }
  const f = fixture({ profile: "work", search: { timeoutSeconds: 37, openaiCodex: { allowedDomains: ["example.org"] } } });
  f.invoke("configure", "search", "auto");
  assert.deepEqual(f.patches, [{ tools: { web: { search: { openaiCodex: { enabled: true, mode: "live" } } } } }]);
  const cached = fixture({ search: { openaiCodex: { mode: "cached" } } });
  cached.invoke("configure", "search", "auto");
  assert.deepEqual(cached.patches[0].tools.web.search, { openaiCodex: { enabled: true, mode: "cached" } });
  const unreadable = fixture({ fail: "config get" });
  assert.throws(() => unreadable.invoke("configure", "search", "auto"), /failed/);
  assert.deepEqual(unreadable.patches, []);
});

test("native unpins a managed provider, Grok chooses it and off preserves preferences", () => {
  const f = fixture();
  for (const choice of ["native", "grok", "off"]) f.invoke("configure", "search", choice);
  assert.deepEqual(f.patches.map(p => p.tools.web.search), [
    { provider: null, enabled: true, openaiCodex: { enabled: true, mode: "live" } },
    { provider: "grok", enabled: true },
    { enabled: false },
  ]);
});

test("only explicitly choosing Parallel Free installs the missing provider and a disabled plugin stays disabled", () => {
  const f = fixture();
  f.invoke("configure", "search", "parallel-free");
  assert.deepEqual(f.calls[2], ["plugins", "install", "@openclaw/parallel-plugin@2026.9.9"]);
  assert.equal(f.patches[0].tools.web.search.provider, "parallel-free");
  const stopped = fixture({ plugins: [{ id: "parallel", enabled: false }] });
  assert.throws(() => stopped.invoke("configure", "search", "parallel-free"), /unavailable/);
  assert.equal(stopped.calls.length, 1);
});

test("Exa uses one MCP tool, keeps other providers, and can be turned off with search", () => {
  const f = fixture();
  f.invoke("configure", "search", "exa");
  const add = f.calls.at(-1);
  const url = add[add.indexOf("--url") + 1];
  assert.deepEqual(add, ["mcp", "add", "openwaifu-exa", "--url", url,
    "--transport", "streamable-http", "--include", "web_search_exa"]);
  assert.equal(new URL(url).protocol, "https:");
  assert.deepEqual(f.patches, []);
  const saved = { url, transport: "streamable-http", toolFilter: { include: ["web_search_exa"] } };
  const active = fixture({ saved, probe: { servers: { "openwaifu-exa": {} }, tools: ["openwaifu-exa__web_search_exa"] } });
  active.invoke("configure", "search", "exa");
  assert.deepEqual(active.patches, []);
  active.invoke("doctor", "--test-exa");
  assert.equal(active.calls.at(-1)[1], "probe");
  active.invoke("configure", "search", "off");
  assert.deepEqual(active.patches, [{ tools: { web: { search: { enabled: false } } },
    mcp: { servers: { "openwaifu-exa": { enabled: false } } } }]);
  const disabled = fixture({ saved: { ...saved, enabled: false } });
  disabled.invoke("configure", "search", "exa");
  assert.deepEqual(disabled.calls.at(-1), ["mcp", "configure", "openwaifu-exa", "--enable", "--probe"]);
  const custom = fixture({ saved: { ...saved, headers: { custom: "must-not-print" } } });
  assert.throws(() => custom.invoke("configure", "search", "exa"), /custom/);
  assert.throws(() => custom.invoke("doctor", "--test-exa"), /configure/);
  custom.invoke("configure", "search", "off");
  assert.equal(custom.patches[0].mcp, undefined);
  assert.doesNotMatch(custom.output.join(" "), /must-not-print/);
  const failed = fixture({ fail: "mcp add" });
  assert.throws(() => failed.invoke("configure", "search", "exa"), /failed/);
  assert.deepEqual(failed.output, []);
});

test("all four modes use one plugin setting and require a capable installed host", () => {
  for (const streaming of ["simple", "full", "smart", "off"]) {
    const f = fixture({ host: { ...simple, mode: streaming === "off" ? "simple" : "off" } });
    f.invoke("configure", "streaming", streaming);
    assert.deepEqual(f.patches, [{ plugins: { entries: { openwaifu: { config: { streaming } } } } }]);
  }
  const old = fixture({ host: { ...simple, streaming: false } });
  assert.throws(() => old.invoke("configure", "streaming", "full"), /update/);
  assert.deepEqual(old.patches, []);
});

test("doctor shows the agent's Gateway route and an explicit test never prints provider data", () => {
  const f = fixture({ profile: "demo" });
  f.invoke("doctor");
  assert.match(f.output.join(" "), /alice.*xai\/grok-4.7.*openclaw.*managed.*grok/);
  assert.equal(f.calls.some(args => args[2] === "webSearch.test"), false);
  f.invoke("doctor", "--test-search");
  assert.deepEqual(JSON.parse(f.calls.at(-1)[4]), { agentId: "alice", query: "OpenClaw" });
  const pinned = fixture({ route: { ...status, testProvider: { id: "grok" } } });
  pinned.invoke("doctor", "--test-search");
  assert.equal(JSON.parse(pinned.calls.at(-1)[4]).providerId, "grok");
  assert.match(f.output.join(" "), /verified.*66 ms/);
  assert.doesNotMatch(f.output.join(" "), /must-not-print/);
  const offline = fixture({ offline: true });
  offline.invoke("doctor");
  assert.match(offline.output.join(" "), /xai\/grok-4.7.*openclaw.*unavailable/);
  assert.throws(() => offline.invoke("doctor", "--test-search"), /Cannot reach/);
  assert.doesNotMatch(offline.output.join(" "), /must-not-print/);
});

test("doctor never tests a different provider, unavailable profile or non-managed route", () => {
  for (const kind of ["unavailable", "native", "external", "disabled"]) {
    const f = fixture({ route: { ...status, route: { kind, provider: "openai" } } });
    assert.throws(() => f.invoke("doctor", "--test-search"), /No testable/);
    assert.equal(f.calls.at(-1)[2], "webSearch.status");
  }
  for (const response of [{ ...success, provider: "another" }, { ...success, status: "error" }, { ...success, content: "" }]) {
    const f = fixture({ response });
    assert.throws(() => f.invoke("doctor", "--test-search"), /did not return/);
    assert.equal(f.calls.filter(args => args[2] === "webSearch.test").length, 1);
    assert.doesNotMatch(f.output.join(" "), /must-not-print/);
  }
});

test("unsupported flags never reach OpenClaw", () => {
  const f = fixture();
  for (const args of [["configure", "search", "constructor"], ["configure", "streaming", "full&dir"],
    ["configure", "anything"], ["configure", "search", "native", "grok"], ["doctor", "--test"],
    ["doctor", "--test-exa", "--test-search"]]) assert.throws(() => f.invoke(...args), /Usage/);
  assert.deepEqual(f.calls, []);
});

test("spoken progress changes independently of streaming and model preferences", () => {
  const f = fixture({ host: { ...simple, spokenProgress: true } });
  f.invoke("configure", "progress", "off");
  assert.deepEqual(f.patches, [{ plugins: { entries: { openwaifu: { config: { spokenProgress: false } } } } }]);
  const muted = fixture({ host: { ...simple, spokenProgress: false } });
  muted.invoke("configure", "progress", "on");
  assert.equal(muted.patches[0].plugins.entries.openwaifu.config.spokenProgress, true);
  assert.throws(() => fixture().invoke("configure", "progress", "on"), /Update/);
  f.invoke("configure", "progress", "false");
  muted.invoke("configure", "progress", "true");
  assert.deepEqual(f.patches[1], f.patches[0]);
  assert.deepEqual(muted.patches[1], muted.patches[0]);
  assert.throws(() => f.invoke("configure", "progress", "enabled"), /Usage/);
});

test("doctor distinguishes plugin streaming support from a model that disables it", () => {
  const f = fixture({ host: { ...simple, mode: "full", effectiveMode: "off" } });
  f.invoke("doctor");
  assert.match(f.output.join(" "), /model disables streaming/);
  assert.deepEqual(f.patches, []);
});

test("heartbeat saves only the selected profile preference, verifies it and reapplies without duplicate writes", () => {
  const patches = [], actions = [], logs = [];
  let saved = null;
  const options = {
    npx: false, backup() {}, warn() {}, log: line => logs.push(line),
    run(args, capture, input) {
      assert.equal(capture, true);
      assert.deepEqual(args.slice(0, 2), ["--profile", "demo"]);
      const cmd = args.slice(2).join(" ");
      if (cmd === "openwaifu doctor --json") return JSON.stringify({ heartbeat: saved });
      if (cmd === "config patch --stdin") {
        const patch = JSON.parse(input);
        saved = patch.plugins.entries.openwaifu.config.heartbeat;
        patches.push(patch);
        return;
      }
      if (cmd === "config get plugins.entries.openwaifu.config.heartbeat --json") return JSON.stringify(saved);
      actions.push(cmd);
      return JSON.stringify({ ok: true, enabled: saved });
    },
  };
  const invoke = (...args) => launch(["--profile", "demo", "configure", "heartbeat", ...args], options);
  for (const value of ["false", "off", "true", "on"]) invoke(value);
  assert.deepEqual(patches, [false, true].map(heartbeat => ({ plugins: { entries: { openwaifu: { config: { heartbeat } } } } })));
  assert.deepEqual(actions, ["disable", "disable", "enable", "enable"].map(action => "system heartbeat " + action + " --json"));
  assert.match(logs[0], /paused/);
  assert.match(logs[2], /enabled/);
  for (const args of [["yes"], ["0"], ["false", "true"], ["true&dir"], ["constructor"]])
    assert.throws(() => invoke(...args), /heartbeat true\|false/);
  assert.equal(actions.length, 4);
});

test("heartbeat distinguishes an offline Gateway from an incompatible plugin or unconfirmed change", () => {
  const invoke = (report, rpc, log = assert.fail) => launch(["configure", "heartbeat", "true"], {
    npx: false, log, run: args => args[0] === "openwaifu" ? JSON.stringify(report) : rpc(),
  });
  assert.throws(() => invoke({}, assert.fail), /Update the OpenWaifu plugin/);
  for (const reply of [{ ok: false }, { ok: true, enabled: false }, { enabled: true }])
    assert.throws(() => invoke({ heartbeat: true }, () => JSON.stringify(reply)), /did not confirm/);
  const logs = [];
  assert.throws(() => invoke({ heartbeat: true }, () => { throw Object.assign(Error(), { code: "NO_HEARTBEAT_JOB" }); }), /no default or migrated/);
  invoke({ heartbeat: true }, () => { throw Object.assign(Error("offline"), { status: 1 }); }, line => logs.push(line));
  assert.match(logs[0], /Live change unconfirmed/);
});

test("a failed reload requires verified saved preferences and warns about restart", () => {
  for (const [section, key, value] of [["progress", "spokenProgress", false], ["streaming", "streaming", "full"], ["heartbeat", "heartbeat", false]]) {
    const output = [];
    let saved;
    const invoke = () => launch(["configure", section, String(value)], {
      npx: false, backup() {},
      log: line => output.push(line),
      run(args) {
        const cmd = args.join(" ");
        if (cmd === "openwaifu doctor --json") return JSON.stringify({ ...simple, spokenProgress: true, heartbeat: true });
        if (cmd === "config patch --stdin") throw Object.assign(Error("patch failed"), { status: 1 });
        if (cmd === "config get plugins.entries.openwaifu.config." + key + " --json") return JSON.stringify(saved);
        if (cmd === "system heartbeat disable --json") return JSON.stringify({ ok: true, enabled: false });
        assert.fail(cmd);
      },
    });
    saved = true;
    assert.throws(invoke, /patch failed/);
    saved = value;
    invoke();
    assert.equal(output.filter(line => line.includes("Restart the Gateway")).length, 1);
  }
});
