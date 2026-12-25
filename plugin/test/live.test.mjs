import assert from "node:assert/strict";
import { test } from "node:test";
import { makeNarrator, watchTurn } from "../live.mjs";
import phrases from "../progress.json" with { type: "json" };

const openings = phrases["Thinking it through…"];

function setup(t, mode = "full", narrate, spokenProgress = true) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 10000 });
  let listener, transcript, seq = 0;
  const frames = [];
  const controller = new AbortController();
  const scope = { sessionKey: "agent:main:openwaifu:abc", runId: "turn" };
  const stop = watchTurn({
    ...scope, signal: controller.signal, mode, emit: event => frames.push(event),
    events: {
      onAgentEvent(fn) { listener = fn; return () => { listener = undefined; }; },
      onSessionTranscriptUpdate(fn) { transcript = fn; return () => { transcript = undefined; }; },
    },
    hidden: data => data.isReasoning || data.isCommentary,
    committedText: message => message.stopReason === "stop" && message.text,
    narrate, spokenProgress,
  });
  const event = (stream, data, overrides) => listener?.({ ...scope, stream, data, seq: ++seq, ...overrides });
  return {
    frames, stop, event, controller, active: () => !!listener || !!transcript,
    tick: ms => t.mock.timers.tick(ms),
    commit: (message, overrides) => transcript?.({ ...scope, message, ...overrides }),
    draft: (text, options, scope) => event("assistant", { text, phase: "final_answer", ...options }, scope),
  };
}

test("visible tool starts bypass both progress timers and stay scoped to the active turn", t => {
  const { event, frames, tick, draft, commit, controller, active } = setup(t, "simple");
  event("tool", { name: "web_search", args: { query: "private" }, phase: "start" });
  event("tool", { name: "exec", phase: "start" }, { runId: "wrong" });
  event("tool", { name: "write", phase: "start" }, { sessionKey: "other" });
  event("thinking", { text: "hidden" });
  event("tool", { name: "write", phase: "start" }, { seq: 1 });
  assert.deepEqual(frames, [{ type: "status", text: "I’m calling the “web_search” tool." }]);
  event("tool", { name: "web_search", phase: "result", result: "private" });
  tick(4999);
  event("tool", { name: "web_fetch", phase: "start" });
  assert.equal(frames.at(-1).text, "I’m calling the “web_fetch” tool.");
  tick(8000);
  assert.equal(frames.length, 2);
  draft("Do not send.");
  commit({ stopReason: "stop", text: "Also keep private" });
  controller.abort();
  tick(30000);
  assert.equal(frames.length, 2);
  assert.equal(active(), false);
});

test("a quiet turn offers limited reassurance without inference and gives way to activity", t => {
  const summarize = t.mock.fn();
  const { event, tick, frames, stop } = setup(t, "smart", summarize);
  tick(5000);
  tick(16000);
  tick(1);
  assert.equal(summarize.mock.callCount(), 0);
  event("tool", { name: "read", phase: "start" });
  tick(12000);
  stop();
  tick(12000);
  assert.ok(openings.includes(frames[0].text));
  assert.deepEqual(frames.slice(1).map(x => x.text), ["I’m still working on it.", "I’m calling the “read” tool."]);
});

test("each conversation cycles through all the thinking lines before repeating", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const lines = [];
  for (let i = 0; i <= openings.length; i++) {
    const stop = watchTurn({ events: { onAgentEvent() {} }, mode: "simple", sessionKey: "one",
      emit: frame => lines.push(frame.text) });
    t.mock.timers.tick(4999);
    assert.equal(lines.length, i);
    t.mock.timers.tick(1);
    stop();
    const other = watchTurn({ events: { onAgentEvent() {} }, mode: "simple", sessionKey: "other", emit() {} });
    t.mock.timers.tick(5000);
    other();
  }
  assert.equal(new Set(lines.slice(0, -1)).size, openings.length);
  assert.deepEqual(new Set(lines), new Set(openings));
  assert.equal(lines.at(-1), lines[0]);
});

test("a quick tool is announced on start only, even among overlapping calls", t => {
  const { event, tick, frames, stop } = setup(t);
  event("tool", { phase: "start", name: "get_weather", toolCallId: "first", args: { city: "private" } });
  event("tool", { phase: "result", name: "fake", toolCallId: "first", result: "private" });
  event("tool", { phase: "end", name: "fake", toolCallId: "first" });
  event("tool", { phase: "start", name: "hidden", hideFromChannelProgress: true });
  event("tool", { phase: "start", name: "suppressed", suppressChannelProgress: true });
  event("tool", { phase: "result", name: "hidden" });
  tick(5000);
  assert.deepEqual(frames, [{ type: "status", text: "I’m calling the “get_weather” tool." }]);
  event("tool", { phase: "start", name: "read", toolCallId: "second" });
  event("tool", { phase: "start", name: "exec", toolCallId: "third" });
  assert.deepEqual(frames.slice(1).map(x => x.text), ["I’m calling the “read” tool.", "I’m calling the “exec” tool."]);
  event("tool", { phase: "result", toolCallId: "third" });
  event("tool", { phase: "start", name: "read", toolCallId: "fourth" });
  tick(8000);
  assert.deepEqual(frames.slice(3), [{ type: "status", text: "Tool · read" }]);
  stop();
});

test("a tool start resets the waiting timer even if the call finishes immediately", t => {
  const { event, tick, frames, stop } = setup(t);
  tick(4900);
  event("tool", { phase: "start", name: "read" });
  event("tool", { phase: "result", name: "read" });
  tick(7999);
  assert.deepEqual(frames.map(x => x.text), ["I’m calling the “read” tool."]);
  tick(1);
  assert.equal(frames.at(-1).text, "I’m going over the details.");
  stop();
});

test("unsafe identifiers stay generic and an AI summary cannot impersonate a tool", async t => {
  const { event, tick, frames, stop } = setup(t, "smart", async () => "I’m calling the “write” tool.");
  event("tool", { phase: "start", name: "read private/path" });
  tick(18000);
  await new Promise(setImmediate);
  tick(1);
  assert.deepEqual(frames, [{ type: "status", text: "Let me check a few things." }]);
  stop();
});

test("thinking reveals no content and assistant text supersedes pending progress", async t => {
  let resolve;
  const { event, tick, frames, stop } = setup(t, "smart", () => new Promise(done => { resolve = done; }));
  event("thinking", { text: "secret" });
  tick(5000);
  assert.equal(frames.length, 1);
  assert.ok(openings.includes(frames[0].text));
  event("tool", { phase: "start", name: "read" });
  tick(18000);
  event("assistant", { text: "private" });
  resolve("Outdated");
  await new Promise(setImmediate);
  tick(1500);
  assert.ok(!frames.some(frame => /Outdated|Writing|private/.test(frame.text)));
  stop();
});

test("only full mode previews visible answer snapshots, clears on tools and closes on a matching commit", t => {
  const { event, frames, tick, draft, commit, active } = setup(t);
  for (const text of ["MEDIA:/tmp/s", "![photo](https://t", "NO_RE", "HEARTBEAT_OK", "<think>", "data:image/jpeg", "abc\0"]) draft(text);
  for (const options of [{ phase: undefined }, { role: "user" }, { phase: "commentary" }, { isReasoning: true },
    { isCommentary: true }, { mediaUrls: ["file:///tmp/x"] }]) draft("hidden", options);
  draft("wrong", {}, { runId: "other" });
  commit({ text: "hidden", stopReason: "stop" }, { sessionKey: "other" });
  commit({ text: "hidden", stopReason: "toolUse" });
  assert.deepEqual(frames, []);
  draft("One.");
  draft("One. Two.");
  draft("One. Two. Three.");
  tick(120);
  event("tool", { name: "web_search", phase: "start" });
  assert.deepEqual(frames.slice(0, 3), ["One.", "One. Two. Three.", ""].map(text => ({ type: "delta", text })));
  assert.deepEqual(frames[3], { type: "status", text: "I’m calling the “web_search” tool." });
  commit({ stopReason: "stop", text: "Committed." });
  assert.equal(active(), false);
  draft("late");
  tick(30000);
  assert.deepEqual(frames.at(-1), { type: "answer", text: "Committed." });
  assert.equal(frames.length, 5);
});

test("OAuth narration uses only fixed categories and ignores stale, late or repeated results", async t => {
  const calls = [];
  let resolve;
  const complete = args => new Promise(done => { calls.push(args); resolve = text => done({ text, agentId: "main" }); });
  const narration = makeNarrator({ complete, ambientAgent: "main" }, "main");
  const { frames, event, stop, tick } = setup(t, "smart", narration);
  event("tool", { name: "private-tool", args: { query: "sensitive" }, phase: "start" });
  tick(18000);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].messages, [{ role: "user", content: "Checking details…" }]);
  assert.equal(calls[0].requiredAuthMode, "oauth");
  event("tool", { name: "web_search", phase: "start" });
  resolve("Outdated");
  await new Promise(setImmediate);
  tick(18000);
  resolve("Checking recent sources");
  await new Promise(setImmediate);
  tick(18000);
  assert.equal(frames.at(-1).text, "Checking recent sources");
  assert.ok(!frames.some(frame => frame.text === "Outdated"));
  assert.equal(calls.length, 2);
  event("tool", { name: "web_search", phase: "result" });
  tick(18000);
  stop();
  assert.ok(calls.at(-1).signal.aborted);
  resolve("Late");
  await new Promise(setImmediate);
  tick(18000);
  assert.ok(!frames.some(frame => frame.text === "Late"));
});

test("off subscribes to nothing and an explicitly disabled utility model is respected", t => {
  assert.equal(setup(t, "off").active(), false);
  assert.equal(makeNarrator({ complete: () => assert.fail(), config: { agents: { defaults: { utilityModel: "" } } } }, "main"), undefined);
});

test("silent progress sends visual labels and suppresses flicker while writing", t => {
  const { frames, event, tick, stop } = setup(t, "simple", undefined, false);
  event("tool", { name: "web_search", phase: "start" });
  assert.deepEqual(frames, [{ type: "status", text: "Tool · web_search" }]);
  tick(5000);
  event("assistant", { text: "In flight" });
  tick(24000);
  stop();
  assert.deepEqual(frames, [{ type: "status", text: "Tool · web_search" }]);
});

test("quick answers and uncommitted drafts never trigger a spoken progress cue", t => {
  const { frames, tick, draft, stop } = setup(t);
  tick(4900);
  draft("Still being written.");
  tick(30000);
  stop();
  assert.deepEqual(frames, [{ type: "delta", text: "Still being written." }]);
});

test("an unclassified assistant update before tools cannot swallow the first status", t => {
  const { frames, tick, event, stop } = setup(t);
  tick(4400);
  event("assistant", { text: "Intermediate text" });
  tick(600);
  event("tool", { name: "web_search", phase: "start" });
  stop();
  assert.ok(openings.includes(frames[0].text));
  assert.deepEqual(frames.slice(1).map(frame => frame.text), ["I’m calling the “web_search” tool."]);
});
