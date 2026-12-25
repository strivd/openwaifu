import { setTimeout as delay } from "node:timers/promises";
import { readJson } from "./setup.mjs";

export function gatewayStatus(run) {
  const status = readJson(run, ["gateway", "status", "--timeout", "3000"]);
  if (typeof status?.rpc?.ok !== "boolean") throw Error("Cannot confirm Gateway status. Check openclaw gateway status.");
  return status;
}

// Read this before changing the plugin. An unavailable Gateway is never
// permission to reinstall a service or restart a different profile.
export function beforeChange(run) {
  const status = gatewayStatus(run);
  const { config, rpc, port, service } = status;
  if (process.env.OPENCLAW_GATEWAY_URL || readJson(run, ["config", "get", "gateway.mode"]) !== "local" ||
      (config?.daemon?.path && config.daemon.path !== config.cli?.path) ||
      (rpc.url && !/^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/i.test(rpc.url)) ||
      (!rpc.ok && (!service || typeof service.loaded !== "boolean" || port?.status === "busy" || service.runtime?.status === "running")))
    throw Error("Cannot confirm the local Gateway for this profile. Check openclaw gateway status --deep.");
  if (rpc.ok && !/(?:^|\s)--safe(?:\s|$)/.test(run(["gateway", "restart", "--help"], true)))
    throw Error("OpenClaw does not advertise safe Gateway restart. Update OpenClaw before changing the plugin.");
  return status;
}

export function checkChannel(run) {
  let report;
  try { report = readJson(run, ["gateway", "call", "channels.status", "--timeout", "4000"]); }
  catch { throw Error("Cannot confirm the Gateway channel. Run openwaifu onboard before pairing."); }
  const account = report?.channelAccounts?.openwaifu?.find(a => a.accountId === "default");
  if (report?.channels?.openwaifu?.running !== true || account?.running !== true || account.lastError)
    throw Error("OpenWaifu channel is not ready. Check openclaw channels status and openwaifu doctor before pairing.");
}

// A successful restart request can just mean "queued". The old process
// answering RPC is not proof that the new plugin has started.
export async function activate({ run, log, pause = delay, claw }, previous) {
  let pid;
  if (previous?.rpc.ok) {
    log("Requesting a safe Gateway restart to activate OpenWaifu. Waiting for active work to drain.");
    const result = readJson(run, ["gateway", "restart", "--safe"]);
    pid = result?.restart?.pid;
    if (result?.ok !== true || result.restart?.ok === false || !Number.isSafeInteger(pid) || pid <= 0)
      throw Error("Safe restart was not confirmed. Check " + claw + " gateway status --deep.");
  }
  const deadline = Date.now() + 90000;
  for (let attempt = 0; attempt < 45 && Date.now() < deadline; attempt++) {
    if (attempt || pid) await pause(2000);
    try {
      if (pid) {
        const current = readJson(run, ["gateway", "call", "status", "--timeout", "4000"])?.pid;
        if (!Number.isSafeInteger(current) || current <= 0 || current === pid) continue;
        pid = undefined;
      }
      checkChannel(run);
      log("Gateway ready. OpenWaifu channel running.");
      return true;
    } catch { /* The listener and the channel may come up separately. */ }
  }
  throw Error("Gateway restart or OpenWaifu readiness is unconfirmed. Check " + claw + " gateway status --deep and run openwaifu onboard when ready.");
}
