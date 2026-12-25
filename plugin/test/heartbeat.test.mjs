import assert from "node:assert/strict";
import test from "node:test";
import { restoreHeartbeat } from "../heartbeat.mjs";

test("unset heartbeat leaves the Gateway in control", async () => {
  await restoreHeartbeat(undefined, assert.fail, { info: assert.fail, warn: assert.fail }, new AbortController().signal);
});

test("a new Gateway reapplies either preference once it acknowledges the requested value", async () => {
  for (const enabled of [false, true]) {
    const logs = [], delays = [];
    let attempts = 0;
    const rpc = async (method, options, params) => {
      assert.equal(method, "set-heartbeats");
      assert.deepEqual(params, { enabled });
      if (++attempts === 1) throw Error("not listening");
      return { ok: true, enabled: attempts === 2 ? !enabled : enabled };
    };
    await restoreHeartbeat(enabled, rpc, { info: line => logs.push(line), warn: assert.fail },
      new AbortController().signal, async ms => delays.push(ms));
    assert.deepEqual(delays, [500, 1000]);
    assert.equal(attempts, 3);
    assert.equal(logs.length, 1);
    assert.match(logs[0], enabled ? /enabled/ : /paused/);
  }
});

test("stopping the plugin cancels further heartbeat attempts", async () => {
  const controller = new AbortController();
  let calls = 0;
  await restoreHeartbeat(false, async () => {
    calls++;
    controller.abort();
    throw Error("shutting down");
  }, { info: assert.fail, warn: assert.fail }, controller.signal, assert.fail);
  assert.equal(calls, 1);
});

test("persistent failure warns once without leaking RPC errors", async () => {
  const warnings = [];
  await restoreHeartbeat(true, async () => { throw Error("sensitive"); },
    { info: assert.fail, warn: line => warnings.push(line) }, new AbortController().signal, async () => {});
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], /sensitive/);
});

test("a missing proactive job produces a single diagnostic without creating a replacement", async () => {
  const warnings = [];
  await restoreHeartbeat(true, async () => { throw Error("No converted/default proactive automation exists."); },
    { info: assert.fail, warn: line => warnings.push(line) }, new AbortController().signal, assert.fail);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /automations list/);
});
