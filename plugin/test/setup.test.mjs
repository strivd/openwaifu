import assert from "node:assert/strict";
import test from "node:test";
import { launch } from "../launcher/openwaifu.mjs";
import { initializeMain } from "../launcher/setup.mjs";

test("baseline never adds an agent to a custom roster", () => {
  const calls = [];
  assert.throws(() => initializeMain(args => {
    calls.push(args);
    return JSON.stringify([{ id: "alice", isDefault: true }]);
  }), /did not create main/);
  assert.deepEqual(calls, [["setup", "--baseline"], ["agents", "list", "--json"]]);
});

const login = "models auth login";
const probe = "models status";
const profile = { provider: "openai", type: "oauth", id: "openai:user+test@example.org", expiresAt: "new" };
const receipt = { source: "profile", mode: "oauth", provider: "openai", model: "openai/gpt-6-astra",
  status: "ok", profileId: profile.id };
const report = (result = receipt, agentId = "main") => ({ agentId, auth: { probes: { results: [result] } } });
const modelPath = "agents.defaults.models[openai/gpt-6-astra]";
const prepare = ["config", "set", modelPath + ".agentRuntime.id", "openclaw"];

function fixture({ before = [], after = [profile], result = report(), agent = "main", model, gateway,
  fail, incompatible, changedAgent = false, modelConfig } = {}) {
  const calls = [], output = [];
  let signedIn = false, applied, order = null;
  const writes = [], patches = [];
  const options = {
    npx: false, backup() {}, log: line => output.push(line),
    run(args, capture = false, input) {
      const key = args.slice(0, 2).join(" ") === probe ? probe : args.slice(0, 3).join(" ");
      if (args.at(-1) === "--help") {
        assert.equal(capture, true);
        return incompatible === key ? "unknown flags" : "--agent --provider --method --probe --probe-profile --probe-provider --json";
      }
      calls.push(args);
      if (key === fail) throw Error("OpenClaw command failed");
      if (key === "models auth order") {
        const provider = args[7];
        if (args[3] === "get") return JSON.stringify({ agentId: agent, provider, order });
        order = args[3] === "clear" ? null : args.slice(8);
        return;
      }
      if (key === "config patch --stdin") {
        assert.equal(capture, true);
        if (args.includes("--dry-run")) return;
        patches.push(JSON.parse(input));
        applied = patches.at(-1).agents;
        model = applied.defaults.model.primary;
        writes.push(model);
        return;
      }
      if (args.at(-1) === "--json") {
        assert.equal(capture, true);
        if (key === "agents list --json")
          return JSON.stringify([{ id: agent, isDefault: !(signedIn && changedAgent), model }]);
        if (key === "config get agents")
          return JSON.stringify(applied ?? { defaults: { models: { "openai/gpt-6-astra": modelConfig } } });
        if (key === "models auth list") return JSON.stringify({
          agentId: agent, provider: args[args.indexOf("--provider") + 1], profiles: signedIn ? after : before,
        });
        if (key === probe) {
          if (gateway) throw Object.assign(Error("Gateway owns state"), { code: "GATEWAY_OWNS_STATE" });
          return typeof result === "string" ? result : JSON.stringify(result);
        }
        if (key === "gateway call models.probe") {
          assert.deepEqual(JSON.parse(args[4]), { agentId: agent, provider: "openai", profileId: profile.id });
          return JSON.stringify(gateway);
        }
      }
      assert.equal(capture, false);
      if (key === login) signedIn = true;
      else if (args[0] === "config" && args[1] === "set") {
        assert.deepEqual(args, prepare);
        modelConfig = { ...modelConfig, agentRuntime: { id: "openclaw" } };
      } else if (args[1] === "unset") {
        if (args[2] === modelPath) modelConfig = undefined;
        else {
          assert.equal(args[2], modelPath + ".agentRuntime");
          delete modelConfig.agentRuntime;
        }
      } else assert.equal(args.slice(0, 2).join(" "), "models set");
    },
  };

  return { calls, output, patches, writes: () => writes, config: () => modelConfig, run: (...args) => launch(["oauth", ...args], options) };
}

for (const alias of ["chatgpt", "openai", "grok", "xai"]) {
  test(alias + " signs in interactively and verifies the exact account before selecting a default", () => {
    const grok = ["grok", "xai"].includes(alias);
    const provider = grok ? "xai" : "openai";
    const model = grok ? "grok-4.7" : "gpt-6-astra";
    const id = grok ? "xai:personal" : profile.id;
    const f = fixture({ after: [{ ...profile, provider, id }], result: report({ ...receipt, provider, model: provider + "/" + model, profileId: id }) });
    f.run(alias);
    const target = ["--agent", "main", "--provider", provider];
    const list = ["models", "auth", "list", ...target, "--json"];
    const ref = provider + "/" + model;
    const setup = grok ? [] : [["config", "get", "agents", "--json"], prepare];
    assert.deepEqual(f.calls.slice(1, 5 + setup.length), [list, ...setup,
      ["models", "auth", "login", ...target, "--method", "oauth"], list,
      ["models", "status", "--agent", "main", "--probe", "--probe-provider", provider, "--probe-profile", id, "--json"]]);
    assert.deepEqual(f.writes(), [ref]);
    assert.equal(f.patches[0].agents.defaults.models[ref].streaming, undefined);
    assert.equal(f.patches[0].plugins, undefined);
    f.run(alias, "--set-default");
    assert.equal(f.patches[1].agents.defaults.models[ref].streaming, true);
    assert.equal(f.patches[1].plugins.entries.openwaifu.config.streaming, "full");
    assert.deepEqual(f.config(), grok ? undefined : { agentRuntime: { id: "openclaw" } });
    assert.match(f.output.join("\n"), /verified with/);
    assert.ok(!f.output.join(" ").includes(id));
  });
}

test("ChatGPT respects an active model or explicit runtime and restores settings on failed login", () => {
  for (const opts of [{ model: "openai/gpt-6-astra" }, { modelConfig: { agentRuntime: { id: "codex" } } }]) {
    const f = fixture(opts);
    f.run("chatgpt");
    assert.ok(!f.calls.some(args => args[0] === "config" && args[1] === "set"));
  }
  const failed = fixture({ modelConfig: { alias: "personal" }, fail: login });
  assert.throws(() => failed.run("chatgpt"), /command failed/);
  assert.deepEqual(failed.config(), { alias: "personal" });
});

test("a refreshed OAuth account is selected among other sign-ins and the current model is preserved", () => {
  const other = { ...profile, id: "openai:other" };
  const f = fixture({ agent: "alice", model: "xai/grok-4.7", before: [other, { ...profile, expiresAt: "old" }],
    after: [other, profile], result: report(receipt, "alice") });
  f.run("chatgpt", "--login");
  const request = f.calls.find(args => args.includes("--probe"));
  assert.equal(request[3], "alice");
  assert.equal(request[8], profile.id);
  assert.deepEqual(f.writes(), []);
  const switcher = fixture({ model: "xai/grok-4.7" });
  switcher.run("chatgpt", "--set-default");
  assert.deepEqual(switcher.writes().at(-1), "openai/gpt-6-astra");
});

test("incompatible commands, cancelled logins and ambiguous profiles never trigger a model call", () => {
  for (const opts of [{ incompatible: login }, { incompatible: probe }, { fail: login }, { after: [] },
    { after: [{ ...profile, type: "api_key" }] }, { after: [{ ...profile, provider: "xai" }] },
    { before: [profile, { ...profile, id: "openai:second" }] }, { after: [profile, { ...profile, id: "openai:other" }] },
    { agent: "evil&dir" }, { after: [{ ...profile, id: "evil&dir" }] }]) {
    const f = fixture(opts);
    assert.throws(() => f.run("openai"));
    assert.ok(!f.calls.some(args => args.includes("--probe")));
    if (opts.incompatible) assert.ok(!f.calls.some(args => args[2] === "login"));
    assert.deepEqual(f.writes(), []);
    assert.equal(f.config(), undefined);
  }
});

test("an unverified response cannot change defaults, expose raw data or report success", () => {
  for (const opts of [{ fail: probe }, { result: "invalid private data" },
    { result: report(receipt, "other") }, { result: { auth: { probes: { results: [receipt, receipt] } } } },
    { result: { ok: true, transport: "local", outputs: [{ text: "OpenWaifu connected" }] } },
    ...[{ status: "auth" }, { source: "env" }, { mode: "api_key" }, { profileId: "openai:other" },
      { provider: "xai" }, { model: "other" }, { profileId: undefined }]
      .map(overrides => ({ result: report({ ...receipt, ...overrides }) }))]) {
    const f = fixture(opts);
    assert.throws(() => f.run("chatgpt", "--set-default"), error =>
      error.message.includes("verification failed") && !error.message.includes("private data"));
    assert.doesNotMatch(f.output.join(" "), /verified with|private data|default model set/);
    assert.deepEqual(f.writes(), []);
    assert.ok(!f.calls.some(args => args[0] === "gateway"));
    assert.equal(f.config(), undefined);
  }
  const f = fixture({ changedAgent: true });
  assert.throws(() => f.run("chatgpt"), /default agent changed/);
  assert.deepEqual(f.writes(), []);
});

test("only a Gateway state lock allows a retry and the exact profile and model must pass", () => {
  const row = { profileId: profile.id, label: "Profile login · " + receipt.model, status: "ok" };
  const gateway = { provider: profile.provider, status: "ok", results: [row] };
  const good = fixture({ gateway });
  good.run("chatgpt");
  assert.deepEqual(good.writes(), [receipt.model]);
  for (const results of [[], [row, row], [{ ...row, status: "auth" }], [{ ...row, label: "other" }],
    [{ ...row, profileId: "openai:another" }]]) {
    const bad = fixture({ gateway: { ...gateway, results } });
    assert.throws(() => bad.run("chatgpt"), /verification failed/);
    assert.deepEqual(bad.writes(), []);
    assert.equal(bad.config(), undefined);
  }
});

test("a single saved OAuth subscription is probed without login or config edits", () => {
  for (const [alias, provider, model] of [["chatgpt", "openai", "openai/gpt-6.1"], ["grok", "xai", "xai/grok-4.6"]]) {
    const saved = { ...profile, provider, id: provider + ":saved" };
    const f = fixture({ model, before: [saved], result: report({ ...receipt, provider, model, profileId: saved.id }) });
    f.run(alias);
    assert.ok(f.calls.some(a => a.includes("--probe") && a.includes(saved.id)));
    assert.ok(!f.calls.some(a => a[2] === "login" || a[0] === "config"));
    assert.deepEqual(f.writes(), []);
  }
});

test("only the verified subscription model can become the default", () => {
  const alternate = "openai/gpt-6.1";
  const f = fixture({ result: report({ ...receipt, model: alternate }) });
  f.run("chatgpt");
  assert.deepEqual(f.writes(), [alternate]);
  assert.equal(f.config(), undefined);
  for (const model of ["openai/gpt-6.1", "xai/grok-4.7", "openai/gpt-6&dir", "openai/gpt-6@other"]) {
    const mismatch = fixture({ model: receipt.model, result: report({ ...receipt, model }) });
    assert.throws(() => mismatch.run("chatgpt", "--set-default"), /verification failed/);
    assert.deepEqual(mismatch.writes(), []);
  }
});

test("explicit reauthentication cannot mistake a cancelled login for a saved account", () => {
  const f = fixture({ before: [profile] });
  assert.throws(() => f.run("chatgpt", "--login"), /one saved OAuth/);
  assert.ok(!f.calls.some(a => a.includes("--probe")));
});

test("a failed default switch restores the previous account preference", () => {
  const calls = [];
  const previous = ["openai:earlier", profile.id];
  let order = previous;
  assert.throws(() => launch(["oauth", "chatgpt", "--set-default"], {
    npx: false, log() {}, backup() {},
    run(args, capture, input) {
      calls.push(args);
      if (args.includes("--help")) return "--agent --probe --probe-provider --probe-profile --json";
      if (args[0] === "agents") return JSON.stringify([{ id: "main", isDefault: true, model: receipt.model }]);
      if (args[2] === "list") return JSON.stringify({ agentId: "main", provider: "openai", profiles: [profile] });
      if (args.includes("--probe")) return JSON.stringify(report());
      if (args[1] === "get") return JSON.stringify({ entries: { main: { model: receipt.model,
        runtime: { type: "acp", acp: { agent: "codex" } }, models: { [receipt.model]: { agentRuntime: { id: "codex" } } } },
        other: { model: "xai/grok-4.7" } } });
      if (args[2] === "order") {
        if (args[3] === "get") return JSON.stringify({ agentId: "main", provider: "openai", order });
        order = args.slice(8);
        return;
      }
      assert.equal(args[1], "patch");
      const { agents } = JSON.parse(input);
      assert.deepEqual(Object.keys(agents.entries), ["main"]);
      assert.deepEqual(agents.entries.main.runtime, { type: "embedded", acp: null });
      assert.equal(agents.entries.main.models[receipt.model].agentRuntime.id, "openclaw");
      if (!args.includes("--dry-run")) {
        assert.deepEqual(order, [profile.id, "openai:earlier"]);
        throw Error("config write rejected");
      }
    },
  }), /config write rejected/);
  assert.deepEqual(order, previous);
  assert.equal(calls.filter(a => a[3] === "set").length, 2);
});

test("an already preferred account needs only the initial and final order reads", () => {
  const f = fixture();
  f.run("chatgpt", "--set-default");
  const start = f.calls.length;
  f.run("chatgpt", "--set-default");
  const second = f.calls.slice(start);
  assert.deepEqual(second.filter(args => args[2] === "order").map(args => args[3]), ["get", "get"]);
  assert.equal(second.filter(args => args.includes("--probe")).length, 1);
  const patch = second.findIndex(args => args[1] === "patch" && !args.includes("--dry-run"));
  assert.ok(patch > 0 && second.slice(patch + 1).some(args => args[2] === "order"));
});
