import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createChannel, createHostStatus } from "../channel.mjs";
import { createGateway } from "../bridge.mjs";
import { alertPayload, createNotifier } from "../notify.mjs";

const first = "ab".repeat(32);
const second = "cd".repeat(32);
const cfg = {};
const key = phone => "agent:work:openwaifu:" + phone;
const missing = () => Object.assign(Error("session not found"), { gatewayCode: "INVALID_REQUEST" });

async function setup(t, rpc) {
  const dir = await mkdtemp(join(tmpdir(), "ow-channel-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "phones"));
  const grant = phone => join(dir, "phones", phone);
  await writeFile(grant(first), "");
  const routing = () => ({ agentId: "work", agentIds: ["work", "alice"] });
  const channel = createChannel({ stateDir: () => dir, routing, rpc });
  const send = (to, text, options) => channel.outbound.sendText({ cfg, to, text, ...options });
  return { channel, grant, send, dir };
}

test("a paired phone can receive its first direct message before chatting, without push", async t => {
  const calls = [];
  const { channel, send } = await setup(t, async (method, opts, params) => {
    calls.push([method, params]);
    if (calls.length === 1) throw missing();
    return { ok: true, messageId: "committed" };
  });
  const target = "openwaifu:" + first.toUpperCase();
  const route = await channel.messaging.resolveOutboundSessionRoute({ cfg, target });
  assert.equal(route.sessionKey, key(first));
  assert.equal(route.recipientSessionExact, true);
  assert.equal(route.peer.id, first);
  const result = await send(target, "Hi");
  assert.equal(result.messageId, "committed");
  assert.equal(result.target.id, first);
  const injection = ["chat.inject", { sessionKey: key(first), message: "Hi" }];
  assert.deepEqual(calls, [injection, ["sessions.patch", { key: key(first) }], injection]);
});

test("outbound route and commit use the bound agent, even when the default differs", async t => {
  const rpc = t.mock.fn(async () => ({ ok: true, messageId: "committed" }));
  const { channel, grant, send } = await setup(t, rpc);
  const bind = id => writeFile(grant(first), JSON.stringify({ agentId: id, push: "" }));
  await bind("alice");
  const route = await channel.messaging.resolveOutboundSessionRoute({ cfg, target: first });
  assert.equal(route.sessionKey, "agent:alice:openwaifu:" + first);
  await send(first, "Hi");
  assert.equal(rpc.mock.calls[0].arguments[2].sessionKey, route.sessionKey);
  for (const invalid of ["removed", "../work", "", null]) {
    await bind(invalid);
    await assert.rejects(send(first, "Hi"));
  }
  await bind("alice");
  rpc.mock.mockImplementation(async () => {
    await bind("work");
    throw missing();
  });
  await assert.rejects(send(first, "Hi"), /pairing changed/);
  assert.equal(rpc.mock.callCount(), 2);
});

test("only exact paired targets reach the Gateway and revoked grants cannot be reused", async t => {
  const rpc = t.mock.fn();
  const { channel, grant, send } = await setup(t, rpc);
  for (const target of ["", "../" + first, key(first), first + ":thread:1", "other:" + first, "*", first.slice(1)]) {
    assert.equal(channel.outbound.resolveTarget({ to: target }).ok, false);
    await assert.rejects(send(target, "Hi"));
  }
  await assert.rejects(send(first, "Hi", { accountId: "other" }));
  await assert.rejects(send(first, "Hi", { cfg: { channels: { openwaifu: { enabled: false } } } }));
  await assert.rejects(send(first, "Hi", { signal: AbortSignal.abort() }), { name: "AbortError" });
  await assert.rejects(send(second, "Hi"), /not paired/);
  await t.test("reject file symlinks when the OS permits creating them", async sub => {
    try { await symlink(grant(first), grant(second)); }
    catch (error) {
      if (process.platform === "win32" && error.code === "EPERM") return sub.skip("Windows denied file symlink creation");
      throw error;
    }
    await assert.rejects(send(second, "Hi"), /not paired/);
    await rm(grant(second));
  });
  await mkdir(grant(second));
  await assert.rejects(send(second, "Hi"), /not paired/);
  await rm(grant(first));
  await assert.rejects(send(first, "Hi"), /not paired/);
  assert.equal(rpc.mock.callCount(), 0);
});

test("the same phone can have independent targets on two agents", async t => {
  const rpc = t.mock.fn(async () => ({ ok: true, messageId: "committed" }));
  const { channel, dir, send } = await setup(t, rpc);
  const path = join(dir, "agents", "alice", "phones");
  await mkdir(path, { recursive: true });
  const target = "alice/" + first;
  await writeFile(join(path, first), JSON.stringify({ agentId: "alice", push: "" }));
  const route = await channel.messaging.resolveOutboundSessionRoute({ cfg, target });
  assert.equal(route.sessionKey, "agent:alice:openwaifu:" + first);
  assert.equal(route.to, target);
  await send("openwaifu:" + target, "Second");
  await send(first, "First");
  assert.deepEqual(rpc.mock.calls.map(call => call.arguments[2].sessionKey), [route.sessionKey, key(first)]);
  await writeFile(join(path, first), JSON.stringify({ agentId: "work", push: "" }));
  await assert.rejects(send(target, "Hi"), /Wrong OpenWaifu agent/);
  await assert.rejects(send("../" + first, "Hi"));
  await assert.rejects(send("alice/../" + first, "Hi"));
  assert.equal(rpc.mock.callCount(), 2);
});

test("unsupported outgoing media cannot fall back to sending only the caption", async t => {
  const rpc = t.mock.fn();
  const { channel, send } = await setup(t, rpc);
  const mediaUrl = "https://example.invalid/photo.jpg";
  await assert.rejects(channel.outbound.sendMedia({ cfg, to: first, text: "Caption", mediaUrl }), /text messages/);
  await assert.rejects(send(first, "Caption", { mediaUrl }), /text messages/);
  assert.equal(rpc.mock.callCount(), 0);
});

test("outbound delivery never retries an uncertain write and rechecks pairing before initialization", async t => {
  const rpc = t.mock.fn(async () => { throw Error("timeout"); });
  const { send, grant } = await setup(t, rpc);
  await assert.rejects(send(first, "Hello"), /timeout/);
  assert.equal(rpc.mock.callCount(), 1);
  rpc.mock.mockImplementation(async () => {
    await rm(grant(first));
    throw missing();
  });
  await assert.rejects(send(first, "Hello"), /not paired/);
  assert.equal(rpc.mock.callCount(), 2);
});

test("committed outbound text uses the matching phone's signed alert once", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ ok: true }));
  const notifier = createNotifier("https://relay.test");
  let gateway;
  const { send, grant, dir } = await setup(t, async (method, opts, { sessionKey, message }) => {
    assert.equal(method, "chat.inject");
    const event = { target: { sessionKey }, messageId: "commit",
      message: { role: "assistant", provider: "openclaw", model: "gateway-injected", content: message } };
    gateway.onTranscript(event);
    gateway.onTranscript(event);
    return { ok: true, messageId: event.messageId };
  });
  gateway = createGateway({ agentId: "work", notifier, stateDir: dir });
  const capabilities = ["11".repeat(32), "22".repeat(32)];
  for (const [i, phone] of [first, second].entries()) {
    await writeFile(grant(phone), notifier.scope + ":" + capabilities[i]);
    await send(phone, "Hello " + i);
  }
  await t.waitFor(() => assert.equal(fetch.mock.callCount(), 2));
  for (const { arguments: [url, options] } of fetch.mock.calls) {
    assert.equal(url, "https://relay.test/v1/notify");
    const body = JSON.parse(options.body);
    const i = ["Hello 0", "Hello 1"].indexOf(body.text);
    assert.notEqual(i, -1);
    assert.equal(options.headers.Authorization, "Bearer " + capabilities[i]);
    const id = body.ref.split(".").slice(0, 2).join(".");
    assert.deepEqual(body, alertPayload(capabilities[i], body.text, id));
  }
});

test("channel status follows the active Iroh service across failures, stops and reloads", () => {
  const hostStatus = createHostStatus();
  const { status, config } = createChannel({ hostStatus });
  function check(running, failed = false, enabled = true) {
    const account = config.resolveAccount({ channels: { openwaifu: { enabled } } }, "default");
    const snapshot = status.buildAccountSnapshot({ account, runtime: { running: !running } });
    assert.equal(snapshot.accountId, "default");
    if (enabled) assert.equal(status.defaultRuntime.running, running);
    for (const value of [snapshot, status.buildChannelSummary({ snapshot })]) {
      assert.equal(value.running, running);
      assert.equal(value.configured, enabled);
      assert.equal(Boolean(value.lastError), failed);
    }
  }
  check(false);
  const initial = hostStatus.start();
  check(false);
  initial.ready();
  check(true);
  check(false, false, false);
  assert(initial.fail());
  check(false, true);
  initial.ready();
  check(false, true);
  const reloaded = hostStatus.start();
  reloaded.ready();
  assert.equal(initial.fail(), false);
  check(true);
  hostStatus.stop();
  assert.equal(reloaded.fail(), false);
  check(false);
  const startup = hostStatus.start();
  startup.fail();
  startup.ready();
  check(false, true);
});
