import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { listAgentIds, resolveAgentConfig, tryResolveDefaultAgentId } from "openclaw/plugin-sdk/agent-scope-runtime";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { restoreHeartbeat } from "./heartbeat.mjs";
import { liveMode } from "./live.mjs";
import { agentLabel } from "./bridge.mjs";
import { hostDirectory, listPhones, parseTarget, startHosts } from "./hosts.mjs";
import { choosePhone } from "./revoke.mjs";
import { configuredNotifier } from "./notify.mjs";
import { onboard, scanPayload, showPairingWindow, terminalQr } from "./pairing.mjs";
import { createChannel, createHostStatus } from "./channel.mjs";
import { checkHost, resolveHost } from "./native.mjs";

const descriptor = { name: "openwaifu", description: "Pair and manage OpenWaifu phones", hasSubcommands: true };

function routing(config) {
  const agentIds = listAgentIds(config);
  const selected = config.plugins?.entries?.openwaifu?.config?.agentId
    ?? config.agents?.defaults?.systemAgent?.agentId ?? tryResolveDefaultAgentId(config);
  // Keep pinned connections usable when there is no longer a valid default.
  return { agentId: agentIds.includes(selected) ? selected : undefined, agentIds };
}

async function rpc(...args) {
  const { callGatewayFromCli } = await import("openclaw/plugin-sdk/gateway-runtime");
  return callGatewayFromCli(...args);
}

function registerCli({ program, config }, stateDir) {
  const command = program.command(descriptor.name).description(descriptor.description);
  const runHost = (dir, ...args) => promisify(execFile)(resolveHost(), args, {
    env: { OPENWAIFU_STATE_DIR: dir }, timeout: 10_000, windowsHide: true,
  });
  async function pair({ json = false, open, agent } = {}) {
    // Validate before replacing a pending code. Only the host chooses a route.
    const { agentId: defaultId, agentIds } = routing(config);
    const agentId = agent ?? defaultId;
    if (!agentIds.includes(agentId))
      throw Error((agent === undefined ? "No valid default OpenClaw agent. " : "Unknown OpenClaw agent ID. ") +
        (agentIds.length ? "Run openwaifu pair <id> with one of " + agentIds.join(", ") + "."
          : "Configure an agent first with openclaw agents add."));
    const named = hostDirectory(stateDir, agent);
    const dir = agent === defaultId && !existsSync(named) ? stateDir : named;
    const { stdout } = await runHost(dir, "pair", ...(agent === undefined ? [] : ["--agent", agent]));
    const pairing = JSON.parse(stdout);
    const label = await agentLabel({ rpc, agentId, agent: resolveAgentConfig(config, agentId) });
    if (label) pairing.label = label;
    if (json) {
      process.stdout.write(JSON.stringify(pairing) + "\n");
      return;
    }
    const { renderQrTerminal, renderQrPngBase64 } = await import("openclaw/plugin-sdk/media-runtime");
    const phones = await listPhones(stateDir);
    const grants = await Promise.all(phones.filter(phone => hostDirectory(stateDir, phone.agent) === dir)
      .map(phone => phone.grant(defaultId, agentIds).catch(() => null)));
    const count = grants.filter(grant => grant?.agentId === agentId).length;
    const expires = new Date(pairing.expires * 1000).toLocaleTimeString();
    const scan = scanPayload(pairing);
    const appleTerminal = process.env.TERM_PROGRAM === "Apple_Terminal";
    const qr = terminalQr(await renderQrTerminal(scan, { small: true }), { appleTerminal });
    process.stdout.write(
      (count ? "Reusing the Iroh endpoint for " + agentId + ". " + count + " phone" +
        (count === 1 ? "" : "s") + " already paired. Each phone has its own conversation.\n" : "") +
      "Scan in OpenWaifu to grant this phone access to agent " + agentId + " and its tools.\n" +
      (dir !== stateDir ? "To add another agent, swipe up to the last page in the app.\n" : "") +
      "Keep this code private. It works once and expires at " + expires + ".\n" +
      (configuredNotifier(config)
        ? "For reply alerts, turn on Notifications in this agent’s settings on your phone."
        : "Reply alerts are off on this host. Set plugins.entries.openwaifu.config.pushRelay to enable them.") +
      "\n\n" + qr + "\n",
    );
    const localTerminal = process.stdout.isTTY && appleTerminal
      && !process.env.SSH_CONNECTION && !process.env.SSH_TTY;
    if (process.platform === "darwin" && (open ?? localTerminal)) {
      try {
        const png = await renderQrPngBase64(scan, { scale: 9, marginModules: 4 });
        await showPairingWindow(png, pairing, dir);
      } catch {
        process.stderr.write("Could not show the Mac pairing window. Scan the terminal code above.\n");
      }
    }
  }
  command.command("doctor").description("Check the native host without creating pairing state")
    .option("--json", "Print host readiness and live reply support as JSON")
    .action(({ json }) => {
      const report = checkHost();
      const mode = liveMode(config);
      const { agentId } = routing(config);
      const settings = config.plugins?.entries?.openwaifu?.config;
      process.stdout.write((json ? JSON.stringify({
        host: "ready", stateDir: dirname(stateDir), streaming: true, mode, effectiveMode: liveMode(config, agentId),
        spokenProgress: settings?.spokenProgress !== false, agentId, heartbeat: settings?.heartbeat ?? null,
      }) : report) + "\n");
    });
  const pairing = command.command("pair").description("Display a one-time OpenWaifu QR code")
    .argument("[agent-id]", "Pair a specific OpenClaw agent by ID")
    .option("--agent <id>", "Bind this phone to a configured OpenClaw agent")
    .option("--open", "Also show a full-size QR window on this Mac")
    .option("--no-open", "Only display the terminal QR code")
    .option("--json", "Print the sensitive QR payload as JSON")
    .action((id, options) => {
      if (id !== undefined && options.agent !== undefined) throw Error("Specify only one OpenClaw agent ID.");
      return pair({ ...options, agent: id ?? options.agent });
    });
  // Commander normally lets the last instance win, including negated options.
  const seen = new Set();
  for (const flag of ["agent", "open", "no-open", "json"]) {
    pairing.on("option:" + flag, () => {
      const key = flag === "no-open" ? "open" : flag;
      if (seen.has(key)) throw Error("Specify only one --" + key + " option.");
      seen.add(key);
    });
  }
  command.command("onboard").description("Run OpenClaw onboarding, then display a pairing QR")
    .argument("[args...]", "OpenClaw onboarding arguments after --")
    .action(args => onboard(args));
  command.command("devices").description("List paired phone targets for all agents")
    .option("--sessions", "Print the corresponding OpenClaw session keys")
    .action(async ({ sessions }) => {
      const lines = [];
      const phones = await listPhones(stateDir);
      const { agentId, agentIds } = routing(config);
      for (const entry of phones) {
        if (!sessions) lines.push(entry.target);
        else {
          try {
            lines.push((await entry.grant(agentId, agentIds)).sessionKey);
          } catch {
            process.stderr.write("Cannot resolve session for " + entry.target + ". Check the grant and agent configuration.\n");
            process.exitCode = 1;
          }
        }
      }
      if (!phones.length) lines.push("No paired phones.");
      if (lines.length) process.stdout.write(lines.join("\n") + "\n");
    });
  command.command("revoke [phone]").description("Choose a paired phone or immediately revoke an exact target")
    .action(async phone => {
      if (phone === undefined) {
        const phones = await listPhones(stateDir);
        if (!phones.length) {
          process.stdout.write("No paired phones.\n");
          return;
        }
        if (!process.stdin.isTTY || !process.stdout.isTTY)
          throw Error("Use an interactive terminal or provide an exact target from openwaifu devices.");
        const { createClackPrompter } = await import("openclaw/plugin-sdk/setup-runtime");
        phone = await choosePhone(phones, routing(config).agentId, id => resolveAgentConfig(config, id), createClackPrompter());
        if (!phone) {
          process.stdout.write("No connections revoked.\n");
          return;
        }
      }
      const target = parseTarget(phone);
      if (!target) throw Error("Use a phone target from openclaw openwaifu devices");
      await runHost(hostDirectory(stateDir, target.agent), "revoke", target.phone);
      process.stdout.write("Phone revoked.\n");
    });
}

export default definePluginEntry({
  id: "openwaifu",
  name: "OpenWaifu",
  description: "Direct messages to paired OpenWaifu phones with optional self-hosted notifications.",
  register(api) {
    const stateDir = () => join(api.runtime.state.resolveStateDir(), "openwaifu");
    if (["cli-metadata", "discovery", "full"].includes(api.registrationMode))
      api.registerCli(context => registerCli(context, stateDir()), { descriptors: [descriptor] });
    if (["cli-metadata", "tool-discovery"].includes(api.registrationMode)) return;
    const hostStatus = createHostStatus();
    api.registerChannel({ plugin: createChannel({ stateDir, routing, rpc, hostStatus }) });
    if (api.registrationMode !== "full") return;
    // The service reads its settings from each start context. Mark this subtree
    // hot so OpenClaw needn't rebuild the plugin and create Windows symlinks.
    const settingsPrefix = "plugins.entries.openwaifu.config";
    api.registerReload({ hotPrefixes: [settingsPrefix] });
    let bridge, heartbeat;
    api.registerService({
      id: "openwaifu",
      reload: { configPrefixes: [settingsPrefix, "channels.openwaifu", "agents"] },
      async start(ctx) {
        heartbeat?.abort();
        heartbeat = new AbortController();
        void restoreHeartbeat(ctx.config.plugins?.entries?.openwaifu?.config?.heartbeat, rpc, ctx.logger, heartbeat.signal);
        hostStatus.stop();
        if (ctx.config.channels?.openwaifu?.enabled === false) return;
        const status = hostStatus.start();
        const onAddress = address => {
          if (process.env.OPENWAIFU_LOOPBACK === "1") ctx.logger.info("OpenWaifu loopback " + address);
        };
        try {
          bridge = await startHosts({
            binary: resolveHost(), stateDir: join(ctx.stateDir, "openwaifu"),
            config: ctx.config, ...routing(ctx.config), agentFor: id => resolveAgentConfig(ctx.config, id),
            loopback: process.env.OPENWAIFU_LOOPBACK === "1",
            events: api.runtime.events, rpc,
            complete: params => api.runtime.llm.complete(params),
            ambientAgent: ctx.config.agents?.defaults?.systemAgent?.agentId ?? tryResolveDefaultAgentId(ctx.config),
            logger: ctx.logger, onAddress,
            onFailure(error) {
              if (status.fail()) ctx.serviceHealth?.reportFailure(error);
            },
          });
          status.ready();
        } catch (error) {
          status.fail();
          throw error;
        }
        onAddress(bridge.address);
        if (process.env.OPENWAIFU_LOOPBACK === "1")
          ctx.logger.info("OpenWaifu settings streaming=" + liveMode(ctx.config) +
            " spokenProgress=" + (ctx.config.plugins?.entries?.openwaifu?.config?.spokenProgress !== false));
      },
      async stop() {
        hostStatus.stop();
        heartbeat?.abort();
        await bridge?.close();
        bridge = undefined;
      },
    });
  },
});
