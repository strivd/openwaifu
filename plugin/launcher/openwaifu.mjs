#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { includeOpenClawBin, installLauncher, installOpenClaw } from "./install.mjs";
import { backupConfig, guardedRunner, hasState, onboardingProgress, question } from "./safety.mjs";
import { beforeChange, activate, checkChannel } from "./gateway.mjs";
import { guided, menu, pairInteractive, readyGateway } from "./interactive.mjs";
import { initializeMain, readJson, signIn } from "./setup.mjs";
import { configure, configureHelp, doctor, doctorHelp } from "./configure.mjs";

const installerHelp = `Usage: npx openwaifu install [--profile <name>] [--accept-capabilities]
       npx openwaifu help | --help | -h

Install the openwaifu command, set up PATH and register the OpenClaw plugin.
Review the prompts on the Gateway computer. Pair later with openwaifu pair
or openwaifu pair alice. Requires OpenClaw 2026.9.9+ and Node.js 24+.
On a fresh profile choose ChatGPT or Grok in a terminal. Existing profiles skip login.
Only use --accept-capabilities after reviewing the OpenWaifu plugin permissions.
For upgrades use npx openwaifu@latest install and run openwaifu update for a tracked plugin.`;

const commandHelp = `Usage: openwaifu [--agent <id>]
       openwaifu install [--accept-capabilities]
       openwaifu update [--accept-capabilities]
       openwaifu install openclaw
       openwaifu oauth chatgpt [--set-default] [--login]
       openwaifu oauth grok [--set-default] [--login]
       openwaifu pair [agent-id] [--open | --no-open] [--json]
       openwaifu onboard
       openwaifu configure [search | streaming | progress | heartbeat] [choice]
       openwaifu doctor [--test-search | --test-exa]
       openwaifu devices [--sessions]
       openwaifu revoke [phone-target]
       openwaifu help | --help | -h

Use --profile <name> on any command to select an OpenClaw profile.
Install checks the plugin and offers pairing on a fresh profile.
Install openclaw skips existing installations and only initializes empty profiles.
OAuth tests a saved subscription or signs in. Use --login to sign in again.
Use openai for ChatGPT or xai for Grok as aliases. An existing default model
stays in place unless you pass --set-default, which also enables full streaming.
Configure opens the numbered setup and management menu. Use openwaifu help configure
to see the choices for scripts. Doctor shows the current setup without pairing.
Pair lets you choose or create an agent and displays a private, single-use QR.
To choose an agent, run openwaifu pair alice. Find IDs with openclaw agents list.
Pair also accepts agent=alice, --agent alice or --agent=alice.
Use --open for a Mac window, --no-open for terminal only or --json for the
sensitive pairing payload. Onboard resumes setup and pairing.
Run openwaifu revoke to choose a connection and confirm removal.
Supplying an exact target from openwaifu devices revokes it immediately.`;

const topics = new Map([
  ["install", installerHelp + "\nUse openwaifu install to register and check the plugin, or openwaifu install openclaw for initial setup."],
  ["update", "openwaifu update [--accept-capabilities]\nUpdate the tracked plugin and safely restart a running local Gateway if the version changes."],
  ["doctor", doctorHelp],
  ["configure", configureHelp],
  ["oauth", "openwaifu oauth <chatgpt|grok> [--set-default] [--login]\nTest a saved account or sign in. Use --login to sign in again. Use --set-default for the preferred account, global model, native runtime and full streaming on the default agent."],
  ["pair", "openwaifu pair [agent-id] [--open | --no-open] [--json]\nChoose or create an agent and display a one-time QR. Try openwaifu pair alice.\nOnly interactive pairing offers creation. Install first for JSON output."],
  ["onboard", "openwaifu onboard\nUse ChatGPT or Grok, then pair. Resume interrupted setup. Fresh installs start the Gateway service automatically."],
  ["devices", "openwaifu devices [--sessions]\nList exact phone targets, or their session keys with --sessions."],
  ["revoke", "openwaifu revoke [phone-target]\nChoose a phone to disconnect. An exact target from openwaifu devices revokes immediately."],
]);

function selectProfile(input) {
  const args = [];
  let selected;
  for (let i = 0; i < input.length; i++) {
    const arg = input[i];
    if (arg === "--") {
      args.push(...input.slice(i));
      break;
    }
    if (arg !== "--profile" && !arg.startsWith("--profile=")) {
      args.push(arg);
      continue;
    }
    if (selected !== undefined) throw Error("Specify only one --profile.");
    selected = arg === "--profile" ? input[++i] ?? "" : arg.slice("--profile=".length);
  }
  const profile = selected ?? (process.env.OPENCLAW_PROFILE || undefined);
  if (profile !== undefined && !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(profile))
    throw Error("Invalid OpenClaw profile. Use --profile <name> with letters, digits, underscores or hyphens.");
  return { profile, args };
}

function profileRunner(run, profile, warn) {
  if (!profile) return run;
  // OpenClaw preserves custom state/config paths even with --profile. Never
  // announce a named profile while silently writing to an unrelated directory.
  const { OPENCLAW_HOME, OPENCLAW_STATE_DIR, OPENCLAW_CONFIG_PATH } = process.env;
  const root = resolve(OPENCLAW_HOME || homedir(), profile.toLowerCase() === "default" ? ".openclaw" : ".openclaw-" + profile);
  if ((OPENCLAW_STATE_DIR && resolve(OPENCLAW_STATE_DIR) !== root) ||
      (OPENCLAW_CONFIG_PATH && resolve(OPENCLAW_CONFIG_PATH) !== join(root, "openclaw.json")))
    throw Error("OpenClaw path overrides conflict with profile " + profile + ". Check OPENCLAW_STATE_DIR and OPENCLAW_CONFIG_PATH.");
  warn("OpenClaw profile: " + profile);
  return (cmd, ...options) => run(["--profile", profile, ...cmd], ...options);
}

function openclaw(args, capture = false, input) {
  // npm exposes openclaw.cmd on Windows. Only forward known commands,
  // literal flags and validated arguments to cmd.exe.
  const windows = process.platform === "win32";
  const probe = capture && args.includes("--probe-profile");
  // cmd.exe needs one quoted workspace argument. Node's default Windows
  // escaping would pass literal backslashes before our quotation marks.
  const workspaceArg = windows && args.includes("--workspace");
  if (workspaceArg) {
    const index = args.indexOf("--workspace") + 1;
    if (/["%!\x00-\x1f]/.test(args[index])) throw Error("Unsupported Windows workspace path. Use openclaw agents add.");
    args = args.with(index, '"' + args[index] + '"');
  }
  const result = spawnSync(windows ? "cmd.exe" : "openclaw",
    windows ? ["/d", "/s", "/c", "openclaw", ...args] : args, {
      windowsVerbatimArguments: workspaceArg, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
      input, stdio: capture ? [input == null ? "inherit" : "pipe", "pipe", "pipe"] : "inherit",
    });
  // cmd.exe can report either 9009 or 1 for a missing command.
  const missingOnWindows = windows && (result.status === 9009 ||
    (capture && result.status === 1 && spawnSync("where.exe", ["openclaw"], { stdio: "ignore" }).status === 1));
  if (result.error?.code === "ENOENT" || missingOnWindows)
    throw Object.assign(Error("OpenClaw was not found. Run openwaifu install openclaw on the Gateway computer, then retry."), { code: "CLAW_MISSING" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (probe && result.stderr?.includes("A Gateway is running for this state directory"))
      throw Object.assign(Error("The running Gateway owns this profile."), { code: "GATEWAY_OWNS_STATE" });
    // JSON responses may include private profile or configuration details.
    const command = args[0] === "--profile" ? args.slice(2) : args;
    if (capture && command[0] === "system" && command[1] === "heartbeat" &&
        [result.stdout, result.stderr].some(text => text?.includes("No converted/default proactive automation")))
      throw Object.assign(Error("No default or migrated proactive job exists."), { code: "NO_HEARTBEAT_JOB" });
    if (capture && command[0] === "config" && command[1] === "get") {
      let message;
      try { message = JSON.parse(result.stdout)?.error?.message; } catch { /* Fail closed below. */ }
      if (typeof message === "string" && message.startsWith("Config path is valid but unset: " + command[2] + "."))
        throw Object.assign(Error("Config path is unset."), { code: "CONFIG_UNSET" });
    }
    throw Object.assign(Error("OpenClaw " + command.slice(0, 2).join(" ") + " failed."), { status: result.status });
  }
  return result.stdout;
}

function findPlugin(run) {
  const { plugins } = JSON.parse(run(["plugins", "list", "--json"], true));
  if (!Array.isArray(plugins) || !plugins.every(p => typeof p?.id === "string"))
    throw Error("Cannot confirm OpenClaw plugin inventory. Check openclaw plugins list.");
  const matches = plugins.filter(entry => entry.id === "openwaifu");
  if (matches.length > 1) throw Error("Multiple OpenWaifu plugins found. Check openclaw plugins inspect openwaifu.");
  return matches[0];
}

// Apply the hosted default once, through the selected profile's normal
// config writer. A missing value on an existing plugin can be an opt-out.
function configureNewRelay({ run, log, claw }) {
  const pushRelay = "https://push.openwaifu.app";
  let entry;
  try {
    entry = readJson(run, ["config", "get", "plugins.entries.openwaifu"]);
  } catch (error) {
    if (error.code !== "CONFIG_UNSET") throw error;
    entry = {};
  }
  if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
      (entry.config !== undefined && (!entry.config || typeof entry.config !== "object" || Array.isArray(entry.config))))
    throw Error("Cannot verify the OpenWaifu plugin settings.");
  if (Object.hasOwn(entry.config ?? {}, "pushRelay")) return;
  run(["config", "patch", "--stdin"], true, JSON.stringify({
    plugins: { entries: { openwaifu: { config: { pushRelay } } } },
  }));
  log("With phone notifications enabled, agents on this Gateway send reply previews through " + pushRelay +
    " and the phone’s push provider. To disable forwarding, run " + claw + " config unset plugins.entries.openwaifu.config.pushRelay.");
}

function ensurePlugin(ctx, json, accept, plugin, update = false) {
  const { run, warn } = ctx;
  const newInstall = !plugin;
  let change;
  if (!plugin || update) {
    if (json || (update && !plugin)) throw Error("Run openwaifu install before pairing with --json or updating.");
    if (update) validatePlugin(plugin);
    const version = plugin?.version ?? plugin?.packageVersion;
    if (update && !version) throw Error("Cannot confirm the installed plugin version. Inspect the plugin before updating.");
    change = beforeChange(run);
    const action = update ? ["update", "openwaifu"] : ["install", "npm:@strivd/openwaifu"];
    run(["plugins", ...action, ...(accept ? ["--accept-capabilities"] : [])]);
    plugin = findPlugin(run);
    if (!plugin) throw Error("OpenClaw did not register OpenWaifu. Check openclaw plugins list.");
    if (update && version === (plugin.version ?? plugin.packageVersion)) change = undefined;
  }
  validatePlugin(plugin);
  if (newInstall) {
    try { configureNewRelay(ctx); }
    catch {
      warn("Could not configure remote notifications. Check plugins.entries.openwaifu.config.pushRelay. Pairing and chat are still available.");
    }
  }
  const { version } = JSON.parse(readFileSync(findPackageJSON("./", import.meta.url), "utf8"));
  const installed = plugin.version ?? plugin.packageVersion;
  if (installed && installed !== version)
    warn("OpenWaifu plugin " + installed + " differs from launcher " + version +
      ". For npm installs run openwaifu update. For archives install the matching replacement.");
  return change;
}

function validatePlugin(plugin) {
  if (plugin.enabled === false || plugin.status === "disabled")
    throw Error("OpenWaifu is disabled. Review it with openclaw plugins inspect openwaifu before enabling it.");
  if (plugin.status === "error")
    throw Error("OpenWaifu failed to load. Run openclaw plugins inspect openwaifu --runtime.");
}

// Always forward the original --agent option so older plugins work too.
function pairCommand(args, allowPositional) {
  const pair = ["pair"];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (["--open", "--no-open", "--json"].includes(arg)) {
      if (pair.includes(arg)) throw Error(commandHelp);
      pair.push(arg);
      continue;
    }
    let id;
    if (arg === "--agent") id = args[++i];
    else if (arg.startsWith("--agent=")) id = arg.slice("--agent=".length);
    else if (allowPositional) id = arg.replace(/^agent=/, "");
    if (!id || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || pair.includes("--agent"))
      throw Error(commandHelp);
    pair.push("--agent", id);
  }
  if (pair.includes("--open") && pair.includes("--no-open")) throw Error(commandHelp);
  return pair;
}

function pluginCommand(args) {
  const [verb, ...rest] = args;
  if (verb === "pair") return pairCommand(rest, true);
  if (!args.length || verb.startsWith("--")) return pairCommand(args, false);
  if (verb === "devices" && (!rest.length || (rest.length === 1 && rest[0] === "--sessions"))) return args;
  if (verb === "revoke" && (!rest.length || (rest.length === 1 &&
      /^(?:openwaifu:)?(?:[a-z0-9][a-z0-9_-]{0,63}\/)?[a-f0-9]{64}$/i.test(rest[0])))) return args;
  throw Error(commandHelp);
}

function detect(run) {
  includeOpenClawBin();
  try {
    const version = run(["--version"], true).trim();
    const match = version.match(/\b(\d{4})\.(\d+)\.(\d+)\b/);
    if (!match) throw Error("Cannot determine OpenClaw version. Check your PATH.");
    const [, year, month, day] = match.map(Number);
    if (year * 10000 + month * 100 + day < 20260909)
      throw Error("OpenClaw 2026.9.9 or later is required. Upgrade it separately before installing OpenWaifu.");
    return version;
  } catch (error) {
    if (error.code !== "CLAW_MISSING") throw error;
    return null;
  }
}

function checkMissing(state, profile) {
  if (state(profile) || (profile && state(undefined)))
    throw Error("Found OpenClaw state without an executable. Check PATH and your profile before installing.");
}

export function launch(input, {
  npx = process.env.npm_lifecycle_event === "npx" || process.env.npm_command === "exec",
  detectClaw = detect, state = hasState, backup = backupConfig, progress = onboardingProgress, pause,
  ask = process.stdin.isTTY && process.stdout.isTTY ? question : null,
  run = openclaw, persist = installLauncher, setupOpenClaw = installOpenClaw, log = console.log, warn = console.error,
} = {}) {
  const { profile, args } = selectProfile(input);
  const cli = profile ? "openwaifu --profile " + profile : "openwaifu";
  const help = npx ? installerHelp : commandHelp;
  if ((npx && !args.length) || (args.length === 1 && ["help", "--help", "-h"].includes(args[0]))) {
    log(help);
    return;
  }
  const topic = args[0] === "help" ? args[1] : ["--help", "-h"].includes(args[1]) ? args[0] : undefined;
  if (args.length === 2 && topics.has(topic)) {
    log(topics.get(topic) + "\nUse --profile <name> to select an OpenClaw profile.");
    return;
  }
  const accept = args.length === 2 && args[1] === "--accept-capabilities";
  const installing = args[0] === "install" && (args.length === 1 || accept);
  const update = args[0] === "update" && (args.length === 1 || accept);
  const onboard = args.length === 1 && args[0] === "onboard";
  if (npx && !installing) throw Error(installerHelp);
  if (!["darwin", "linux", "win32"].includes(process.platform) || !["x64", "arm64"].includes(process.arch))
    throw Error("OpenWaifu requires macOS, Linux or Windows on x64 or ARM64.");
  run = guardedRunner(profileRunner(run, profile, warn), warn, backup);

  const ctx = {
    run, log, warn, ask, profile, state, cli, onboard, progress, pause,
    claw: profile ? "openclaw --profile " + profile : "openclaw",
    initialize: () => initializeMain(run),
    installClaw() {
      checkMissing(state, profile);
      log("Running the official OpenClaw installer from https://openclaw.ai");
      setupOpenClaw();
      includeOpenClawBin();
      if (!detectClaw(run)) throw Error("OpenClaw is still missing. Check PATH before continuing.");
    },
    async ensure() {
      const installed = findPlugin(run);
      if (!installed && !/^y(es)?$/i.test(await ask("Install @strivd/openwaifu in this profile? [y/N]"))) return false;
      this.change = ensurePlugin(ctx, false, accept, installed);
      return true;
    },
  };
  if (args[0] === "configure" && args.length === 1 && ask) return menu({ ...ctx, version: detectClaw(run) });
  if (args[0] === "configure") return configure(args.slice(1), run, log, cli, ask);
  if (args[0] === "doctor") return doctor(args.slice(1), run, log);
  if (args.length === 2 && args[0] === "install" && args[1] === "openclaw") {
    const version = detectClaw(run);
    if (!version) ctx.installClaw();
    if (state(profile, run)) {
      log("Existing OpenClaw profile preserved. Skipping setup. Run " + cli + " install to register the plugin.");
      return;
    }
    initializeMain(run);
    log(`The main agent is ready. Run ${cli} oauth chatgpt or ${cli} oauth grok, then ${cli} pair.`);
    const claw = profile ? "openclaw --profile " + profile : "openclaw";
    log(`For a new local Gateway, run ${claw} gateway run before scanning the QR.`);
    return;
  }
  if (args[0] === "oauth") {
    if (!["chatgpt", "openai", "grok", "xai"].includes(args[1]) ||
        args.slice(2).some(flag => !["--set-default", "--login"].includes(flag)) ||
        new Set(args).size !== args.length) throw Error(commandHelp);
    signIn(args[1], args.includes("--set-default"), run, log, { login: args.includes("--login") });
    log(`Run ${cli} configure search to review web search options for this profile.`);
    return;
  }
  if (installing || onboard || update) {
    const version = detectClaw(run);
    if (!version) checkMissing(state, profile);
    if (npx) persist();
    if (ask && !update) return guided({ ...ctx, version });
    if (!version || !state(profile, run) || onboard)
      throw Error("Run " + cli + " install in a terminal for guided subscription setup.");
    ctx.change = ensurePlugin(ctx, false, accept, findPlugin(run), update);
    run(["openwaifu", "doctor"]);
    const registered = () => log(`OpenWaifu is registered in OpenClaw. Run ${cli} pair or ${cli} pair alice.`);
    if (ctx.change) {
      if (ask) return readyGateway(ctx);
      if (ctx.change.rpc.ok) return activate(ctx, ctx.change).then(registered);
      log("Gateway left stopped. Run " + cli + " onboard to start it before pairing.");
      return;
    }
    registered();
    return;
  }

  const command = pluginCommand(args);
  if (command[0] === "pair" && ask && !command.includes("--json")) return pairInteractive(ctx, command);
  if (command[0] === "pair") {
    const change = ensurePlugin(ctx, command.includes("--json"), false, findPlugin(run));
    if (change?.rpc.ok) return activate(ctx, change).then(() => run(["openwaifu", ...command]));
    if (change) throw Error("Gateway left stopped. Run " + cli + " onboard before pairing.");
    checkChannel(run);
  }
  run(["openwaifu", ...command]);
}

if (import.meta.main) {
  try {
    await launch(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = Number.isInteger(error.status) && error.status > 0 ? error.status : 1;
  }
}
