// Exercise the exact packed files and npm's own optional dependency resolver.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, toNamespacedPath } from "node:path";
import { pathToFileURL } from "node:url";
import { hostTarget, targets } from "../native.mjs";
import { promisify } from "node:util";
import { archive, withRegistry } from "./registry.mjs";
import { checkBinary } from "../scripts/pack.mjs";

const read = path => JSON.parse(readFileSync(path, "utf8"));
const { name, version } = read("package.json");
const target = hostTarget();
const cwd = mkdtempSync(join(tmpdir(), "ow-packages-"));
try {
  writeFileSync(join(cwd, "package.json"), '{"private":true}');
  await withRegistry(async (registry, downloads) => {
    // Exercise npx resolution before a local installation can satisfy the command.
    const { stdout } = await promisify(execFile)(process.execPath, [process.env.npm_execpath,
      "exec", "--yes", "--registry", registry, "--cache", join(cwd, "exec-cache"),
      "--fetch-retries=0", "--", "openwaifu@" + version, "--help",
    ], { cwd, env: { ...process.env, npm_config_userconfig: join(cwd, ".npmrc"), npm_config_offline: "false" } });
    assert.match(stdout, /Usage: npx openwaifu install/);
    assert.deepEqual(downloads, new Set(["openwaifu"]));
    downloads.clear();
    await promisify(execFile)(process.execPath, [process.env.npm_execpath, "install", "--ignore-scripts",
      "--registry", registry, "--no-audit", "--no-fund", "--fetch-retries=0", "--cache", join(cwd, "cache"),
      name + "@" + version, "openwaifu@" + version,
    ], { cwd, env: { ...process.env, npm_config_userconfig: join(cwd, ".npmrc"), npm_config_offline: "false" } });
    assert.deepEqual(downloads, new Set([name, "openwaifu", target.name]));
  });
  const modules = join(cwd, "node_modules");
  const plugin = join(modules, name);
  const pkg = read(join(plugin, "package.json"));
  assert.deepEqual(pkg.optionalDependencies, Object.fromEntries(targets.map(t => [t.name, version])));
  assert.ok(!existsSync(join(plugin, "bin")));
  const host = read(join(modules, target.name, "package.json"));
  assert.deepEqual(host.os, [process.platform]);
  assert.deepEqual(host.cpu, [process.arch]);
  const { resolveHost, checkHost } = await import(pathToFileURL(join(plugin, "native.mjs")));
  const bin = resolveHost();
  assert.match(checkHost(), /native host ready/);
  assert.ok(!existsSync(join(cwd, "profile")));
  checkBinary(readFileSync(bin), target);
  const env = { ...process.env, OPENWAIFU_STATE_DIR: join(cwd, "profile") };
  const { host: id, device } = JSON.parse(execFileSync(bin, ["pair", "--agent", "alice"], { env }));
  assert.equal(device, 1);
  assert.match(id, /^[0-9a-f]{64}$/);
  const pending = read(join(env.OPENWAIFU_STATE_DIR, "pending.json"));
  assert.equal(pending.agentId, "alice");
  assert.equal(pending.host, id);
  // OpenClaw stages plugins under nested capture directories. Exercise the
  // actual executable beyond MAX_PATH with both sync health and async pairing.
  const deep = join(cwd, ...Array(6).fill("plugin-capture-" + "a".repeat(30)), "node_modules");
  cpSync(plugin, join(deep, name), { recursive: true });
  cpSync(join(modules, target.name), join(deep, target.name), { recursive: true });
  const staged = await import(pathToFileURL(join(deep, name, "native.mjs")));
  const executable = join(deep, target.name, "bin", target.executable);
  assert.ok(executable.length > 260);
  // Windows may spell the same Temp directory as RUNNER~1 or runneradmin.
  // Check the long-path prefix separately from the canonical file identity.
  const stagedHost = staged.resolveHost();
  assert.equal(stagedHost, toNamespacedPath(stagedHost));
  assert.equal(realpathSync.native(stagedHost), realpathSync.native(executable));
  assert.match(staged.checkHost(), /native host ready/);
  const stagedState = join(cwd, "staged-profile");
  await promisify(execFile)(stagedHost, ["pair", "--agent", "alice"], {
    env: { ...env, OPENWAIFU_STATE_DIR: stagedState }, timeout: 10000, windowsHide: true,
  });
  assert.equal(read(join(stagedState, "pending.json")).agentId, "alice");
  const cli = join(modules, "openwaifu", "openwaifu.mjs");
  assert.match(execFileSync(process.execPath, [cli, "--help"], { encoding: "utf8" }), /--agent/);
  // Exercise npm's real bin link or Windows command shim, including spaces in the prefix.
  const prefix = join(cwd, "global prefix");
  const windows = process.platform === "win32";
  const commands = windows ? prefix : join(prefix, "bin");
  execFileSync(process.execPath, [process.env.npm_execpath, "install", "--global", "--prefix", prefix,
    "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "--cache", join(cwd, "cache"), archive("openwaifu"),
  ], { cwd, stdio: "inherit" });
  assert.ok(existsSync(join(commands, windows ? "openwaifu.cmd" : "openwaifu")));
  const launch = (...args) => execFileSync(windows ? "cmd.exe" : "openwaifu",
    windows ? ["/d", "/s", "/c", "openwaifu", ...args] : args, {
      cwd, encoding: "utf8", env: { ...process.env, PATH: commands + delimiter + process.env.PATH },
    });
  const help = launch("--help");
  assert.match(help, /Usage: openwaifu .*--agent/);
  assert.match(help, /openwaifu install/);
  assert.match(launch("help", "configure"), /parallel-free/);
  assert.equal(launch("help"), help);
  assert.equal(launch("-h"), help);
  // Stub only the OpenClaw CLI. On Windows this exercises both .cmd files.
  const config = JSON.stringify({ path: join(cwd, "openclaw.json") });
  writeFileSync(join(cwd, "openclaw.json"), "{}");
  const channel = '{"channels":{"openwaifu":{"running":true}},"channelAccounts":{"openwaifu":[{"accountId":"default","running":true}]}}';
  const list = '{"plugins":[{"id":"openwaifu","enabled":true}]}';
  writeFileSync(join(commands, windows ? "openclaw.cmd" : "openclaw"), windows
    ? `@echo off\r\nif "%*"=="--version" (echo OpenClaw 2026.9.9) else if "%*"=="config file --json" (echo ${config}) else if "%*"=="plugins list --json" (echo ${list}) else if "%*"=="gateway call channels.status --timeout 4000 --json" (echo ${channel}) else (echo %*)\r\n`
    : `#!/bin/sh\nif [ "$*" = "--version" ]; then echo OpenClaw 2026.9.9; elif [ "$*" = "config file --json" ]; then echo '${config}'; elif [ "$*" = "plugins list --json" ]; then echo '${list}'; elif [ "$*" = "gateway call channels.status --timeout 4000 --json" ]; then echo '${channel}'; else echo "$*"; fi\n`,
  { mode: 0o755 });
  assert.match(launch("install").trim(), /^openwaifu doctor\r?\nOpenWaifu is registered in OpenClaw/);
  assert.equal(launch("pair").trim(), "openwaifu pair");
  assert.equal(launch("pair", "alice").trim(), "openwaifu pair --agent alice");
  assert.equal(launch("pair", "main").trim(), "openwaifu pair --agent main");
  assert.equal(launch("revoke").trim(), "openwaifu revoke");
  assert.equal(launch("pair", "agent=alice").trim(), "openwaifu pair --agent alice");
  assert.equal(launch("pair", "--agent", "alice").trim(), "openwaifu pair --agent alice");
  assert.equal(launch("--agent", "alice").trim(), "openwaifu pair --agent alice");
  assert.equal(launch("devices", "--sessions").trim(), "openwaifu devices --sessions");
  // The exact OAuth profile and JSON stdin must survive both Windows command shims.
  writeFileSync(join(cwd, "fake-claw.mjs"), `
    import assert from "node:assert/strict";
    import { existsSync, readFileSync, writeFileSync } from "node:fs";
    const args = process.argv.slice(2);
    const print = data => console.log(JSON.stringify(data));
    const login = ["--agent", "main", "--provider", "xai"];
    const profile = { id: "xai:test@example.org", type: "oauth", provider: "xai" };
    if (args.at(-1) === "--help") console.log("--agent --provider --method --probe --probe-provider --probe-profile --json");
    else if (args[0] === "openwaifu") {
      assert.deepEqual(args, ["openwaifu", "doctor", "--json"]);
      print({ host: "ready", streaming: true, agentId: "main", mode: "simple" });
    } else if (args[0] === "config" && args[1] === "file") print({ path: process.cwd() + "/openclaw.json" });
    else if (args[1] === "get") print(existsSync("model") ? JSON.parse(readFileSync("model", "utf8")) : {});
    else if (args[2] === "order") {
      if (args[3] === "get") print({ agentId: "main", provider: "xai", order: existsSync("order") ? [profile.id] : null });
      else {
        assert.deepEqual(args.slice(3), ["set", ...login, profile.id]);
        writeFileSync("order", "");
      }
    } else if (args[0] === "config") {
      const patch = JSON.parse(readFileSync(0, "utf8"));
      if (patch.agents) {
        assert.equal(patch.agents.defaults.model.primary, "xai/grok-4.7");
        if (!args.includes("--dry-run")) writeFileSync("model", JSON.stringify(patch.agents));
        process.exit(0);
      }
      assert.deepEqual(args, ["config", "patch", "--stdin"]);
      assert.deepEqual(patch,
        { plugins: { entries: { openwaifu: { config: { streaming: "full" } } } } });
    }
    else if (args[0] === "agents") print([{ id: "main", isDefault: true, model: existsSync("model") ? "xai/grok-4.7" : undefined }]);
    else if (args[2] === "list") print({ agentId: "main", provider: "xai", profiles: existsSync("signed-in") ? [profile] : [] });
    else if (args[2] === "login") {
      assert.deepEqual(args, ["models", "auth", "login", ...login, "--method", "oauth"]);
      writeFileSync("signed-in", "");
    } else if (args[1] === "status") {
      assert.deepEqual(args, ["models", "status", "--agent", "main", "--probe", "--probe-provider",
        "xai", "--probe-profile", profile.id, "--json"]);
      print({ agentId: "main", auth: { probes: { results: [{ source: "profile", mode: "oauth",
        profileId: profile.id, provider: "xai", model: "xai/grok-4.7", status: "ok" }] } } });
    } else assert.deepEqual(args, ["models", "set", "xai/grok-4.7"]);
  `);
  writeFileSync(join(commands, windows ? "openclaw.cmd" : "openclaw"), windows
    ? "@echo off\r\nnode fake-claw.mjs %*\r\n"
    : '#!/bin/sh\nexec node fake-claw.mjs "$@"\n', { mode: 0o755 });
  assert.match(launch("oauth", "grok"), /Grok verified with/);
  assert.match(launch("configure", "streaming", "full"), /Live replies saved/);
  // Resolve in a new process so Node cannot reuse the already-cached manifest.
  const hostFile = join(modules, target.name, "package.json");
  writeFileSync(hostFile, JSON.stringify({ ...host, version: "0.0.0" }));
  assert.throws(() => execFileSync(process.execPath, ["--input-type=module", "-e",
    'import { checkHost } from "./native.mjs"; checkHost();',
  ], { cwd: plugin, stdio: "pipe" }), /Mismatched OpenWaifu host package/);
  writeFileSync(hostFile, JSON.stringify(host));
  rmSync(bin);
  assert.throws(checkHost, /optional dependencies/);
  console.log("Packed launcher, plugin and " + target.id + " host passed.");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
