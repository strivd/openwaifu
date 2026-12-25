import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { activate, gatewayStatus } from "./gateway.mjs";
import { agents, oauthProfiles, readJson, signIn } from "./setup.mjs";
import { configure, currentSettings, doctor } from "./configure.mjs";

const validAgent = id => /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id);
const confirm = async (ask, prompt) => /^(y|yes)$/i.test(await ask(prompt + " [y/N]"));

export async function readyGateway(ctx, fresh = false) {
  const { run, log, ask, claw } = ctx;
  if (ctx.change?.rpc.ok) return activate(ctx, ctx.change);
  let status = ctx.change ?? gatewayStatus(run);
  for (;;) {
    if (status.rpc.ok) {
      return activate(ctx);
    }
    const { service, config, port } = status;
    if ((!ctx.change && readJson(run, ["config", "get", "gateway.mode"]) !== "local") ||
        !service || typeof service.loaded !== "boolean" ||
        (config?.daemon?.path && config.daemon.path !== config.cli?.path) ||
        port?.status === "busy" || service.runtime?.status === "running") {
      throw Error("Gateway is unreachable or belongs to another configuration. Check " + claw + " gateway status --deep before pairing.");
    }
    const installed = service.loaded || !!service.command ||
      (service.runtime?.status === "stopped" && !service.runtime.missingUnit);
    const action = installed ? "start" : "install";
    const description = installed ? "Start the stopped Gateway" : "Install and start the Gateway service for automatic startup at login or boot";
    if (!fresh && !await confirm(ask, description + "?")) return false;
    log(description + " · " + claw + " gateway " + action);
    try {
      run(["gateway", action]);
      // A successful channels.status RPC proves both reachability and
      // channel readiness. activate retries while the service starts.
      return await activate(ctx);
    } catch (error) {
      log(error.message);
    }
    log("Gateway readiness could not be confirmed. Check " + claw + " gateway status --deep.");
    if (!await confirm(ask, "Retry Gateway startup?")) return false;
    status = gatewayStatus(run);
    fresh = true; // The retry was explicitly requested.
  }
}

async function chooseSubscription(ask) {
  const answer = await ask("Choose a subscription to sign in and test (uses quota): 1 ChatGPT, 2 Grok, Enter cancels.");
  if (!answer) return;
  if (!["1", "2"].includes(answer)) throw Error("Choose 1 for ChatGPT or 2 for Grok.");
  return answer === "1" ? "chatgpt" : "grok";
}

// Explicit pairings made while this ID was the default can live under the
// shared endpoint even after its OpenClaw workspace has been removed.
function hasSharedPairing(dir, id) {
  const phones = join(dir, "phones");
  const files = lstatSync(phones, { throwIfNoEntry: false })
    ? readdirSync(phones).filter(name => /^[0-9a-f]{64}$/.test(name)).map(name => join(phones, name)) : [];
  files.push(join(dir, "pending.json"));
  for (const file of files) {
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info) continue;
    if (!info.isFile()) throw Error("Review unexpected OpenWaifu pairing state before creating an agent.");
    const raw = readFileSync(file, "utf8").trim();
    if (raw.startsWith("{") && JSON.parse(raw).agentId === id) return true;
  }
  return false;
}

function createAgent(run, id, log) {
  const { stateDir } = readJson(run, ["openwaifu", "doctor"]);
  if (typeof stateDir !== "string" || !isAbsolute(stateDir))
    throw Error("Update the OpenWaifu plugin before creating an agent through pairing.");
  const workspace = join(stateDir, "workspace-" + id);
  // Never revive grants, sessions or workspace files from a removed agent.
  for (const path of [workspace, join(stateDir, "agents", id), join(stateDir, "openwaifu", "agents", id)]) {
    if (lstatSync(path, { throwIfNoEntry: false }))
      throw Error("Prior state exists for " + id + ". Choose another ID or review it in OpenClaw.");
  }
  if (hasSharedPairing(join(stateDir, "openwaifu"), id))
    throw Error("A previous phone pairing exists for " + id + ". Review openwaifu devices or choose another ID.");
  const created = readJson(run, ["agents", "add", id, "--non-interactive", "--workspace", workspace]);
  if (created?.agentId !== id || !agents(run).some(agent => agent.id === id))
    throw Error("Could not confirm the new agent. Check openclaw agents list before pairing.");
  log("Created " + id + " with a separate workspace and OpenClaw’s model defaults.");
}

export async function pairInteractive(ctx, command = ["pair"], { ready = false, useSoleAgent = false } = {}) {
  const { run, log, ask } = ctx;
  const args = [...command];
  const roster = agents(run);
  const index = args.indexOf("--agent");
  let id = index === -1 ? undefined : args[index + 1];
  if (!id && (!useSoleAgent || roster.length !== 1)) {
    log("Choose an agent to pair");
    roster.forEach((a, i) => log("  " + (i + 1) + ". " + a.id + (a.isDefault ? " (default)" : "")));
    log("  " + (roster.length + 1) + ". Create a new agent\n  0. Exit");
    const answer = await ask("Agent number or Enter to cancel:");
    if (!answer || answer === "0") return;
    if (!/^[1-9]\d*$/.test(answer)) throw Error("Invalid agent selection.");
    if (Number(answer) === roster.length + 1) {
      id = await ask("New agent ID (lowercase letters, digits, hyphens or underscores), Enter to cancel:");
      if (!id) return;
    } else id = roster[Number(answer) - 1]?.id;
    if (!id || !validAgent(id)) throw Error("Invalid agent selection.");
    args.push("--agent", id);
  }
  const create = id && !roster.some(agent => agent.id === id);
  if (create) {
    if (!validAgent(id) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9]|constructor|prototype)$/.test(id))
      throw Error("Choose a different agent ID.");
    const answer = await ask("Agent " + id + " does not exist. Create it with its own workspace and the profile defaults? [Y/n]");
    if (answer && !/^y(es)?$/i.test(answer)) return;
  }
  if (!ready && (!await ctx.ensure() || !await readyGateway(ctx))) return;
  if (create) createAgent(run, id, log);
  else if (id) log("Pairing existing agent " + id + ".");
  run(["openwaifu", ...args]);
}

async function optionalDefault(ctx, alias) {
  const { run, log, ask } = ctx;
  await signIn(alias, async ({ agent, model, apply }) => {
    if (await confirm(ask, "Make " + model + " the OpenClaw default and use the native runtime for " + agent +
        "? This replaces its model and harness overrides and enables full streaming. Agents inheriting the default also follow this change.")) apply();
    else log("Kept the existing default.");
  }, run, log);
}

export async function guided(ctx) {
  const { run, version, profile, state, ask, log, cli, onboard, progress } = ctx;
  if (!version) {
    if (!await confirm(ask, "Install OpenClaw using the official installer?")) return;
    ctx.installClaw();
  } else log("Found " + version);
  const fresh = !state(profile, run);
  const record = progress(run);
  let pending = record.read();
  if (fresh) {
    const alias = await chooseSubscription(ask);
    if (!alias) return;
    if (state(profile, run)) throw Error("OpenClaw state changed. Run install again.");
    const roster = ctx.initialize();
    record.begin(alias);
    signIn(alias, false, run, log, { fresh, roster });
  } else {
    const roster = agents(run);
    log("Existing agents: " + roster.map(a => a.id).join(", "));
    const agent = roster.find(a => a.isDefault);
    if (pending && (agent?.id !== "main" || roster.length !== 1)) {
      log("Agent roster changed. Keeping the existing profile and requiring approval for Gateway startup.");
      record.finish();
      pending = undefined;
    }
    if (agent && validAgent(agent.id)) {
      log("Default agent: " + agent.id + " · " + (agent.model || "no model selected"));
      const saved = new Set();
      for (const [provider, name] of [["openai", "ChatGPT"], ["xai", "Grok"]]) {
        const count = oauthProfiles(run, agent.id, provider).length;
        if (count) saved.add(provider);
        log(name + ": " + (count ? "saved OAuth account" : "no saved OAuth account"));
      }
      const provider = agent.model?.split("/")[0];
      if (!agent.model || (["xai", "openai"].includes(provider) && !saved.has(provider))) {
        if (onboard || pending) {
          const alias = pending && !agent.model ? pending : await chooseSubscription(ask);
          if (!alias) return;
          if (agent.model) await optionalDefault(ctx, alias);
          else signIn(alias, false, run, log, { fresh: !!pending });
        } else log("To finish subscription setup run " + cli + " onboard.");
      } else log("Keeping existing agents, models and credentials. Skipping setup and login.");
    }
  }
  if (!await ctx.ensure()) return;
  if (fresh || pending) configure(["streaming", "full"], run, log, cli);
  else run(["openwaifu", "doctor"]);
  if ((ctx.change || fresh || pending || onboard) && !await readyGateway(ctx, fresh || !!pending)) return;
  log("OpenWaifu is registered in OpenClaw. Run " + cli + " pair to connect a phone.");
  if (!fresh && !pending && !onboard) return;
  if (fresh || pending) record.finish();
  if (!onboard && !await confirm(ask, fresh ? "Display a private pairing QR for the default agent now?" : "Display a private pairing QR now?")) return;
  // The plugin resolves and validates the current default at issuance.
  // Existing profiles still offer the full roster and named-agent flow.
  if (fresh) run(["openwaifu", "pair"]);
  else await pairInteractive(ctx, ["pair"], { ready: true, useSoleAgent: true });
}

export async function menu(ctx) {
  const { run, log, ask, cli } = ctx;
  if (!ctx.version || !ctx.state(ctx.profile, run)) return guided({ ...ctx, onboard: true });
  for (;;) {
    const agent = agents(run).find(a => a.isDefault);
    const model = agent?.model?.split("@")[0];
    const config = readJson(run, ["config", "get", "agents"]);
    const entry = config.entries?.[agent?.id];
    const runtime = entry?.runtime?.type === "acp" ? "acp" :
      entry?.models?.[model]?.agentRuntime?.id ?? config.defaults?.models?.[model]?.agentRuntime?.id ?? "auto";
    log("\nOpenWaifu Configuration · " + ctx.version);
    const settings = currentSettings(run);
    const gateway = gatewayStatus(run).rpc.ok ? "running" : "unreachable";
    log("Agent " + (agent?.id ?? "unset") + " · Model " + (model || "unset") + " · Runtime " + runtime);
    log(`  1. Sign in with ChatGPT
  2. Sign in with Grok
  3. Change primary provider · ${model?.split("/")[0] || "unset"}
  4. Pair a device
  5. Web search             · ${settings.search}
  6. Streaming              · ${settings.streaming}
  7. Spoken progress        · ${settings.progress}
  8. Heartbeat              · ${settings.heartbeat}
  9. Gateway management     · ${gateway}
 10. Diagnostics
  0. Exit`);
    const choice = await ask("Select an option:");
    if (!choice || choice === "0") return;
    if (["1", "2", "3"].includes(choice)) {
      const alias = choice === "3" ? await chooseSubscription(ask) : choice === "1" ? "chatgpt" : "grok";
      if (!alias) continue;
      await optionalDefault(ctx, alias);
      if (await confirm(ask, "Pair a device now?")) return pairInteractive(ctx, ["pair"], { useSoleAgent: true });
    } else if (choice === "4") return pairInteractive(ctx);
    else if (["5", "6", "7", "8"].includes(choice)) {
      const section = { 5: "search", 6: "streaming", 7: "progress", 8: "heartbeat" }[choice];
      await configure([section], run, log, cli, ask);
    } else if (choice === "9") await readyGateway(ctx);
    else if (choice === "10") doctor([], run, log);
    else log("Choose 0 to 10.");
  }
}
