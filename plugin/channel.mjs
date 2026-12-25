import { readGrant } from "./grants.mjs";
import { hostDirectory, parseTarget } from "./hosts.mjs";

function phoneId(target) {
  return parseTarget(target)?.target;
}

function account(cfg, accountId) {
  const enabled = (accountId ?? "default") === "default" && cfg.channels?.openwaifu?.enabled !== false;
  return { accountId: accountId ?? "default", enabled, configured: enabled };
}

// Iroh is owned by the plugin service, not a Gateway account worker.
// Keep status scoped to this registration and ignore late exits after reload.
export function createHostStatus() {
  let current;
  return {
    start() {
      const state = current = { running: false };
      return {
        ready() {
          if (!state.lastError) state.running = true;
        },
        fail() {
          if (current !== state || state.lastError) return false;
          state.running = false;
          state.lastError = "OpenWaifu host failed. Check the Gateway logs.";
          return true;
        },
      };
    },
    stop() { current = undefined; },
    snapshot() {
      return current ? { ...current } : { running: false };
    },
  };
}

export function createChannel({ stateDir, routing, rpc, hostStatus = createHostStatus() }) {
  const grant = (cfg, target) => {
    const { phone, agent } = parseTarget(target);
    return readGrant({ stateDir: hostDirectory(stateDir(), agent), boundAgent: agent, ...routing(cfg) }, phone);
  };
  return {
    id: "openwaifu",
    meta: {
      id: "openwaifu", label: "OpenWaifu", selectionLabel: "OpenWaifu (Iroh)",
      docsPath: "https://github.com/strivd/openwaifu/tree/main/plugin",
      blurb: "Direct messages to paired OpenWaifu phones.", markdownCapable: true,
    },
    capabilities: { chatTypes: ["direct"] },
    status: {
      // Quick inspection reads defaultRuntime directly. Probes and older
      // Gateways build a snapshot instead. Neither path owns an account worker.
      get defaultRuntime() {
        return { accountId: "default", ...hostStatus.snapshot() };
      },
      buildAccountSnapshot: ({ account }) => ({
        ...account, ...(account.enabled ? hostStatus.snapshot() : { running: false }),
      }),
      buildChannelSummary: ({ snapshot }) => ({
        configured: snapshot.configured === true, running: snapshot.running === true,
        ...(snapshot.lastError ? { lastError: snapshot.lastError } : {}),
      }),
    },
    config: {
      listAccountIds: () => ["default"], resolveAccount: account, inspectAccount: account,
      isEnabled: entry => entry.enabled, isConfigured: entry => entry.configured,
    },
    messaging: {
      normalizeTarget: phoneId,
      targetResolver: { looksLikeId: raw => !!phoneId(raw), hint: "Use a phone ID from openclaw openwaifu devices" },
      async resolveOutboundSessionRoute({ cfg, target }) {
        const phone = phoneId(target);
        if (!phone) return null;
        const { sessionKey } = await grant(cfg, phone);
        return { sessionKey, baseSessionKey: sessionKey, recipientSessionExact: true,
          peer: { kind: "direct", id: phone }, chatType: "direct", from: "openwaifu:" + phone, to: phone };
      },
    },
    outbound: {
      deliveryMode: "gateway",
      resolveTarget({ to }) {
        const phone = phoneId(to);
        return phone ? { ok: true, to: phone } : { ok: false, error: Error("Expected an OpenWaifu phone ID") };
      },
      // Without this method the Gateway falls back to sending only the caption.
      async sendMedia() {
        throw Error("OpenWaifu only supports direct text messages to phones");
      },
      async sendText({ cfg, accountId, to, text, signal, assertDirectAdapterHandoff, silent, threadId, mediaUrl }) {
        const phone = phoneId(to);
        if (!phone || !account(cfg, accountId).enabled) throw Error("Invalid or disabled OpenWaifu target");
        if (silent || threadId != null || mediaUrl || typeof text !== "string" || !text.trim())
          throw Error("OpenWaifu only supports direct text messages");
        const { sessionKey } = await grant(cfg, phone);
        const call = async (method, params) => {
          signal?.throwIfAborted();
          assertDirectAdapterHandoff?.();
          return rpc(method, { json: true, timeout: "15000" }, params, { progress: false, signal });
        };
        const recheck = async () => {
          if ((await grant(cfg, phone)).sessionKey !== sessionKey) throw Error("OpenWaifu pairing changed");
        };
        // Commit once. The Gateway transcript listener owns push delivery.
        const inject = () => call("chat.inject", { sessionKey, message: text });
        let result;
        try {
          result = await inject();
        } catch (error) {
          // A new phone may not have sent its first message yet. Never retry
          // an ambiguous write or reset an existing conversation.
          if (error.gatewayCode !== "INVALID_REQUEST" || error.message !== "session not found") throw error;
          await recheck();
          await call("sessions.patch", { key: sessionKey });
          await recheck();
          result = await inject();
        }
        if (!result?.ok || !result.messageId) throw Error("OpenClaw did not confirm the message");
        return { channel: "openwaifu", messageId: result.messageId, target: { kind: "chat", id: phone } };
      },
    },
  };
}
