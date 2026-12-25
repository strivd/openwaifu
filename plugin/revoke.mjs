import { displayLabel } from "./bridge.mjs";

// The full target always comes from the host. Labels and abbreviations are
// for the operator only and must never be parsed to select a grant.
export async function choosePhone(phones, defaultId, agentFor, prompt) {
  const options = [];
  const shortId = id => id.slice(0, 8) + "…" + id.slice(-4);
  const ids = new Map();
  for (const { phone } of phones) {
    const key = shortId(phone);
    if (!ids.has(key)) ids.set(key, new Set());
    ids.get(key).add(phone);
  }
  for (const entry of phones) {
    // An explicitly paired default can stay pinned after the default changes.
    // Even an unreadable grant must remain revocable by its exact target.
    const id = entry.agent ?? await entry.grant(defaultId).then(g => g.agentId, () => undefined);
    const agent = id && agentFor(id);
    const name = displayLabel(agent?.identity?.name) ?? displayLabel(agent?.name);
    const who = name && name.toLowerCase() !== id ? name + " (" + id + ")" : name ?? id ?? "Unknown agent";
    const short = shortId(entry.phone);
    const phone = ids.get(short).size === 1 ? short : entry.phone;
    const label = who + " — " + entry.platform + " · " + phone + (entry.agent ? "" : " · default connection");
    options.push({ label, value: entry.target });
  }
  try {
    const value = await prompt.select({
      message: "Which connection do you want to revoke?",
      options: [...options, { label: "Cancel", value: "cancel" }],
    });
    const choice = options.find(option => option.value === value);
    if (choice && await prompt.confirm({
      message: "Revoke access for " + choice.label + "?",
      initialValue: false,
    }) === true) return choice.value;
  } catch (error) {
    if (error.name !== "WizardCancelledError") throw error;
  }
}
