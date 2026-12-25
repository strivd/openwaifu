import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { listPhones } from "../hosts.mjs";
import { choosePhone } from "../revoke.mjs";

const phone = "ab".repeat(32);
const named = "alice/" + phone;

async function paired(t) {
  const root = await mkdtemp(join(tmpdir(), "ow-revoke-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const main = join(root, "phones");
  const alice = join(root, "agents", "alice", "phones");
  await mkdir(main);
  await mkdir(alice, { recursive: true });
  await writeFile(join(main, phone), JSON.stringify({ agentId: "main", push: "ec".repeat(32) }));
  await writeFile(join(main, phone + ".ios"), "");
  await writeFile(join(alice, phone), JSON.stringify({ agentId: "alice", push: "" }));
  await writeFile(join(alice, phone + ".android"), "");
  await writeFile(join(main, "cd".repeat(32) + ".ios"), "");
  return root;
}

test("choosing one connection preserves the full target, even when the default has changed", async t => {
  const phones = await listPhones(await paired(t));
  assert.deepEqual(phones.map(p => p.target), [phone, named]);
  const selected = await choosePhone(phones, "work", id => ({ identity: { name: id === "main" ? "Home" : "Alice" } }), {
    select({ options }) {
      assert.deepEqual(options.map(o => o.value), [phone, named, "cancel"]);
      assert.match(options[0].label, /Home \(main\) — iOS/);
      assert.match(options[1].label, /Alice — Android/);
      assert.ok(options.every(o => !o.label.includes(phone)));
      assert.ok(!JSON.stringify(options).includes("ec".repeat(32)));
      return named;
    },
    confirm({ message, initialValue }) {
      assert.equal(initialValue, false);
      assert.match(message, /Alice — Android/);
      return true;
    },
  });
  assert.equal(selected, named);
});

test("cancel, interruption, unknown values and non-affirmative answers return no target", async t => {
  const phones = await listPhones(await paired(t));
  const cancel = () => { throw Object.assign(Error("cancelled"), { name: "WizardCancelledError" }); };
  for (const select of [() => "cancel", () => "cd".repeat(32), cancel]) {
    assert.equal(await choosePhone(phones, "main", () => {}, { select, confirm: assert.fail }), undefined);
  }
  for (const confirm of [() => false, () => undefined, () => "yes", cancel]) {
    assert.equal(await choosePhone(phones, "main", () => {}, { select: () => phone, confirm }), undefined);
  }
});

test("legacy phones, missing agents and ambiguous abbreviations remain distinguishable", async t => {
  const root = await paired(t);
  const other = phone.slice(0, 8) + "cd".repeat(26) + phone.slice(-4);
  await writeFile(join(root, "phones", other), "");
  const broken = "ef".repeat(32);
  await writeFile(join(root, "phones", broken), "bad grant");
  const selected = await choosePhone(await listPhones(root), "work", () => ({ name: "bad\nlabel" }), {
    select({ options }) {
      const label = target => options.find(o => o.value === target).label;
      assert.ok(label(other).includes(other));
      assert.ok(label(phone).includes(phone));
      assert.match(label(other), /^work — Phone/);
      assert.match(label(broken), /^Unknown agent — Phone/);
      assert.match(label(named), /^alice — Android/);
      return broken;
    },
    confirm: () => true,
  });
  assert.equal(selected, broken);
});
