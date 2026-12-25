// Astra needs an embedded runtime hint on fresh profiles. The OAuth probe
// determines which model can actually become the default.
const chatgpt = { name: "ChatGPT", provider: "openai", model: "openai/gpt-6-astra" };
const grok = { name: "Grok", provider: "xai" };

export function readJson(run, args) {
  const stdout = run([...args, "--json"], true);
  try {
    return JSON.parse(stdout);
  } catch {
    throw Error("Unexpected OpenClaw output from " + args.slice(0, 2).join(" ") + ". Check your OpenClaw version.");
  }
}

export function agents(run) {
  const list = readJson(run, ["agents", "list"]);
  if (!Array.isArray(list) || !list.every(agent => typeof agent?.id === "string"))
    throw Error("Cannot read OpenClaw agents. Check openclaw agents list.");
  return list;
}

export function initializeMain(run) {
  run(["setup", "--baseline"]);
  const roster = agents(run);
  if (!roster.some(agent => agent.id === "main"))
    throw Error("Baseline setup did not create main. Review openclaw agents list before continuing.");
  return roster;
}

function checkFlags(run, command, flags) {
  const help = run([...command, "--help"], true);
  const supported = new Set(help?.match(/--[a-z][a-z-]*/g));
  if (!flags.every(flag => supported.has(flag)))
    throw Error("This OpenClaw version does not support the required " + command.join(" ") +
      " options. Update OpenClaw before continuing.");
}

export function oauthProfiles(run, agent, provider) {
  const data = readJson(run, ["models", "auth", "list", "--agent", agent, "--provider", provider]);
  if (!Array.isArray(data?.profiles) || data.agentId !== agent || data.provider !== provider)
    throw Error("Could not confirm the agent and provider in openclaw models auth list.");
  return data.profiles.filter(p => p?.provider === provider && p.type === "oauth");
}

function signedInProfile(before, after) {
  const changed = after.filter(p => !before.some(old => old.id === p.id && old.expiresAt === p.expiresAt));
  // Some login methods can return normally on cancellation. A pre-existing
  // account alone is not evidence that this attempt saved credentials.
  const profile = changed.length === 1 ? changed[0] : null;
  if (!profile || !safeProfile(profile.id))
    throw Error("Could not identify one saved OAuth sign-in to test. Check openclaw models auth list.");
  return profile.id;
}

// OpenClaw checks for missing runtime plugins during login, even without
// --set-default. Select the embedded runtime before it tries to install Codex.
function prepareChatGPT(run) {
  const path = "agents.defaults.models[" + chatgpt.model + "]";
  const readModel = () => readJson(run, ["config", "get", "agents"])?.defaults?.models?.[chatgpt.model];
  const previous = readModel();
  if (previous?.agentRuntime != null) return;
  run(["config", "set", path + ".agentRuntime.id", "openclaw"]);
  return () => {
    // Leave concurrent edits and any settings predating sign-in intact.
    const current = readModel();
    if (current?.agentRuntime?.id !== "openclaw" || Object.keys(current.agentRuntime).length !== 1) return;
    const newEntry = previous == null && Object.keys(current).length === 1;
    run(["config", "unset", newEntry ? path : path + ".agentRuntime"]);
  };
}

function checkedModel(provider, model, expected) {
  const family = provider === "openai" ? /^openai\/gpt-[a-z0-9][a-z0-9._-]*$/ : /^xai\/grok-[a-z0-9][a-z0-9._-]*$/;
  if (typeof model !== "string" || !family.test(model) || (expected && model !== expected))
    throw Error("OpenClaw did not confirm the requested subscription model. Check the configured model order.");
  return model;
}

function verifyAccount(run, agent, provider, profile, expected) {
  // Generic inference can silently rotate accounts. OpenClaw's scoped auth
  // probe pins a user-selected credential and disables model fallbacks.
  let status;
  try {
    status = readJson(run, ["models", "status", "--agent", agent, "--probe",
      "--probe-provider", provider, "--probe-profile", profile]);
  } catch (error) {
    // Only this preflight refusal is safe to retry. A failed or ambiguous
    // provider call must never result in a second charge.
    if (error.code !== "GATEWAY_OWNS_STATE") throw error;
    const params = JSON.stringify({ agentId: agent, provider, profileId: profile });
    const response = readJson(run, ["gateway", "call", "models.probe", "--params", params, "--timeout", "30000"]);
    const result = Array.isArray(response?.results) && response.results.length === 1 ? response.results[0] : null;
    // OpenClaw 2026.9.9 exposes the model only in its per-profile display label.
    if (response?.provider !== provider || response.status !== "ok" || result?.profileId !== profile ||
        result.status !== "ok" || typeof result.label !== "string" || !result.label.includes(" · "))
      throw Error("The Gateway did not confirm the selected account and model.");
    return checkedModel(provider, result.label.split(" · ").at(-1), expected);
  }
  const results = status?.auth?.probes?.results;
  const result = Array.isArray(results) && results.length === 1 ? results[0] : null;
  if (status?.agentId !== agent || result?.status !== "ok" || result.source !== "profile" ||
      result.mode !== "oauth" || result.profileId !== profile || result.provider !== provider)
    throw Error("OpenClaw did not confirm the selected OAuth account.");
  return checkedModel(provider, result.model, expected);
}

const safeProfile = id => typeof id === "string" && /^[\w][\w.:@+-]*$/.test(id);

function makePrimary(run, log, { agent, original, model, provider, profile, explicit, fresh, confirmAgain }) {
  // The immediate path just verified the default. Only the menu waits
  // for another decision before applying that verified account.
  if (confirmAgain) {
    const active = agents(run).filter(a => a.isDefault);
    if (active.length !== 1 || active[0].id !== agent || active[0].model !== original)
      throw Error("The default agent or model changed. Review openclaw agents list and retry.");
  }
  const settings = () => readJson(run, ["config", "get", "agents"]);
  const config = settings();
  const entry = config.entries?.[agent];
  const enableStreaming = fresh || explicit;
  const models = { [model]: { agentRuntime: { id: "openclaw" }, ...(enableStreaming && { streaming: true }) } };
  // Merge only these fields. Keep fallbacks, other models, aliases and unrelated agents.
  const change = { defaults: { model: { primary: model }, models } };
  if (entry) {
    const override = {};
    if (entry.model != null) override.model = { primary: model };
    if (entry.models?.[model]?.agentRuntime != null || (enableStreaming && entry.models?.[model] != null)) override.models = models;
    if (entry.runtime?.type === "acp") override.runtime = { type: "embedded", acp: null };
    if (Object.keys(override).length) change.entries = { [agent]: override };
  }
  // A fresh wizard registers the plugin after OAuth. An explicit switch
  // updates both settings in the same validated merge as the model.
  const patch = JSON.stringify({ agents: change, ...(explicit && {
    plugins: { entries: { openwaifu: { config: { streaming: "full" } } } },
  }) });
  const command = ["config", "patch", "--stdin"];
  run([...command, "--dry-run"], true, patch);

  const scope = ["--agent", agent, "--provider", provider];
  const order = () => {
    const data = readJson(run, ["models", "auth", "order", "get", ...scope]);
    if (data?.agentId !== agent || data.provider !== provider ||
        !(data.order === null || (Array.isArray(data.order) && data.order.every(safeProfile))))
      throw Error("Cannot verify the account preference for this agent.");
    return data.order ?? [];
  };
  const previous = order();
  const prefer = ids => run(["models", "auth", "order", ids.length ? "set" : "clear", ...scope, ...ids], true);
  const changed = previous[0] !== profile;
  try {
    if (changed) {
      prefer([profile, ...previous.filter(id => id !== profile)]);
      if (order()[0] !== profile) throw Error("OpenClaw did not select the verified account.");
    }
    run(command, true, patch);
  } catch (error) {
    try {
      if (changed && order()[0] === profile) prefer(previous);
    } catch {
      log("Could not restore the previous account order. Review openclaw models auth order get.");
    }
    throw error;
  }
  const after = settings();
  const target = after.entries?.[agent];
  const primary = value => typeof value === "string" ? value : value?.primary;
  const selected = agents(run).filter(a => a.isDefault);
  if (primary(after.defaults?.model) !== model || after.defaults?.models?.[model]?.agentRuntime?.id !== "openclaw" ||
      (enableStreaming && (after.defaults?.models?.[model]?.streaming !== true || target?.models?.[model]?.streaming === false)) ||
      (target?.model && primary(target.model) !== model) || target?.runtime?.type === "acp" ||
      (target?.models?.[model]?.agentRuntime?.id ?? "openclaw") !== "openclaw" ||
      selected.length !== 1 || selected[0].id !== agent || selected[0].model !== model || order()[0] !== profile)
    throw Error("Could not confirm the saved default, runtime and account. Review the configuration backup before retrying.");
  if (explicit) log("Full OpenWaifu streaming enabled. Draft replies can change and activity summaries may use quota.");
  log("OpenClaw default model set to " + model + ". Native OpenClaw runtime and preferred account confirmed for " + agent + ".");
}

export function signIn(alias, setDefault, run, log, { login = false, fresh = false, roster = agents(run) } = {}) {
  const choice = ["openai", "chatgpt"].includes(alias) ? chatgpt : grok;
  const { provider, name } = choice;
  const defaults = roster.filter(a => a.isDefault);
  const agent = defaults.length === 1 ? defaults[0].id : undefined;
  if (!agent || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(agent))
    throw Error("Cannot identify the default agent. Check openclaw agents list.");
  checkFlags(run, ["models", "status"], ["--agent", "--probe", "--probe-provider", "--probe-profile", "--json"]);
  const before = oauthProfiles(run, agent, provider);
  const original = defaults[0].model;
  const expected = original?.startsWith(provider + "/") ? original.split("@")[0] : undefined;
  const reuse = !login && before.length > 0;
  if (reuse && (before.length !== 1 || !safeProfile(before[0].id)))
    throw Error("Cannot select a single OAuth account. Review openclaw models auth list or use --login.");
  let profile, model, undo;
  try {
    if (reuse) {
      profile = before[0].id;
      log("Testing the saved " + name + " subscription for " + agent + ". This uses account quota.");
    } else {
      checkFlags(run, ["models", "auth", "login"], ["--agent", "--provider", "--method"]);
      if (provider === "openai" && !roster.some(a => a.model))
        undo = prepareChatGPT(run);
      log("Sign in to " + name + " for agent " + agent + ". A short test prompt will use your account.");
      run(["models", "auth", "login", "--agent", agent, "--provider", provider, "--method", "oauth"]);
      profile = signedInProfile(before, oauthProfiles(run, agent, provider));
    }
    model = verifyAccount(run, agent, provider, profile, expected);
    if (undo && model !== chatgpt.model) {
      const restore = undo;
      undo = undefined;
      restore();
    }
    const active = agents(run).filter(a => a.isDefault);
    if (active.length !== 1 || active[0].id !== agent) throw Error("The default agent changed during sign-in. Check openclaw agents list.");
    if (active[0].model !== original) throw Error("The agent model changed during sign-in. Review openclaw agents list.");
  } catch (error) {
    try { undo?.(); } catch {
      log("Could not restore the previous runtime setting. Check openclaw config get agents.defaults.models.");
    }
    if (!profile) throw error;
    throw Error((reuse ? "Saved account verification failed. " : "Sign-in saved, but verification failed. ") + error.message +
      " Check openclaw models status before changing your default.");
  }
  log(name + " verified with " + model + " for " + agent + ".");

  const apply = () => makePrimary(run, log, { agent, original, model, provider, profile, explicit: !!setDefault, fresh, confirmAgain: typeof setDefault === "function" });
  if (typeof setDefault === "function") {
    // A menu sign-in can be declined after verification. Remove the temporary
    // runtime hint before waiting for that decision.
    undo?.();
    return setDefault({ agent, original, model, name, apply });
  }
  if (!original || setDefault) return apply();
  log("Kept the existing model for " + agent + ". Use --set-default to switch the OpenClaw default.");
}
