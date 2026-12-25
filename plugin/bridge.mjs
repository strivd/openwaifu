import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { liveMode, makeNarrator, toolName, watchTurn } from "./live.mjs";
import { readGrant } from "./grants.mjs";
import { createImages, stripImageText } from "./images.mjs";
import { configuredNotifier, newAlertId } from "./notify.mjs";

const SESSION = /^agent:[a-z0-9][a-z0-9_-]{0,63}:openwaifu:([a-f0-9]{64})$/;
// Rust wraps the 6 MiB request with the authenticated phone ID and a newline.
const MAX_FRAME = 6 * 1024 * 1024 + 1024;
const MAX_RESPONSE = 4 * 1024 * 1024;
const MAX_TOOLS = 64;
const JPEG_PREFIX = "data:image/jpeg;base64,";

// OpenClaw can mark intermediate text on either a payload or a content block.
function hidden(part) {
  // Codex can persist a commentary segment with stopReason "stop" before
  // tools run. It must not claim the answer, notification or history row.
  return part.isReasoning || part.isReasoningSnapshot || part.isError || part.isCommentary ||
    part.openclawStreamFallback?.source === "segment" || part.openclawAsyncDelivery?.itemId ||
    part.phase === "commentary" || part.isCompactionNotice || part.isFallbackNotice || part.isStatusNotice;
}

function displayContent(message) {
  if (message.role === "assistant" && Array.isArray(message.openclawDisplayContent))
    return message.openclawDisplayContent;
  return message.content ?? message.text;
}

function messageText(message) {
  if (message?.role !== "assistant" && message?.role !== "user") return "";
  if (hidden(message)) return "";
  const content = displayContent(message);
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter(block => block?.type === "text" && typeof block.text === "string"
    && !hidden(block)).map(block => block.text).join("\n");
}

function toolCall(block) {
  return ["toolCall", "toolUse", "functionCall", "tool_call", "tool_use", "function_call"].includes(block?.type);
}

function finalAssistant(message) {
  if (message?.role !== "assistant" || hidden(message) ||
      ["error", "aborted", "toolUse", "tool_calls"].includes(message.stopReason)) return false;
  if (Array.isArray(message.content) && message.content.some(toolCall)) return false;
  const text = messageText(message).trim();
  return text !== "NO_REPLY" && text !== "HEARTBEAT_OK";
}

function proactive(message) {
  return message.openclawAutomation?.kind === "cron" || (message.provider === "openclaw" &&
    ["gateway-injected", "automation-result"].includes(message.model));
}

// A phone-originated turn can arrive through both the final RPC result and
// the committed transcript. Proactive turns only need a transcript event.
function notifications(options) {
  const { notifier } = options;
  const seen = new Map();
  const unmatched = new Map();

  function remember(key, alert) {
    if (!key) return;
    seen.set(key, alert);
    if (seen.size > 1024) seen.delete(seen.keys().next().value);
  }

  function deliver(sessionKey, phone, text, runId, messageId, source) {
    const run = runId && sessionKey + ":run:" + runId;
    const message = messageId && sessionKey + ":message:" + messageId;
    let prior = seen.get(run) ?? seen.get(message);

    // Only an RPC and a transcript without a run ID need a text match.
    // Scheduled and injected messages can legitimately repeat a direct reply.
    const fallback = source === "rpc" || (source === "transcript" && !run);
    const fingerprint = fallback && createHash("sha256").update(sessionKey + text).digest("hex");
    if (!prior && fingerprint) {
      const candidate = unmatched.get(fingerprint);
      if (candidate && candidate.source !== source && candidate.until > Date.now()) prior = candidate;
    }

    const alert = prior ?? { id: newAlertId(), source, fingerprint, until: Date.now() + 30_000 };
    remember(run, alert);
    remember(message, alert);
    if (prior) {
      // Consume the fallback even when the two events matched by run ID.
      if (source !== prior.source && unmatched.get(prior.fingerprint) === prior)
        unmatched.delete(prior.fingerprint);
      return prior.id;
    }
    if (fingerprint) {
      unmatched.set(fingerprint, alert);
      if (unmatched.size > 256) unmatched.delete(unmatched.keys().next().value);
    }
    void readGrant(options, phone).then(grant => {
      // A late transcript or reply may belong to an earlier pairing.
      const scoped = notifier.scope + ":";
      if (grant.sessionKey !== sessionKey || !grant.push.startsWith(scoped)) return;
      const capability = grant.push.slice(scoped.length);
      if (/^[0-9a-f]{64}$/i.test(capability)) return notifier.send(capability, text, alert.id);
    }).catch(() => {}); // Revocation, disabled push or relay failure cannot fail chat.
    return alert.id;
  }
  return {
    reply: (key, phone, text, runId) => deliver(key, phone, text, runId, undefined, "rpc"),
    transcript(update) {
      const key = update.target?.sessionKey ?? update.sessionKey;
      const phone = typeof key === "string" && SESSION.exec(key)?.[1];
      const { message } = update;
      if (!phone || !finalAssistant(message)) return;
      const preview = stripImageText(messageText(message));
      if (!preview.trim()) return;
      deliver(key, phone, preview, update.runId ?? message.__openclaw?.runId ?? message.openclawAutomation?.runId,
        update.messageId, proactive(message) ? "proactive" : "transcript");
    },
  };
}

function visibleTool(part) {
  return part && !hidden(part) && !part.hideFromChannelProgress && !part.suppressChannelProgress;
}

// When the Gateway projects activity, even an empty items list is
// authoritative. Never reconstruct a suppressed call from its result.
function historyTools(message, activity) {
  const items = activity?.get(message.__openclaw?.id);
  const allowed = activity && new Map((Array.isArray(items) ? items : [])
    .filter(item => visibleTool(item) && item.kind === "tool" && item.toolCallId)
    .map(item => [item.toolCallId, item.name]));
  const names = new Set();
  for (const block of message.content) {
    if (!toolCall(block) || !visibleTool(block)) continue;
    const name = toolName(block.name ?? block.toolName);
    const id = block.id ?? block.toolCallId ?? block.tool_call_id ?? block.toolUseId ?? block.tool_use_id;
    if (name && (!allowed || allowed.get(id) === name)) names.add(name);
    if (names.size === MAX_TOOLS) break;
  }
  return names;
}

// Tool labels must never crowd a complete reply out of the transport.
function attachTools(row, tools, remaining) {
  const extra = Buffer.byteLength(',"tools":' + JSON.stringify(tools));
  if (extra > remaining) return 0;
  row.tools = tools;
  return extra;
}

async function history(rpc, sessionKey, signal, images) {
  const messages = [];
  let sessionId, offset = 0, bytes = 16, answer;
  function finishAnswer() {
    if (answer?.tools.length) bytes += attachTools(answer.row, answer.tools, MAX_RESPONSE - bytes);
    answer = undefined;
  }
  // Offsets count backwards from the newest message. Pages are chronological.
  for (let page = 0; page < 20; page++) {
    const result = await rpc("chat.history", { json: true, timeout: "15000" }, {
      sessionKey, limit: 1000, offset, maxBytes: MAX_RESPONSE, maxChars: 500_000,
    }, { progress: false, signal });
    if (!Array.isArray(result.messages) || (page && result.sessionId !== sessionId))
      throw new Error("Session changed while reading history");
    sessionId = result.sessionId;
    const activity = Array.isArray(result.activity)
      ? new Map(result.activity.filter(entry => entry?.messageId).map(entry => [entry.messageId, entry.items])) : undefined;
    for (let i = result.messages.length - 1; i >= 0; i--) {
      const message = result.messages[i];
      if (message?.role !== "assistant" && message?.role !== "user") continue;
      const runId = message.__openclaw?.runId ?? message.runId;
      // Walking newest first, calls precede their answer on the same or
      // an older page. Stop at a question, another answer or a failed run.
      if (message.role === "assistant" && !message.isError && !["error", "aborted"].includes(message.stopReason)) {
        if (hidden(message)) continue;
        if (Array.isArray(message.content) && message.content.some(toolCall)) {
          if (answer && runId === answer.runId && visibleTool(message)) {
            const names = historyTools(message, activity);
            answer.tools = [...new Set([...names, ...answer.tools])].slice(0, MAX_TOOLS);
          }
          continue;
        }
      }
      finishAnswer();
      if (hidden(message) || (message.role !== "user" && !finalAssistant(message))) continue;
      const content = displayContent(message);
      const blocks = Array.isArray(content) ? content.filter(block => block && !hidden(block)) : [];
      const row = { role: message.role, ...images.collect(sessionKey, message, blocks, messageText(message)) };
      if (!row.text.trim() && !row.images) continue;
      bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
      if (bytes > MAX_RESPONSE) return { messages: messages.reverse() };
      messages.push(row);
      if (row.role === "assistant" && !proactive(message)) answer = { row, runId, tools: [] };
    }
    if (!result.hasMore || !Number.isSafeInteger(result.nextOffset) || result.nextOffset <= offset) break;
    offset = result.nextOffset;
  }
  finishAnswer();
  return { messages: messages.reverse() };
}

// A display hint is never a selector. The service and the CLI resolve the
// same configured agent, regardless of the visual chosen on the phone.
export function displayLabel(value) {
  if (typeof value !== "string" || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(value)) return;
  const label = value.trim();
  if (label && Buffer.byteLength(label) <= 64) return label;
}

// Use the same identity on the initial pairing code and subsequent refreshes.
// Only return the display name, never a local avatar path or other metadata.
export async function agentLabel({ rpc, agentId, agent }, signal) {
  const configured = displayLabel(agent?.identity?.name);
  if (configured) return configured;
  try {
    const identity = await rpc("agent.identity.get", { json: true, timeout: "5000" },
      { agentId }, { progress: false, signal });
    if (identity?.agentId === agentId && identity.nameSource !== "default") {
      const name = displayLabel(identity.name);
      if (name) return name;
    }
  } catch { /* The Gateway can be offline when the CLI prints a pairing code. */ }
  return displayLabel(agent?.name);
}

// Rust has validated the JPEG bytes. Keep the two wire shapes disjoint here
// as well so a malformed photo turn can never become a text-only RPC.
function chatAttachments(request) {
  let images;
  if (request.type === "photos") {
    images = request.images;
    if ("image" in request || !Array.isArray(images) || images.length < 2 || images.length > 4)
      throw new Error("Invalid photo request");
  } else {
    if ("images" in request) throw new Error("Invalid photo request");
    images = request.image === undefined ? [] : [request.image];
  }
  return images.map((image, index) => {
    if (typeof image !== "string" || !image.startsWith(JPEG_PREFIX) || image.length === JPEG_PREFIX.length)
      throw new Error("Invalid photo");
    return {
      type: "image", mimeType: "image/jpeg", fileName: images.length > 1 ? `photo-${index + 1}.jpg` : "photo.jpg",
      content: image.slice(JPEG_PREFIX.length),
    };
  });
}

export function createGateway(options) {
  const { rpc, notifier } = options;
  const images = createImages(options);
  const push = notifier && notifications(options);
  return {
    onTranscript: push?.transcript,
    async request({ phone, request, stream }, signal, onUpdate) {
      const { agentId, sessionKey, push: grant } = await readGrant(options, phone);
      if (request.type === "identity") {
        const agent = options.agentFor?.(agentId);
        return { label: await agentLabel({ rpc, agentId, agent }, signal) ?? null };
      }
      if (request.type === "history") return history(rpc, sessionKey, signal, images);
      if (request.type === "image") return images.read(sessionKey, request.id, signal, agentId);
      if (request.type !== "chat" && request.type !== "photos") return { error: "Unsupported request" };
      // A phone going to sleep closes the preview socket. An opted-in
      // turn can still finish over push within the existing RPC timeout.
      // Delivery re-reads the grant and session before sending the preview.
      const canNotify = push && grant.startsWith(notifier.scope + ":");
      if (!canNotify) signal?.throwIfAborted();
      const attachments = chatAttachments(request);
      const id = randomUUID();
      const mode = liveMode(options.config, agentId);
      // Serialize grant checks and writes, capping optional traffic well
      // below the transport budget. Always reserve room for the final reply.
      let pending = Promise.resolve(), invalid = false, bytes = 0, count = 0;
      function emit(update) {
        const size = Buffer.byteLength(JSON.stringify(update)) + 1;
        if (invalid || signal?.aborted || size > 60 * 1024 || count >= 800 || bytes + size > 3 * 1024 * 1024) return;
        count++;
        bytes += size;
        pending = pending.then(async () => {
          if (invalid || signal?.aborted) return;
          if ((await readGrant(options, phone)).sessionKey !== sessionKey) invalid = true;
          if (!invalid && !signal?.aborted) onUpdate(update);
        }).catch(() => { invalid = true; });
      }
      const live = stream === true && onUpdate && mode !== "off";
      const tools = new Set();
      const stop = live && watchTurn({
        onTool(name) { if (tools.size < MAX_TOOLS) tools.add(name); },
        spokenProgress: options.config?.plugins?.entries?.openwaifu?.config?.spokenProgress !== false,
        events: options.events, mode, runId: id, sessionKey, signal, emit, hidden,
        narrate: mode !== "simple" && makeNarrator(options, agentId),
        committedText(message) {
          // Mirrored turns can have several stopped assistant records. Wait
          // for the terminal one or fall back to the final Gateway response.
          if (message?.__openclaw?.mirrorOrigin && message.__openclaw.runTerminal !== true) return;
          if (message?.stopReason === "stop" && !message.openclawAutomation && finalAssistant(message))
            return stripImageText(messageText(message));
        },
      });
      let response;
      try {
        response = await rpc("agent", { json: true, timeout: "120000", expectFinal: true }, {
          sessionKey, idempotencyKey: id, timeout: 110, deliver: false,
          // OpenClaw requires a nonempty message even for image-only requests.
          message: request.text.trim() ? request.text : "[Image]",
          ...(attachments.length ? { attachments } : {}),
        }, { progress: false, signal: canNotify ? undefined : signal });
      } catch (error) {
        if (attachments.length && error?.gatewayCode === "INVALID_REQUEST" && /attachment /.test(error.message))
          return { error: "Photo rejected" };
        throw error;
      } finally {
        if (stop) stop();
        if (live) {
          await pending;
          if (invalid || (!canNotify && signal?.aborted) || (await readGrant(options, phone)).sessionKey !== sessionKey)
            throw Error("OpenWaifu session closed");
        }
      }
      const parts = response.result?.payloads ?? response.payloads ?? [];
      const visible = parts.filter(part => part && !hidden(part) && (!part.role || part.role === "assistant"))
        .flatMap(part => Array.isArray(part.content) ? part.content : [part])
        .filter(part => part && !hidden(part) && (!part.type || ["text", "image", "image_url"].includes(part.type)));
      const text = visible.filter(part => typeof part.text === "string" && (!part.type || part.type === "text"))
        .map(part => part.text).join("\n");
      const reply = images.collect(sessionKey, { role: "assistant" }, visible, text);
      if ((!reply.text.trim() && !reply.images) || response.status === "error") throw new Error("No reply");
      if (push && reply.text.trim() && finalAssistant({ role: "assistant", text: reply.text }))
        reply.alertId = push.reply(sessionKey, phone, reply.text, id);
      if (tools.size) attachTools(reply, [...tools], MAX_RESPONSE - Buffer.byteLength(JSON.stringify(reply)));
      return reply;
    },
  };
}

function handle(socket, gateway, key) {
  const cancel = new AbortController();
  socket.once("close", () => cancel.abort());
  socket.on("error", () => socket.destroy());
  socket.setTimeout(130_000, () => socket.destroy());
  const chunks = [];
  let bytes = 0;
  async function accept(chunk) {
    bytes += chunk.length;
    if (bytes > MAX_FRAME) return socket.destroy();
    chunks.push(chunk);
    if (!chunk.includes(10)) return;
    socket.off("data", accept);
    let stream = false;
    function finish(reply) {
      if (!socket.destroyed) socket.end(JSON.stringify(stream ? { type: "final", reply } : reply) + "\n");
    }
    try {
      const frame = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (frame.key !== key) return socket.destroy();
      stream = frame.stream === true;
      finish(await gateway.request(frame, cancel.signal, update => {
        if (!socket.destroyed && !socket.writableNeedDrain) socket.write(JSON.stringify(update) + "\n");
      }));
    } catch {
      finish({ error: "OpenClaw could not complete the request. Check Gateway health and model access." });
    }
  }
  socket.on("data", accept);
}

export async function startBridge(options) {
  const { stateDir, events, binary, onFailure, loopback = false } = options;
  // Use the same relay for the native registration scope and reply delivery.
  // Standalone connectors may only have the OpenClaw configuration.
  const notifier = options.notifier ?? configuredNotifier(options.config, options.logger);
  const gateway = createGateway({ ...options, notifier });
  // Pipe names can be enumerated on Windows. Only the child receives this key.
  const key = randomBytes(32).toString("hex");
  const dir = process.platform === "win32" ? null : await mkdtemp(join(tmpdir(), "ow-"));
  const path = dir ? join(dir, "gateway.sock") : "\\\\.\\pipe\\openwaifu-" + randomUUID();
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    handle(socket, gateway, key);
  });
  let child, unsubscribe, closing;
  function close() {
    return closing ??= (async () => {
      unsubscribe?.();
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        const exit = once(child, "exit");
        child.kill();
        await exit;
      }
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise(resolve => server.close(resolve));
      if (dir) await rm(dir, { recursive: true, force: true });
    })();
  }
  try {
    server.listen(path);
    await once(server, "listening");
    // Direct RPC completions work even without a Gateway transcript feed.
    if (gateway.onTranscript) unsubscribe = events?.onSessionTranscriptUpdate?.(gateway.onTranscript);
    child = spawn(binary, ["serve"], {
      windowsHide: true,
      env: { OPENWAIFU_STATE_DIR: stateDir, OPENWAIFU_SOCKET: path, OPENWAIFU_BRIDGE_KEY: key,
        OPENWAIFU_STREAM: liveMode(options.config) === "off" ? "0" : "1",
        OPENWAIFU_PUSH_SCOPE: notifier?.scope ?? "",
        ...(loopback ? { OPENWAIFU_LOOPBACK: "1" } : {}) },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const address = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("OpenWaifu host did not start")), 15_000);
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        if (closing) return;
        const error = new Error("OpenWaifu host exited unexpectedly (" + (signal ?? code) + ")");
        reject(error);
        onFailure(error);
        void close();
      });
      child.stdout.once("data", data => { clearTimeout(timer); resolve(data.toString().trim()); });
    });
    return { address, close };
  } catch (error) {
    await close();
    throw error;
  }
}
