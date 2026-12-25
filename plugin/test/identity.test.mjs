import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { onboard } from "../pairing.mjs";
import { createGateway, displayLabel } from "../bridge.mjs";

const phone = "ab".repeat(32);
const frame = { phone, request: { type: "identity" } };

async function paired(t) {
  const stateDir = await mkdtemp(join(tmpdir(), "ow-identity-"));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  await mkdir(join(stateDir, "phones"));
  await writeFile(join(stateDir, "phones", phone), JSON.stringify({ agentId: "worker", push: "" }));
  return { stateDir, agentId: "main", agentIds: ["worker", "main"] };
}

test("returns only the paired agent's safe name with no agent turn", async t => {
  let calls = 0;
  const gateway = createGateway({
    ...await paired(t),
    agentFor: id => id === "worker" && { name: "Old name", identity: { name: "  Atlas 🪐  ", avatar: "private" } },
    rpc() { calls++; },
  });
  assert.deepEqual(await gateway.request(frame), { label: "Atlas 🪐" });
  assert.equal(calls, 0);
  for (const invalid of ["x\n", "\u202ehidden", "🐈".repeat(17), "\ud800", " ", false, {}])
    assert.equal(displayLabel(invalid), undefined);
});

test("uses workspace identity for this agent only and falls back safely", async t => {
  const signal = new AbortController().signal;
  const lookups = [];
  let response;
  const gateway = createGateway({
    ...await paired(t), agentFor: () => ({ name: "Work" }),
    async rpc(method, _opts, params, options) {
      lookups.push({ method, params, options });
      if (!response) throw Error("offline");
      return response;
    },
  });
  for (const [input, label] of [
    [{ agentId: "worker", nameSource: "workspace", name: " Scout ", avatar: "private" }, "Scout"],
    [{ agentId: "worker", nameSource: "default", name: "Assistant" }, "Work"],
    [{ agentId: "worker", name: "Unsafe\nlabel" }, "Work"],
    [{ agentId: "other", name: "Different" }, "Work"],
    [null, "Work"],
  ]) {
    response = input;
    assert.deepEqual(await gateway.request(frame, signal), { label });
    assert.deepEqual(lookups.pop(), { method: "agent.identity.get", params: { agentId: "worker" },
      options: { progress: false, signal } });
  }
  await assert.rejects(gateway.request({ ...frame, phone: "bad" }));
  assert.equal(lookups.length, 0);
});

test("onboarding starts a fresh pairing command only after a successful wizard", async () => {
  let selected = "alice";
  const calls = [];
  const run = async args => {
    calls.push([args, selected]);
    if (args[0] === "onboard") selected = "bob";
  };
  await onboard(["--mode", "local"], run);
  assert.deepEqual(calls, [[["onboard", "--mode", "local"], "alice"], [["openwaifu", "pair"], "bob"]]);
  for (const flag of ["--help", "-h", "--version", "--dry-run"]) {
    calls.length = 0;
    await onboard([flag], run);
    assert.deepEqual(calls, [[["onboard", flag], "bob"]]);
  }
  await assert.rejects(onboard(["--profile", "elsewhere"], assert.fail), /profile/);
  await assert.rejects(onboard([], async () => { throw Error("cancelled"); }), /cancelled/);
});
