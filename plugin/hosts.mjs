import { watch } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { startBridge } from "./bridge.mjs";
import { readGrant } from "./grants.mjs";

const agentId = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function hostDirectory(root, agent) {
  if (agent === undefined) return root;
  if (!agentId.test(agent)) throw Error("Invalid OpenClaw agent");
  return join(root, "agents", agent);
}

export function parseTarget(raw) {
  if (typeof raw !== "string") return;
  const match = /^(?:openwaifu:)?((?:([a-z0-9][a-z0-9_-]{0,63})\/)?([a-f0-9]{64}))$/i.exec(raw);
  if (match) return { target: match[1].toLowerCase(), agent: match[2]?.toLowerCase(), phone: match[3].toLowerCase() };
}

async function entries(dir) {
  return readdir(dir, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}

async function namedHosts(root) {
  const dirs = await entries(join(root, "agents"));
  return dirs.filter(entry => entry.isDirectory() && agentId.test(entry.name)).map(entry => entry.name).sort();
}

export async function listPhones(root) {
  const result = [];
  for (const agent of [undefined, ...await namedHosts(root)]) {
    const stateDir = hostDirectory(root, agent);
    const files = new Set((await entries(join(stateDir, "phones"))).filter(e => e.isFile()).map(e => e.name));
    for (const phone of files) {
      if (!/^[a-f0-9]{64}$/.test(phone)) continue;
      const ios = files.has(phone + ".ios"), android = files.has(phone + ".android");
      const platform = ios === android ? "Phone" : ios ? "iOS" : "Android";
      const target = agent ? agent + "/" + phone : phone;
      // Keep removed agents visible so the operator can revoke their grants.
      result.push({ target, phone, agent, platform,
        grant: (agentId, agentIds) => readGrant({ stateDir, agentId, agentIds, boundAgent: agent }, phone) });
    }
  }
  return result.sort((a, b) => a.target < b.target ? -1 : a.target > b.target ? 1 : 0);
}

// The app keys connections by Iroh host ID. Keep the default identity and
// start another endpoint only when a QR has been requested for that agent.
export async function startHosts(options) {
  const dir = join(options.stateDir, "agents");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const main = await startBridge(options);
  const active = new Map();
  let watcher, closed = false;
  async function refresh() {
    for (const agent of await namedHosts(options.stateDir)) {
      if (closed || active.has(agent) || !options.agentIds.includes(agent)) continue;
      const pending = startBridge({
        ...options, stateDir: hostDirectory(options.stateDir, agent), boundAgent: agent, agentId: agent,
      });
      active.set(agent, pending);
      pending.then(host => options.onAddress?.(host.address)).catch(error => {
        active.delete(agent);
        if (!closed) options.onFailure(error);
      });
    }
  }
  async function close() {
    closed = true;
    watcher?.close();
    await Promise.allSettled([main.close(), ...Array.from(active.values(), host => host.then(h => h.close()))]);
  }
  try {
    watcher = watch(dir, () => { void refresh().catch(options.onFailure); });
    watcher.on("error", options.onFailure);
    await refresh();
    // Include the named hosts present at startup in the readiness check.
    await Promise.allSettled(active.values());
    return { address: main.address, close };
  } catch (error) {
    await close();
    throw error;
  }
}
