import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";

// Empty, legacy capability, or origin digest and capability.
const pushValue = /^(?:[0-9a-f]{64}(?::[0-9a-f]{64})?)?$/i;

// The native host atomically replaces this file on pair and push changes.
// A missing, damaged or unresolvable binding must never select another agent.
export async function readGrant({ stateDir, agentId, agentIds, boundAgent }, phone) {
  if (typeof phone !== "string" || !/^[a-f0-9]{64}$/.test(phone)) throw Error("Invalid phone");
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const path = join(stateDir, "phones", phone);
  const file = await open(path, flags)
    .catch(() => { throw Error("OpenWaifu phone is not paired"); });
  let raw;
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile()) throw Error("OpenWaifu phone is not paired");
    // Windows has no O_NOFOLLOW. Reject links and replaced files before reading.
    if (process.platform === "win32") {
      const entry = await lstat(path, { bigint: true });
      if (!entry.isFile() || entry.dev !== stat.dev || entry.ino !== stat.ino)
        throw Error("OpenWaifu phone is not paired");
    }
    raw = await file.readFile("utf8");
  } finally {
    await file.close();
  }
  let push = raw;
  let pinned;
  if (!pushValue.test(raw)) {
    let grant;
    try { grant = JSON.parse(raw); } catch { throw Error("Invalid OpenWaifu grant"); }
    if (typeof grant?.agentId !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(grant.agentId)
        || typeof grant.push !== "string" || !pushValue.test(grant.push))
      throw Error("Invalid OpenWaifu grant");
    pinned = grant.agentId;
    push = grant.push;
  }
  if (boundAgent && pinned !== boundAgent) throw Error("Wrong OpenWaifu agent");
  agentId = pinned ?? agentId;
  if (!agentId || (agentIds && !agentIds.includes(agentId)))
    throw Error(pinned ? "Paired OpenWaifu agent is no longer configured" : "No valid default OpenClaw agent");
  return { agentId, sessionKey: "agent:" + agentId + ":openwaifu:" + phone, push };
}
