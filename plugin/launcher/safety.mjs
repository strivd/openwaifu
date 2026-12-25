import { lstatSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { readJson } from "./setup.mjs";

export async function question(prompt) {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await input.question(prompt + " ")).trim().toLowerCase();
  } finally {
    input.close();
  }
}

function stat(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function configPath(run) {
  const path = readJson(run, ["config", "file"])?.path;
  if (typeof path !== "string" || !isAbsolute(path)) throw Error("Cannot identify the OpenClaw config file.");
  return path;
}

// Check disk before launching the installer. A missing executable can mean a
// broken PATH, a disconnected profile or a previous installation.
export function hasState(profile, run) {
  const { OPENCLAW_HOME, OPENCLAW_STATE_DIR, OPENCLAW_CONFIG_PATH } = process.env;
  const root = resolve(OPENCLAW_HOME || homedir(),
    !profile || profile.toLowerCase() === "default" ? ".openclaw" : ".openclaw-" + profile);
  const state = resolve(OPENCLAW_STATE_DIR || root);
  const file = run ? configPath(run) : resolve(OPENCLAW_CONFIG_PATH || join(state, "openclaw.json"));
  if (stat(file)) return true;
  const dir = stat(state);
  return !!dir && (!dir.isDirectory() || readdirSync(state).length > 0);
}

export function backupConfig(run, warn) {
  const path = configPath(run);
  const info = stat(path);
  if (!info) return false;
  if (!info.isFile()) throw Error("Expected a regular OpenClaw config file. Check openclaw config file.");
  const backup = join(dirname(path), "openwaifu-" + Date.now() + "-" + randomUUID() + ".bak");
  writeFileSync(backup, readFileSync(path), { flag: "wx", mode: 0o600 });
  warn("Saved a private OpenClaw configuration backup at " + backup);
  return true;
}

// Snapshot the selected profile once, immediately before the first shared write.
// Never copy the agent credential database or replace concurrent edits.
export function guardedRunner(run, warn, backup) {
  // Only the selected file location is stable for this invocation. Always
  // recheck its contents, agent selection and credential state after writes.
  let saved = false, file;
  const help = new Map();
  const selected = (args, ...options) => {
    if (args.join(" ") === "config file --json") return file ??= run(args, ...options);
    return run(args, ...options);
  };
  return (args, ...options) => {
    if (args.at(-1) === "--help" && options[0] === true) {
      const key = args.join(" ");
      if (!help.has(key)) help.set(key, run(args, ...options));
      return help.get(key);
    }
    const command = args.slice(0, 2).join(" ");
    if (!saved && !args.includes("--dry-run") && (["agents add", "plugins install", "plugins update", "config set", "config unset", "config patch",
      "models set", "mcp add", "mcp configure", "setup --baseline"].includes(command) ||
      (command === "models auth" && (args[2] === "login" || (args[2] === "order" && args[3] !== "get"))))) {
      saved = backup(selected, warn) !== false;
    }
    return selected(args, ...options);
  };
}

// Only a guided baseline created by this launcher can resume automatic service
// setup. Keep the subscription choice outside the config, with no credentials.
export function onboardingProgress(run) {
  const file = configPath(run) + ".openwaifu-onboarding";
  return {
    read() {
      const info = stat(file);
      if (!info) return;
      if (info.isFile() && info.size <= 7) {
        const provider = readFileSync(file, "utf8");
        if (["chatgpt", "grok"].includes(provider)) return provider;
      }
      throw Error("Invalid OpenWaifu onboarding record at " + file);
    },
    begin(provider) { writeFileSync(file, provider, { flag: "wx", mode: 0o600 }); },
    finish() { unlinkSync(file); },
  };
}
