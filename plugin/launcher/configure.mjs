import { isDeepStrictEqual } from "node:util";
import { readJson } from "./setup.mjs";

const searchOptions = {
  auto: "Automatic · enable ChatGPT search where unset, keep existing choices",
  native: "Native · unpin the provider and enable live ChatGPT search and auto-detection",
  grok: "Grok · use xAI OAuth or your configured xAI API key for all models",
  "parallel-free": "Parallel Free · install the Parallel plugin if missing and use it for all models",
  exa: "Add Exa MCP · separate key-free search tool, leave web_search unchanged",
  "exa-off": "Disable the OpenWaifu Exa MCP tool only",
  off: "Disable web_search and the OpenWaifu Exa MCP tool",
};
const progressOptions = {
  on: "Allow the phone to speak occasional progress updates",
  off: "Keep progress silent and leave final speech unchanged",
};
const modes = {
  simple: "Simple · live activity without extra model calls",
  smart: "Smart · activity plus optional OAuth summaries that use account quota",
  full: "Full · optional OAuth summaries, draft text and early on-device speech",
  off: "Off · only deliver the final reply",
};
export const configureHelp = `Usage: openwaifu configure [search | streaming | progress | heartbeat] [choice]
  openwaifu configure search ${Object.keys(searchOptions).join("|")}
  openwaifu configure streaming ${Object.keys(modes).join("|")}
  openwaifu configure progress on|off|true|false
  openwaifu configure heartbeat true|false|on|off

Run openwaifu configure for subscriptions, provider selection, pairing, Gateway and diagnostics.
Heartbeat persists across Gateway restarts for this profile. Saved schedules stay unchanged.
Omit the choice to pick interactively. Search affects the whole OpenClaw profile.
${Object.entries(searchOptions).map(([k, v]) => "  " + k.padEnd(15) + v).join("\n")}

Progress speech needs live replies and the phone’s spoken updates setting.
Live replies affect OpenWaifu only. Drafts can change or disappear.
${Object.entries(modes).map(([k, v]) => "  " + k.padEnd(15) + v).join("\n")}`;
export const doctorHelp = `Usage: openwaifu doctor [--test-search | --test-exa]
Check the native host, live replies and the default OpenWaifu agent's search route.
--test-search runs one managed web_search query using the provider's normal quota.
--test-exa connects to the OpenWaifu Exa server to check tool availability.`;

const exaName = "openwaifu-exa";
const exa = { url: "https://mcp.exa.ai/mcp", transport: "streamable-http", toolFilter: { include: ["web_search_exa"] } };

// Leave credential resolution, validation, and file ownership to OpenClaw.
// An unreadable profile must never be treated as one with no preferences.
function get(run, path) {
  try { return readJson(run, ["config", "get", path]); }
  catch (error) {
    if (error.code !== "CONFIG_UNSET") throw error;
  }
}

function hostReport(run) {
  let report;
  try { report = readJson(run, ["openwaifu", "doctor"]); }
  catch { /* Older plugins only have text output. */ }
  if (report?.host !== "ready" || !Object.hasOwn(modes, report.mode) || report.streaming !== true)
    throw Error("Cannot confirm live reply support. Run openclaw openwaifu doctor and update the OpenWaifu plugin and host together.");
  return report;
}

function exaState(run) {
  const saved = get(run, "mcp.servers." + exaName);
  if (!saved) return "absent";
  const { enabled, ...rest } = saved;
  if (!isDeepStrictEqual(rest, exa)) return "custom";
  return enabled === false ? "disabled" : "enabled";
}

function identifier(value) {
  return typeof value === "string" && /^[a-z\d_./:-]{1,150}$/i.test(value) ? value : "unknown";
}

function searchSummary(search) {
  if (search?.enabled === false) return "disabled";
  if (search?.provider) return identifier(search.provider);
  const native = search?.openaiCodex;
  return "automatic" + (native?.enabled ? " with ChatGPT " + (native.mode === "live" ? "live" : "cached") : "");
}

function prepareSearch(choice, run, log, patch) {
  if (choice === "exa" || choice === "exa-off" || choice === "off") {
    const state = exaState(run);
    if (state === "custom" && choice !== "off")
      throw Error("A custom openwaifu-exa server already exists. Review it with openclaw mcp status.");
    if (choice === "exa") {
      if (state === "absent") run(["mcp", "add", exaName, "--url", exa.url, "--transport", exa.transport,
        "--include", "web_search_exa"]);
      if (state === "disabled") run(["mcp", "configure", exaName, "--enable", "--probe"]);
      log("Exa MCP is configured as a separate web_search_exa tool. Existing web_search settings are unchanged.");
      return;
    }
    if (state === "enabled") patch.mcp = { servers: { [exaName]: { enabled: false } } };
    if (state === "custom") log("Left the custom openwaifu-exa server unchanged.");
    if (choice === "exa-off") return;
  }

  let search;
  if (choice === "auto") {
    const current = get(run, "tools.web.search");
    const native = current?.openaiCodex;
    if (current?.enabled === false || current?.provider || native?.enabled != null) {
      log("Kept existing web search settings (" + searchSummary(current) + ").");
      return;
    }
    search = { openaiCodex: { enabled: true, mode: native?.mode ?? "live" } };
  } else if (choice === "native") {
    // A pinned managed provider takes precedence over ChatGPT's native tool.
    search = { enabled: true, provider: null, openaiCodex: { enabled: true, mode: "live" } };
  } else if (choice === "off") {
    search = { enabled: false };
  } else {
    if (choice === "parallel-free") {
      const plugin = readJson(run, ["plugins", "list"]).plugins.find(row => row.id === "parallel");
      if (!plugin) {
        // The registry's latest plugin can require a newer OpenClaw API.
        const version = run(["--version", "--json"], true).trim();
        if (!/^\d{4}\.\d{1,2}\.\d{1,2}(?:-[a-z\d.-]+)?$/i.test(version))
          throw Error("Cannot choose a matching Parallel plugin. Check openclaw --version.");
        run(["plugins", "install", "@openclaw/parallel-plugin@" + version]);
      } else if (plugin.enabled === false || ["disabled", "error"].includes(plugin.status))
        throw Error("The Parallel plugin is unavailable. Review openclaw plugins inspect parallel before enabling it.");
    }
    search = { enabled: true, provider: choice };
  }
  patch.tools = { web: { search } };
}

// OpenClaw can return nonzero after persisting a patch if hot reload fails.
// Only recover single plugin preferences we can verify on disk.
function savePreference(run, log, config) {
  const patch = { plugins: { entries: { openwaifu: { config } } } };
  try { run(["config", "patch", "--stdin"], true, JSON.stringify(patch)); }
  catch (error) {
    if (!error.status) throw error;
    for (const [key, value] of Object.entries(config)) {
      if (get(run, "plugins.entries.openwaifu.config." + key) !== value) throw error;
    }
    log("Saved preference verified. Live reload unconfirmed. Restart the Gateway to apply the saved configuration.");
  }
}

function apply({ search, streaming, progress }, run, log, cli) {
  const patch = {};
  const host = (streaming || progress) && hostReport(run);
  const config = {};
  if (streaming && host.mode !== streaming) config.streaming = streaming;
  if (progress) {
    if (typeof host.spokenProgress !== "boolean") throw Error("Update the OpenWaifu host to configure spoken progress.");
    if (host.spokenProgress !== (progress === "on")) config.spokenProgress = progress === "on";
    if (progress === "on" && (streaming ?? host.mode) === "off") log("Live replies are off. Enable streaming to hear progress.");
  }

  if (search) prepareSearch(search, run, log, patch);
  if (Object.keys(config).length) savePreference(run, log, config);
  else if (!Object.keys(patch).length) return log("No other settings changed.");
  else run(["config", "patch", "--stdin"], true, JSON.stringify(patch));
  if (patch.tools) log("Profile web search saved (" + searchSummary(patch.tools.web.search) + ").");
  if (patch.mcp) log("OpenWaifu Exa MCP disabled.");
  if (config.spokenProgress !== undefined) log("Spoken progress saved · " + progress);
  if (config.streaming) log("Live replies saved. " + modes[streaming] + "." +
    (streaming === "full" ? " Drafts can change or disappear. Summaries use account quota." : ""));
  log("Run " + cli + " doctor to check the active Gateway route.");
}

const choices = {
  search: searchOptions, streaming: modes, progress: progressOptions,
  heartbeat: { on: "Enable heartbeat", off: "Pause heartbeat" },
};

function normalize(section, value) {
  if (section === "progress" || section === "heartbeat") {
    if (value === "true") return "on";
    if (value === "false") return "off";
  }
  return value;
}

function toggleLabel(value) {
  return typeof value === "boolean" ? (value ? "on" : "off") : "unavailable";
}

function webSettings(run) {
  const search = searchSummary(get(run, "tools.web.search"));
  const exa = exaState(run);
  return exa === "absent" ? search : search + " · Exa " + exa;
}

// A missing plugin should not prevent sign-in or installation from the menu.
// Only display known values. Writes still require a fresh, successful read.
export function currentSettings(run) {
  let search = "unavailable", host;
  try { search = webSettings(run); } catch { /* Display only. */ }
  try { host = hostReport(run); } catch { /* Display only. */ }
  const blocked = host?.effectiveMode === "off" && host.mode !== "off";
  const silent = host?.effectiveMode === "off" || host?.mode === "off";
  return {
    search,
    streaming: (host?.mode ?? "unavailable") + (blocked ? " (model streaming off)" : ""),
    progress: toggleLabel(host?.spokenProgress) + (host?.spokenProgress && silent ? " (inactive)" : ""),
    heartbeat: host?.heartbeat === null ? "OpenClaw default" : toggleLabel(host?.heartbeat),
  };
}

async function wizard(section, run, log, cli, ask) {
  const options = choices[section];
  const keys = Object.keys(options);
  if (section === "search") log("Web search for all agents · " + webSettings(run));
  if (section === "streaming") log("Live replies · " + hostReport(run).mode + ". Drafts can change. Summaries use account quota.");
  if (section === "progress") {
    const { spokenProgress } = hostReport(run);
    if (typeof spokenProgress !== "boolean") throw Error("Update the OpenWaifu host to configure spoken progress.");
    log("Spoken progress · " + toggleLabel(spokenProgress) + ". The phone can mute it too.");
  }
  if (section === "heartbeat") log("Heartbeat affects the whole Gateway and persists across restarts.");
  keys.forEach((key, i) => log(`  ${i + 1}. ${key} · ${options[key]}`));
  const toggle = section === "progress" || section === "heartbeat";
  for (;;) {
    const answer = await ask(toggle ? "Choose 1 or 2, on/off or true/false. Enter returns:" : "Choose a number or press Enter to keep the current setting:");
    if (!answer) return log("No settings changed.");
    const value = /^[1-9]$/.test(answer) ? keys[Number(answer) - 1] : normalize(section, answer);
    if (!Object.hasOwn(options, value)) continue;
    if (section === "heartbeat") return setHeartbeat(value, run, log);
    if (!/^y(es)?$/i.test(await ask("Apply " + section + " " + value + "? [y/N]"))) return log("No settings changed.");
    return apply({ [section]: value }, run, log, cli);
  }
}

function setHeartbeat(choice, run, log) {
  const enabled = choice === "on";
  const { heartbeat } = readJson(run, ["openwaifu", "doctor"]);
  if (heartbeat !== null && typeof heartbeat !== "boolean")
    throw Error("Update the OpenWaifu plugin before saving the Gateway heartbeat preference.");
  if (heartbeat !== enabled) {
    savePreference(run, log, { heartbeat: enabled });
    if (get(run, "plugins.entries.openwaifu.config.heartbeat") !== enabled)
      throw Error("Could not verify the saved heartbeat preference. Check the OpenClaw profile.");
  }
  const state = enabled ? "enabled" : "paused";
  let result;
  try { result = readJson(run, ["system", "heartbeat", enabled ? "enable" : "disable"]); }
  catch (error) {
    if (error.code === "NO_HEARTBEAT_JOB")
      throw Error("Heartbeat preference saved, but no default or migrated proactive job exists. Check openclaw automations list --all.");
    if (!error.status) throw error;
    return log("Heartbeat preference saved (" + state + "). Live change unconfirmed. Check the Gateway or start it to apply.");
  }
  if (result?.ok !== true || result.enabled !== enabled)
    throw Error("Heartbeat preference saved, but the Gateway did not confirm the change. Check openclaw gateway status.");
  log("Gateway heartbeat " + state + ". Saved across restarts. Agent schedules are unchanged.");
}

export function configure(args, run, log, cli, ask) {
  const [section, choice] = args;
  if (args.length > 2 || !Object.hasOwn(choices, section)) throw Error(configureHelp);
  if (["-h", "--help"].includes(choice)) return log(configureHelp);
  if (choice === undefined) {
    if (!ask) throw Error(configureHelp);
    return wizard(section, run, log, cli, ask);
  }
  const value = normalize(section, choice);
  if (!Object.hasOwn(choices[section], value)) throw Error(configureHelp);
  if (section === "heartbeat") return setHeartbeat(value, run, log);
  apply({ [section]: value }, run, log, cli);
}

function gateway(run, operation, params) {
  return readJson(run, ["gateway", "call", "webSearch." + operation, "--params", JSON.stringify(params),
    "--timeout", operation === "status" ? "5000" : "70000"]);
}

export function doctor(args, run, log) {
  const [test] = args;
  if (args.length && (args.length !== 1 || !["--test-search", "--test-exa"].includes(test))) throw Error(doctorHelp);
  const { agentId, mode, effectiveMode, spokenProgress } = hostReport(run);
  log("OpenWaifu native host ready. Live replies supported with an updated phone.");
  log("Streaming · " + modes[mode]);
  if (effectiveMode === "off" && mode !== "off")
    log("The selected agent’s model disables streaming. This agent receives final replies only.");
  if (typeof spokenProgress === "boolean") log("Spoken progress · " + (spokenProgress ? "on" : "off") + (mode === "off" ? " (streaming disabled)" : ""));
  const state = exaState(run);
  if (state !== "absent") log("Exa MCP · " + state);
  if (test === "--test-exa") {
    if (state !== "enabled") throw Error("Run openwaifu configure search exa first.");
    const probe = readJson(run, ["mcp", "probe", exaName]);
    if (!probe?.servers?.[exaName] || !probe.tools?.some(name => /(?:^|__)web_search_exa$/.test(name)))
      throw Error("Exa did not offer web_search_exa.");
    return log("Exa MCP offered web_search_exa. No search query was sent.");
  }

  if (typeof agentId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(agentId))
    throw Error("No valid default OpenWaifu agent. Check openclaw agents list.");
  let status;
  try { status = gateway(run, "status", { agentId }); }
  catch {
    if (test) throw Error("Cannot reach search settings. Check the Gateway and its permissions before testing.");
    const local = readJson(run, ["models", "status", "--agent", agentId]);
    const model = identifier(local?.resolvedDefault);
    const runtime = get(run, "agents")?.defaults?.models?.[model]?.agentRuntime?.id;
    log(`Agent ${agentId} · ${model} · configured runtime ${identifier(runtime)}`);
    log("Web search settings · " + searchSummary(get(run, "tools.web.search")));
    return log("Effective route unavailable. Check the Gateway and its permissions.");
  }
  const { model, route } = status ?? {};
  if (status?.agentId !== agentId || !model || !["managed", "native", "external", "disabled", "unavailable"].includes(route?.kind))
    throw Error("Cannot confirm the Gateway search route for this agent.");
  log(`Agent ${agentId} · ${identifier(model.provider)}/${identifier(model.id)} · runtime ${identifier(model.runtime)}`);
  const provider = identifier(route.provider);
  log("Web search route · " + route.kind + (route.provider ? " · " + provider : ""));
  const entry = status.providers?.find(row => row.id === route.provider);
  if (route.kind === "managed" && !entry?.configured) log("Provider setup is missing or unresolved. Check openclaw configure --section web.");
  if (route.kind === "disabled") log(status.enabled === false ? "Disabled in this profile." : "Disabled by tool policy.");
  if (route.kind === "external" && !test) {
    log("This is the agent default. Chats using the built-in OpenClaw runtime can use a different route.");
    log("Profile web search · " + searchSummary(get(run, "tools.web.search")));
  }
  if (route.kind === "native" || route.kind === "external") log("Test search in a chat with this agent and ask for source links.");
  if (!test) return;
  if (route.kind !== "managed" || !route.testable || provider === "unknown" || !entry?.configured)
    throw Error("No testable managed search route. No query was sent.");
  log("Testing the managed provider with one OpenClaw query. Normal provider limits and charges apply.");
  // The Gateway only accepts an explicit test provider if the user pinned it.
  const result = gateway(run, "test", { agentId, query: "OpenClaw",
    ...(status.testProvider?.id === provider && { providerId: provider }) });
  if (result?.provider !== provider || result.status !== "ok" || !(result.results?.length || result.content?.trim()))
    throw Error("The selected provider did not return a verified search response. Check the provider and Gateway settings.");
  log("Search verified with " + provider + (Number.isFinite(result.latencyMs) ? " in " + result.latencyMs + " ms." : "."));
}
