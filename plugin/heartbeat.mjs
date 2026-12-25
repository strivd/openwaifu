import { setTimeout as delay } from "node:timers/promises";

// OpenClaw's heartbeat switch lives in the Gateway process. Restore it after
// startup without blocking the Gateway from opening its own RPC listener.
export async function restoreHeartbeat(enabled, rpc, logger, signal, wait = delay) {
  if (typeof enabled !== "boolean") return;
  for (const ms of [0, 500, 1000, 2000, 4000, 8000]) {
    if (signal.aborted) return;
    try {
      if (ms) await wait(ms, undefined, { signal });
      const result = await rpc("set-heartbeats", { json: true, timeout: "3000" }, { enabled },
        { progress: false, signal });
      if (signal.aborted) return;
      if (result?.ok === true && result.enabled === enabled) {
        logger.info("OpenWaifu restored Gateway heartbeat " + (enabled ? "enabled" : "paused"));
        return;
      }
    } catch (error) {
      if (error?.message?.includes("No converted/default proactive automation")) {
        if (!signal.aborted) logger.warn("OpenWaifu heartbeat preference saved, but no default or migrated proactive job exists. Check openclaw automations list --all.");
        return;
      }
      // The Gateway may still be starting. Never log RPC credentials.
    }
  }
  if (!signal.aborted) logger.warn("OpenWaifu could not restore Gateway heartbeat. Check openclaw gateway status.");
}
