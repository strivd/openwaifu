import assert from "node:assert/strict";
import test from "node:test";
import hosted from "../../relay/hosted.json" with { type: "json" };
import { launch } from "../launcher/openwaifu.mjs";
import { hostTarget, targets } from "../native.mjs";
import { checkBinary } from "../scripts/pack.mjs";

const list = ["plugins", "list", "--json"];
const install = ["plugins", "install", "npm:@strivd/openwaifu"];
const relayRead = ["config", "get", "plugins.entries.openwaifu", "--json"];
const relayWrite = ["config", "patch", "--stdin"];
const pre = [["gateway", "status", "--timeout", "3000", "--json"], ["config", "get", "gateway.mode", "--json"], ["gateway", "restart", "--help"]];
const channel = ["gateway", "call", "channels.status", "--timeout", "4000", "--json"];
const restart = [["gateway", "restart", "--safe", "--json"], ["gateway", "call", "status", "--timeout", "4000", "--json"], channel];
const doctor = ["openwaifu", "doctor"];
const enabled = { id: "openwaifu", enabled: true };

function fixture(plugin, npx = false) {
  const calls = [], output = [];
  const options = {
    npx, ask: null, pause: async () => {}, backup() {}, detectClaw: () => "OpenClaw", state: () => true,
    log: text => output.push(text),
    persist: () => calls.push(["persist"]),
    setupOpenClaw: () => calls.push(["setupOpenClaw"]),
    run(args, capture) {
      calls.push(args);
      if (args[0] === "agents" && capture) return JSON.stringify([{ id: "main", isDefault: true }]);
      if (args[0] === "openwaifu" && args[1] === "doctor" && capture)
        return JSON.stringify({ host: "ready", agentId: "main", streaming: true, mode: "simple" });
      if (args[2] === "plugins.entries.openwaifu") return '{"enabled":true}';
      if (args[2] === "gateway.mode") return '"local"';
      if (args[1] === "status") return '{"rpc":{"ok":true}}';
      if (args[1] === "restart") return args.includes("--help") ? "--safe" : '{"ok":true,"restart":{"pid":11}}';
      if (args[2] === "status") return '{"pid":12}';
      if (args[2] === "channels.status") return '{"channels":{"openwaifu":{"running":true}},"channelAccounts":{"openwaifu":[{"accountId":"default","running":true}]}}';
      if (args[0] === "gateway" && capture)
        return JSON.stringify({ agentId: "main", model: {}, route: { kind: "unavailable" } });
      if (capture) return JSON.stringify({ plugins: plugin ? [plugin] : [] });
      if (args[0] === "plugins" && args[1] === "install") plugin = enabled;
    },
  };
  return { calls, output, options };
}

test("npx install persists the launcher, registers once and never pairs", async () => {
  const { calls, output, options } = fixture(null, true);
  await launch(["install"], options);
  await launch(["install"], options);
  assert.deepEqual(calls, [["persist"], list, ...pre, install, list, relayRead, relayWrite, doctor, ...restart, ["persist"], list, doctor]);
  assert.match(output.join(" "), /openwaifu pair alice/);
});

test("a new Gateway uses the official relay once across agents, without a relay prompt", async () => {
  const { options, output } = fixture();
  const writes = [];
  const ctx = { ...options, run(args, capture, input) {
    if (args.join(" ") === relayRead.join(" ")) return '{"enabled":true,"config":{"streaming":"off"}}';
    if (args.join(" ") === relayWrite.join(" ")) writes.push(JSON.parse(input));
    return options.run(args, capture, input);
  } };
  await launch(["pair", "alice"], ctx);
  await launch(["pair", "bob"], ctx);
  await launch(["install"], ctx);
  assert.deepEqual(writes, [{ plugins: { entries: { openwaifu: { config: { pushRelay: hosted.origin } } } } }]);
  assert.ok(output.some(line => line.includes(hosted.origin)));
});

test("relay setup preserves explicit settings and never overwrites unreadable config", async () => {
  for (const value of ["https://custom.example", "", null, "unreadable"]) {
    const { options, calls } = fixture();
    const warnings = [];
    await launch(["install"], { ...options, warn: line => warnings.push(line), run(args, ...rest) {
      if (args.join(" ") === relayRead.join(" ")) {
        if (value === "unreadable") throw Error("private value");
        return JSON.stringify({ config: { pushRelay: value } });
      }
      return options.run(args, ...rest);
    } });
    assert.ok(!calls.some(args => args[1] === "patch"));
    assert.ok(calls.some(args => args.join(" ") === doctor.join(" ")));
    assert.doesNotMatch(warnings.join(" "), /private value/);
    assert.equal(warnings.some(line => line.includes("Could not configure")), value === "unreadable");
  }
});

test("an unset plugin entry gets the default and a failed write never claims success", async () => {
  const { options, output, calls } = fixture();
  const warnings = [];
  let writes = 0;
  await launch(["install"], { ...options, warn: line => warnings.push(line), run(args, ...rest) {
    if (args.join(" ") === relayRead.join(" ")) throw Object.assign(Error(), { code: "CONFIG_UNSET" });
    if (args.join(" ") === relayWrite.join(" ")) {
      writes++;
      throw Error("private config data");
    }
    return options.run(args, ...rest);
  } });
  assert.equal(writes, 1);
  assert.match(warnings.join(" "), /Could not configure remote notifications/);
  assert.doesNotMatch(warnings.join(" "), /private config data/);
  assert.ok(!output.some(line => line.includes(hosted.origin)));
  assert.ok(calls.some(args => args.join(" ") === doctor.join(" ")));
});

test("npx only accepts install and help; every help form is side-effect free", () => {
  const { calls, output, options } = fixture(null, true);
  for (const args of [[], ["help"], ["--help"], ["-h"]]) launch(args, options);
  assert.equal(output.length, 4);
  assert.equal(new Set(output).size, 1);
  assert.match(output[0], /npx openwaifu install/);
  for (const args of [["pair"], ["pair", "alice"], ["pair", "agent=alice"], ["revoke"], ["onboard"],
    ["--agent", "alice"], ["--install"], ["install", "--agent", "alice"],
    ["oauth", "grok"], ["install", "openclaw"], ["install", "--force"], ["devices"], ["help", "unknown"]])
    assert.throws(() => launch(args, options), /Usage: npx openwaifu install/);
  assert.deepEqual(calls, []);
});

test("install openclaw initializes and checks main without login, pairing or a second wizard", () => {
  const { calls, output, options } = fixture();
  launch(["install", "openclaw"], { ...options, detectClaw: () => calls.length ? "OpenClaw" : null, state: () => false });
  assert.deepEqual(calls, [["setupOpenClaw"], ["setup", "--baseline"], ["agents", "list", "--json"]]);
  assert.match(output.join(" "), /main agent is ready.*oauth chatgpt.*oauth grok.*openwaifu pair/);
  const failed = fixture();
  assert.throws(() => launch(["install", "openclaw"], {
    ...failed.options, detectClaw: () => null, state: () => false, setupOpenClaw() { throw Error("download failed"); },
  }), /download failed/);
  assert.deepEqual(failed.calls, []);
  assert.doesNotMatch(failed.output.join(" "), /openwaifu pair/);
});

test("global install only registers the plugin and the first setup command can register it too", async () => {
  const { calls, options } = fixture();
  await launch(["install"], options);
  assert.deepEqual(calls, [list, ...pre, install, list, relayRead, relayWrite, doctor, ...restart]);
  for (const args of [["pair", "--agent", "alice"]]) {
    const first = fixture();
    await launch(args, first.options);
    assert.deepEqual(first.calls, [list, ...pre, install, list, relayRead, relayWrite, ...restart, ["openwaifu", ...args]]);
  }
});

test("pair forwards positional IDs and legacy forms as the same OpenClaw option", () => {
  for (const args of [["alice"], ["agent=alice"], ["--agent=alice"], ["--agent", "alice"]]) {
    const { calls, options } = fixture(enabled);
    launch(["pair", ...args, "--no-open"], options);
    assert.deepEqual(calls, [list, channel, ["openwaifu", "pair", "--agent", "alice", "--no-open"]]);
  }
  const { calls, options } = fixture(enabled);
  launch(["pair", "--json", "main"], options);
  assert.deepEqual(calls, [list, channel, ["openwaifu", "pair", "--json", "--agent", "main"]]);
});

test("standalone help, pairing flags and device commands reach only the intended action", () => {
  const { calls, options, output } = fixture(enabled);
  for (const flag of ["help", "--help", "-h"]) launch([flag], options);
  assert.deepEqual(calls, []);
  assert.equal(new Set(output).size, 1);
  assert.match(output.join(" "), /openwaifu pair \[agent-id\]/);
  assert.match(output.join(" "), /openwaifu revoke \[phone-target\]/);
  assert.match(output.join(" "), /openwaifu oauth chatgpt/);
  assert.match(output.join(" "), /openwaifu oauth grok/);
  const target = "alice/" + "ab".repeat(32);
  launch([], options);
  launch(["--agent=work-2"], options);
  launch(["pair", "--no-open", "--agent", "alice"], options);
  launch(["pair", "--open"], options);
  launch(["pair", "--agent=alice", "--json"], options);
  launch(["devices"], options);
  launch(["devices", "--sessions"], options);
  launch(["revoke"], options);
  launch(["revoke", target], options);
  assert.deepEqual(calls, [
    list, channel, ["openwaifu", "pair"],
    list, channel, ["openwaifu", "pair", "--agent", "work-2"],
    list, channel, ["openwaifu", "pair", "--no-open", "--agent", "alice"],
    list, channel, ["openwaifu", "pair", "--open"],
    list, channel, ["openwaifu", "pair", "--agent", "alice", "--json"],
    ["openwaifu", "devices"], ["openwaifu", "devices", "--sessions"],
    ["openwaifu", "revoke"], ["openwaifu", "revoke", target],
  ]);
});

test("malformed options cannot install a plugin, pair, or execute arbitrary commands", () => {
  const { calls, options } = fixture();
  for (const args of [["--agent"], ["--agent="], ["--agent", "a&dir"], ["--agent", "../a"],
    ["--agent", "a", "--force"], ["--force"], ["--agent", "a".repeat(65)], ["install", "--agent", "a"],
    ["pair", "--agent=a", "--agent", "b"], ["pair", "--open", "--no-open"], ["devices", "&dir"],
    ["pair", "alice", "bob"], ["pair", "alice", "--agent=bob"], ["pair", "agent=alice", "bob"],
    ["pair", "../a"], ["pair", "a&dir"], ["pair", ""], ["alice"], ["pair", "A"], ["pair", "a".repeat(65)],
    ["pair", "agent="], ["pair", "agent=alice&dir"], ["pair", "agent=a=b"], ["pair", "agent=../a"],
    ["pair", "agent=alice", "--agent", "bob"], ["pair", "--agent=bob", "agent=alice"],
    ["agent=alice"], ["onboard", "agent=alice"], ["pair", "json=true"],
    ["install", "openclaw", "--force"], ["install", "openclaw&dir"], ["install", "https://example.org"],
    ["oauth"], ["oauth", "chatgpt&dir"], ["oauth", "--provider", "grok"], ["oauth", "constructor"],
    ["oauth", "grok", "--force"], ["oauth", "chatgpt", "--set-default", "--set-default"],
    ["onboard", "--force"], ["revoke", "alice"], ["revoke", ""], ["revoke", "aa".repeat(32) + "&dir"]])
    assert.throws(() => launch(args, options), /Usage/);
  assert.deepEqual(calls, []);
});

test("a failed, disabled or unconfirmed installation never reports success or pairs", () => {
  for (const status of ["disabled", "error"]) {
    const blocked = fixture({ id: "openwaifu", status });
    assert.throws(() => launch(["pair"], blocked.options), /inspect/);
    assert.deepEqual(blocked.calls, [list]);
  }
  const { calls, options, output } = fixture();
  assert.throws(() => launch(["install"], { ...options, npx: true, persist() { throw Error("PATH"); } }), /PATH/);
  assert.deepEqual(calls, []);
  assert.throws(() => launch(["install"], { ...options, run: () => "invalid JSON" }), SyntaxError);
  assert.throws(() => launch(["install"], { ...options, run: args => args[1] === "list" ? '{"plugins":[]}' : options.run(args, true) }), /did not register/);
  assert.throws(() => launch(["pair"], { ...options, run(args) {
    if (args[1] === "list") return '{"plugins":[]}';
    if (args[0] !== "plugins") return options.run(args, true);
    assert.deepEqual(args, install);
    throw Error("declined");
  } }), /declined/);
  assert.deepEqual(output, []);
});

test("six OS and CPU pairs each resolve to exactly one matching host", () => {
  assert.equal(targets.length, 6);
  for (const os of ["darwin", "linux", "win32"]) {
    for (const cpu of ["arm64", "x64"]) {
      const id = os + "-" + cpu;
      assert.equal(hostTarget(id).name, "@strivd/openwaifu-host-" + id);
      assert.equal(hostTarget(id).executable, "openwaifu-host" + (os === "win32" ? ".exe" : ""));
    }
  }
  assert.throws(() => hostTarget("linux-ia32"), /Unsupported/);
  const elf = Buffer.alloc(64);
  elf.write("7f454c460201", "hex");
  elf.writeUInt16LE(183, 18);
  checkBinary(elf, hostTarget("linux-arm64"));
  for (const target of targets.filter(t => t.id !== "linux-arm64"))
    assert.throws(() => checkBinary(elf, target), /Expected/);
  const pe = Buffer.alloc(128);
  pe.write("MZ");
  pe.writeUInt32LE(64, 0x3c);
  pe.writeUInt32LE(0x4550, 64);
  pe.writeUInt16LE(0x8664, 68);
  checkBinary(pe, hostTarget("win32-x64"));
  pe.write("libunwind.dll\0", 72);
  assert.throws(() => checkBinary(pe, hostTarget("win32-x64")), /statically/);
});

test("topic help never installs, signs in, revokes or pairs", () => {
  for (const npx of [true, false]) {
    const { options, calls, output } = fixture(null, npx);
    for (const topic of ["install", "oauth", "onboard", "doctor", "configure", "pair", "devices", "revoke"]) {
      for (const args of [["help", topic], [topic, "-h"], [topic, "--help"]]) {
        launch(args, options);
        assert.match(output.at(-1), new RegExp("openwaifu " + topic));
      }
    }
    assert.deepEqual(calls, []);
  }
});

test("a named profile reaches every step, including registration and setup", async () => {
  const { calls, options, output } = fixture();
  const warnings = [];
  options.warn = text => warnings.push(text);
  const id = "11".repeat(32);
  const invoke = options.run;
  options.run = (args, capture) => {
    assert.deepEqual(args.slice(0, 2), ["--profile", "work-2"]);
    return invoke(args.slice(2), capture);
  };
  for (const args of [["install"], ["install", "openclaw"], ["pair", "alice"], ["devices"],
    ["revoke", id], ["doctor"]])
    await launch(["--profile=work-2", ...args], options);
  assert.ok(warnings.every(line => line.includes("work-2")));
  assert.match(output.join(" "), /openwaifu --profile work-2 pair/);
  assert.deepEqual(calls.filter(a => a[0] === "openwaifu"), [
    doctor, ["openwaifu", "pair", "--agent", "alice"], ["openwaifu", "devices"],
    ["openwaifu", "revoke", id], [...doctor, "--json"],
  ]);
  const bad = fixture();
  for (const args of [["--profile"], ["--profile="], ["--profile", "../x", "install"],
    ["--profile", "a", "pair", "--profile=b"], ["onboard", "--", "--profile", "other"]])
    assert.throws(() => launch(args, bad.options), /profile/);
  assert.deepEqual(bad.calls, []);
});

test("wizard passthrough is blocked and missing JSON installs cannot pollute stdout", () => {
  const { calls, options, output } = fixture();
  assert.throws(() => launch(["onboard", "--", "--reset"], options), /Usage/);
  assert.throws(() => launch(["pair", "--json"], options), /openwaifu install/);
  assert.deepEqual(calls, [list]);
  assert.deepEqual(output, []);
});

test("install warns about an older plugin and only announces readiness after doctor succeeds", () => {
  const { options, output } = fixture({ ...enabled, version: "0.1.1" });
  const warnings = [];
  const run = options.run;
  assert.throws(() => launch(["install"], { ...options, warn: s => warnings.push(s), run(args, capture) {
    if (args[1] === "doctor") throw Error("native host missing");
    return run(args, capture);
  } }), /native host missing/);
  assert.match(warnings.join(" "), /0\.1\.1.*openwaifu update/);
  assert.deepEqual(output, []);
});

test("tracked update restarts once only after a version change and waits for the new process and channel", async () => {
  for (const changed of [true, false]) {
    const { options, calls } = fixture();
    let updated = false, polls = 0, channels = 0, backups = 0;
    const invoke = options.run;
    await launch(["update"], { ...options, warn() {}, backup() { backups++; }, run(args, ...rest) {
      const result = invoke(args, ...rest);
      if (args[1] === "list") return JSON.stringify({ plugins: [{ ...enabled, version: updated && changed ? "0.2.0" : "0.1.1" }] });
      if (args[1] === "update") updated = true;
      if (args[2] === "status" && ++polls === 1) return '{"pid":11}';
      if (args[2] === "channels.status" && ++channels === 1) return '{}';
      return result;
    } });
    assert.equal(backups, 1);
    assert.equal(calls.filter(a => a.includes("--safe")).length, Number(changed));
    assert.equal(channels, changed ? 2 : 0);
    assert.ok(calls.some(a => a.join(" ") === "plugins update openwaifu"));
  }
});

test("no activation on unsupported flags, remote endpoints, mismatched profiles or a stopped service", async () => {
  for (const kind of ["flags", "remote", "profile", "stopped"]) {
    const { options, calls } = fixture();
    const invoke = options.run;
    const install = () => launch(["install"], { ...options, run(args, ...rest) {
      if (kind === "flags" && args.includes("--help")) return "--force";
      if (kind === "remote" && args[2] === "gateway.mode") return '"remote"';
      if (kind === "profile" && args[1] === "status") return '{"rpc":{"ok":true},"config":{"cli":{"path":"A"},"daemon":{"path":"B"}}}';
      if (kind === "stopped" && args[1] === "status") return '{"rpc":{"ok":false},"service":{"loaded":true}}';
      return invoke(args, ...rest);
    } });
    if (kind === "stopped") await install();
    else assert.throws(install, /Gateway/);
    assert.equal(calls.some(a => a[1] === "install"), kind === "stopped");
    assert.ok(!calls.some(a => a.includes("--safe") || a.includes("--force") || a.includes("start")));
  }
});

test("failed restart, stale process, missing channel and failed account never issue a QR", async () => {
  for (const kind of ["restart", "stale", "channel", "account"]) {
    const { options, calls } = fixture();
    const invoke = options.run;
    await assert.rejects(launch(["pair"], { ...options, run(args, ...rest) {
      if (args.includes("--safe") && kind === "restart") return '{"ok":false}';
      if (args[2] === "status" && kind === "stale") return '{"pid":11}';
      if (args[2] === "channels.status") return JSON.stringify({ channels: { openwaifu: { running: kind !== "channel" } },
        channelAccounts: { openwaifu: [{ accountId: "default", running: kind !== "account" }] } });
      return invoke(args, ...rest);
    } }), /restart/);
    assert.ok(!calls.some(a => a.includes("pair")));
  }
});

test("verify the newly installed binary before writing baseline state", () => {
  const { options, calls } = fixture();
  assert.throws(() => launch(["install", "openclaw"], { ...options, detectClaw: () => null, state: () => false }), /still missing/);
  assert.deepEqual(calls, [["setupOpenClaw"]]);
});
