// Real service, private socket and Rust host. The only fakes are Gateway RPC
// and notification delivery, so this test never needs a model or a relay.
import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { startBridge } from "../bridge.mjs";

const [binary, stateDir, scope, configuredAgent, streaming = "full"] = process.argv.slice(2);
const agentId = configuredAgent || "main";
const agentIds = configuredAgent ? [agentId] : ["main", "alice"];
const relay = "https://relay.test";
if (configuredAgent) {
  // Exercise the plugin's own notifier and signed preview without network I/O.
  globalThis.fetch = async (url, { headers, body }) => {
    assert.equal(url, relay + "/v1/notify");
    const { text, ref } = JSON.parse(body);
    await appendFile(join(stateDir, "notifications"), JSON.stringify({ auth: headers.Authorization, text, ref }) + "\n");
    return Response.json({ ok: true });
  };
}
const sessions = new Map();
const listeners = new Set(), transcripts = new Set();
function subscribe(set, callback) {
  set.add(callback);
  return () => set.delete(callback);
}
const bridge = await startBridge({
  binary, stateDir, agentId, agentIds, loopback: true,
  config: {
    agents: { defaults: { model: "openai/test", models: { "openai/test": { streaming: true } } },
      entries: { alice: { models: { "openai/test": { streaming: false } } } } },
    plugins: { entries: { openwaifu: { config: { streaming, ...(configuredAgent && { pushRelay: relay }) } } } },
  },
  onFailure: error => { throw error; },
  events: agentId === "main" ? {
    onSessionTranscriptUpdate: callback => subscribe(transcripts, callback),
    onAgentEvent: callback => subscribe(listeners, callback),
  } : undefined,
  notifier: scope ? {
    scope,
    send: (capability, text, id) => appendFile(join(stateDir, "notifications"), [capability, id, text].join(" ") + "\n"),
  } : undefined,
  async rpc(method, opts, params, { signal } = {}) {
    if (method === "agent.identity.get") {
      assert.ok(agentIds.includes(params.agentId));
      return { agentId: params.agentId, name: params.agentId === "alice" ? "Alice" : "Atlas",
        nameSource: "workspace", avatar: "private.png" };
    }
    assert.match(params.sessionKey, /^agent:[a-z0-9_-]+:openwaifu:[0-9a-f]{64}$/);
    assert.ok(agentIds.includes(params.sessionKey.split(":")[1]));
    const messages = sessions.get(params.sessionKey) ?? [];
    if (method === "chat.history") return { messages };
    assert.equal(method, "agent");
    assert.equal(opts.expectFinal, true);
    assert.equal(params.deliver, false);
    for (const key of ["extraSystemPrompt", "companion", "model", "provider", "agentId"])
      assert.equal(Object.hasOwn(params, key), false);
    if (params.message === "Simulate Codex failure") {
      throw Error("403 Forbidden: Codex cannot verify the owner of this model request. Start a fresh request before retrying.");
    }
    const sizes = (params.attachments ?? []).map((image, i) => {
      assert.equal(image.mimeType, "image/jpeg");
      assert.equal(image.type, "image");
      assert.equal(image.fileName, params.attachments.length === 1 ? "photo.jpg" : `photo-${i + 1}.jpg`);
      assert.ok(params.message.trim(), "JPEGs require a prompt or image-only placeholder");
      return Buffer.from(image.content, "base64").length;
    });
    const text = sizes.length ? "**JPEG bytes** " + sizes.join(", ") : "**Echo** " + params.message;
    const answer = params.message === "Show me" ?
      { type: "image", data: "/9j/2Q==", mimeType: "image/jpeg" } : { type: "text", text };
    const message = { role: "assistant", content: [answer], stopReason: "stop" };
    if (params.message.startsWith("Stream test")) {
      for (const listener of listeners) listener({
        sessionKey: params.sessionKey, runId: params.idempotencyKey, seq: 1, stream: "assistant",
        data: { phase: "final_answer", text: "Starting the answer." },
      });
      await new Promise(resolve => setTimeout(resolve, 800));
      if (params.message === "Stream test disconnect") signal?.throwIfAborted();
    }
    const content = [{ type: "text", text: params.message }, ...(params.attachments ?? [])];
    messages.push({ role: "user", content }, message);
    sessions.set(params.sessionKey, messages);
    for (const transcript of transcripts) transcript({ sessionKey: params.sessionKey, runId: params.idempotencyKey, message });
    return { result: { payloads: [answer] } };
  },
});
console.log(bridge.address);
process.stdin.resume();
process.stdin.on("end", () => bridge.close());
