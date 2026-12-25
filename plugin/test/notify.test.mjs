import assert from "node:assert/strict";
import { test } from "node:test";
import { alertPayload, newAlertId, createNotifier, configuredNotifier } from "../notify.mjs";

const origin = "https://relay.test";

test("connectors only inherit the operator's relay and never log an invalid URL", () => {
  const warnings = [];
  const logger = { warn: message => warnings.push(message) };
  const config = pushRelay => ({ plugins: { entries: { openwaifu: { config: { pushRelay } } } } });
  assert.equal(configuredNotifier({ pushRelay: origin }, logger), undefined);
  assert.equal(configuredNotifier(config(undefined), logger), undefined);
  assert.equal(configuredNotifier(config(origin), logger).scope, createNotifier(origin).scope);
  assert.equal(warnings.length, 0);
  assert.equal(configuredNotifier(config(origin + "/private"), logger), undefined);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /push disabled/);
  assert.doesNotMatch(warnings[0], /relay\.test|private/);
});

test("only an explicit trusted HTTPS origin can enable notifications", () => {
  for (const value of [undefined, null, 1, [origin], "", "https:", "http://relay.test", "//relay.test",
    "https://user:pass@relay.test", "https://relay.test@other.test", origin + "/v1", origin + "/../",
    origin + "?query", origin + "#fragment", origin + "\n", origin + "/\\other.test"]) {
    assert.equal(createNotifier(value), undefined);
  }
  const { scope } = createNotifier(origin);
  assert.match(scope, /^[a-f0-9]{64}$/);
  assert.equal(scope, createNotifier(origin + "/").scope);
  assert.notEqual(scope, createNotifier(origin + ":8443").scope);
});

test("alert sends only a bounded final reply, reference and bearer, sanitizing failures without retrying", async t => {
  const capability = "ca".repeat(32);
  const id = newAlertId();
  const text = "Time for tea 🍵";
  const warnings = [];
  const { send: notify } = createNotifier(origin, reason => warnings.push(reason));
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("private upstream error", { status: 429 }));
  assert.equal(await notify("bad", text, id), false);
  assert.equal(await notify(capability.toUpperCase(), text, id), false);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, origin + "/v1/notify");
  assert.equal(options.method, "POST");
  assert.equal(options.redirect, "error");
  assert.deepEqual(JSON.parse(options.body), alertPayload(capability, text, id));
  assert.deepEqual(options.headers, { Authorization: "Bearer " + capability, "Content-Type": "application/json" });
  fetch.mock.mockImplementation(async () => { throw Error(capability); });
  assert.equal(await notify(capability, text, id), false);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 200 }));
  assert.equal(await notify(capability, text, id), true);
  assert.deepEqual(warnings, ["HTTP 429", "network error"]);
  assert.equal(fetch.mock.callCount(), 3);
});

test("short replies stay intact, long previews respect the escaped byte budget and grapheme boundaries", () => {
  const capability = "ab".repeat(32);
  const id = newAlertId();
  const short = alertPayload(capability, "  Tea 🍵\nnow!  ", id);
  assert.equal(short.text, "Tea 🍵\nnow!");
  assert.equal(short.ref.split(".").length, 3);
  for (const cluster of ['"','\\','a\u0301','👩🏽‍🚀','\n"','🍵']) {
    const original = ("A" + cluster.repeat(2000) + "B");
    const { text, ref } = alertPayload(capability, original, id);
    assert.ok(text.endsWith("…"));
    assert.ok(Buffer.byteLength(JSON.stringify(text)) <= 1200);
    assert.ok(Buffer.byteLength(JSON.stringify({ text, ref })) <= 1600);
    assert.ok(original.startsWith(text.slice(0, -1)));
    assert.equal((text.length - 2) % cluster.length, 0);
    assert.equal(ref.split(".").length, 4);
    assert.notEqual(ref, alertPayload(capability, original + "!", id).ref);
  }
});

test("only a pre-dispatch legacy rejection falls back and the next alert checks for previews again", async t => {
  const capability = "cb".repeat(32);
  const legacy = t.mock.fn();
  const failures = [];
  const results = [
    Response.json({ error: "Invalid request" }, { status: 400 }), Response.json({ ok: true }),
    Response.json({ ok: true }), Response.json({ error: "Other" }, { status: 400 }),
    Response.json({ error: "Invalid request" }, { status: 502 }),
  ];
  const fetch = t.mock.method(globalThis, "fetch", async () => results.shift());
  const notifier = createNotifier(origin, error => failures.push(error), legacy);
  const send = () => notifier.send(capability, "Tea time", newAlertId());
  assert.equal(await send(), true);
  assert.equal(legacy.mock.callCount(), 1);
  const fallback = fetch.mock.calls[1].arguments[1];
  assert.equal(fallback.body, undefined);
  assert.deepEqual(fallback.headers, { Authorization: "Bearer " + capability });
  assert.equal(fallback.signal, fetch.mock.calls[0].arguments[1].signal);
  assert.equal(await send(), true);
  assert.equal(JSON.parse(fetch.mock.calls[2].arguments[1].body).text, "Tea time");
  assert.equal(await send(), false);
  assert.equal(await send(), false);
  assert.deepEqual(failures, ["HTTP 400", "HTTP 502"]);
  assert.equal(legacy.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 5);
});
