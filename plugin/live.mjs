import phrases from "./progress.json" with { type: "json" };

// Progress is an ephemeral projection of one authenticated turn. Never send
// event objects, tool arguments, paths, reasoning, prompts or results.
const activities = new Map([
  ["web_search", "Searching the web…"], ["web_search_exa", "Searching the web…"],
  ["x_search", "Searching X…"], ["web_fetch", "Reading a page…"],
  ["browser", "Checking a page…"], ["read", "Reading a file…"],
  ["write", "Writing a file…"], ["edit", "Editing a file…"],
  ["exec", "Checking details…"], ["memory_search", "Checking memory…"],
  ["memory_get", "Reading a memory…"], ["image", "Looking at an image…"],
  ["image_generate", "Creating an image…"], ["sessions_spawn", "Checking details…"],
]);

// Use a short identifier from a visible tool start only. Keep the readable
// v2 status format so older phones can still display the announcement.
export function toolName(name) {
  if (typeof name === "string" && /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(name)) return name;
}

const spokenLines = new Set(Object.values(phrases).flat());
const thinkingLines = phrases["Thinking it through…"];
const nextLine = new Map();
// Rotate independently for each conversation. Quick turns and tool-first
// turns never use up a line. Keep only a bounded, in-memory position.
function thinkingLine(sessionKey) {
  const index = nextLine.get(sessionKey) ?? Math.floor(Math.random() * thinkingLines.length);
  nextLine.delete(sessionKey);
  nextLine.set(sessionKey, (index + 1) % thinkingLines.length);
  if (nextLine.size > 256) nextLine.delete(nextLine.keys().next().value);
  return thinkingLines[index];
}

// Read the pinned agent's effective model on each turn. A phone can use
// several agents with different policies over the same transport.
export function liveMode(config, agentId) {
  if (agentId) {
    const defaults = config?.agents?.defaults;
    const entry = config?.agents?.entries?.[agentId];
    const primary = value => typeof value === "string" ? value : value?.primary;
    const model = (primary(entry?.model) || primary(defaults?.model))?.split("@")[0];
    if (model && (entry?.models?.[model]?.streaming ?? defaults?.models?.[model]?.streaming) === false)
      return "off";
  }
  const mode = config?.plugins?.entries?.openwaifu?.config?.streaming;
  return ["simple", "smart", "full", "off"].includes(mode) ? mode : "simple";
}

// A partial media marker or inline byte stream cannot be sanitized as if
// the rest of the Markdown were already available. Decline that preview.
function previewable(text) {
  if (typeof text !== "string" || !text.trim() || text.length > 16_000) return false;
  const value = text.trim().toUpperCase();
  if (["NO_REPLY", "HEARTBEAT_OK"].some(token => token.startsWith(value) || value.startsWith(token))) return false;
  return !/(?:!\[|\[\[|data:|media:|mediaTicket=|\/api\/chat\/media\/|<|[\p{Bidi_Control}\p{Cs}]|[^\P{Cc}\t\n\r]|[A-Za-z0-9+/]{256})/iu.test(text);
}

// Optional inference uses only fixed labels and the host's auth, quota and
// model policies. The default agent is implicit for an unbound SDK call.
export function makeNarrator({ config, agentFor, complete, ambientAgent }, agentId) {
  if (!complete) return;
  const model = agentFor?.(agentId)?.utilityModel ?? config?.agents?.defaults?.utilityModel;
  if (model === "") return;
  return async (labels, signal) => {
    const result = await complete({
      purpose: "openwaifu.progress", signal, maxTokens: 256, reasoning: "low", requiredAuthMode: "oauth",
      ...(agentId !== ambientAgent && { agentId }), ...(model && { model }),
      systemPrompt: "Write one brief, factual progress line under 65 characters in plain English. " +
        "Describe the most recent activity. Do not assume success, speculate, or mention tools.",
      messages: [{ role: "user", content: labels.join("\n") }],
    });
    if (result.agentId !== agentId || result.stopReason && result.stopReason !== "stop") return;
    const text = result.text?.trim();
    if (text && text.length <= 80 && !/[\p{C}\p{Zl}\p{Zp}<>\[\]_*#`]/u.test(text)) return text;
  };
}

export function watchTurn({ events, mode, runId, sessionKey, signal, emit, onTool, narrate, committedText, hidden, spokenProgress = true }) {
  if (mode === "off" || !events?.onAgentEvent || !emit || signal?.aborted) return;
  const full = mode === "full";
  const controller = new AbortController();
  let ended = false, committed = false, sequence = -1, revision = 0;
  let status = "", thinking, statusTimer, previewTimer, narrationTimer, waitingTimer, searches = 0;
  const started = Date.now();
  let nextStatus = started + 5000;
  const sent = new Set();
  let snapshot = "", shown = "", nextPreview = 0;
  let unsubscribe, unsubscribeTranscript;
  const labels = [];
  const running = new Map();

  function sendStatus(text) {
    sent.add(text);
    nextStatus = Date.now() + 8000;
    emit({ type: "status", text });
  }
  function publishStatus() {
    statusTimer = undefined;
    if (ended || committed || snapshot || /^(Writing a reply|Finishing up)/.test(status)) return;
    const label = status || "Thinking it through…";
    const phrase = Object.hasOwn(phrases, label) ? phrases[label] : undefined;
    let text = !spokenProgress || !phrase ? label :
      phrase === thinkingLines ? (thinking ??= thinkingLine(sessionKey)) : phrase;
    if (sent.has(text)) {
      if (Date.now() - started < 21000 || label === "Waiting for approval…") return;
      text = spokenProgress ? phrases["Still working…"] : "Still working…";
      if (sent.has(text)) return;
    }
    sendStatus(text);
  }
  function scheduleStatus() {
    if (!statusTimer) statusTimer = setTimeout(publishStatus, Math.max(0, nextStatus - Date.now()));
  }
  function activity(label, record = true, name) {
    status = label;
    revision++;
    if (record) {
      labels.push(label);
      if (labels.length > 6) labels.shift();
    } else labels.length = 0;
    // A visible start supersedes the waiting timer. Keep the name out of
    // summaries and suppress a later generic cue for the same activity.
    if (name) {
      onTool?.(name);
      const text = `I’m calling the “${name}” tool.`;
      clearTimeout(statusTimer);
      statusTimer = undefined;
      sent.add(spokenProgress ? phrases[label] : label);
      sendStatus(spokenProgress && !sent.has(text) ? text : `Tool · ${name}`);
      return;
    }
    scheduleStatus();
  }
  function publishDraft() {
    previewTimer = undefined;
    if (ended || committed || shown === snapshot) return;
    shown = snapshot;
    emit({ type: "delta", text: shown });
    nextPreview = Date.now() + 120;
  }
  function draft(text) {
    snapshot = text;
    if (!text) {
      clearTimeout(previewTimer);
      publishDraft();
    } else if (!previewTimer) {
      if (Date.now() >= nextPreview) publishDraft();
      else previewTimer = setTimeout(publishDraft, nextPreview - Date.now());
    }
  }
  // Only one request can be outstanding. A newer tool, answer or terminal
  // event always wins, even when a provider ignores cancellation.
  let generating = false, narrated = 0;
  async function summarize() {
    if (ended || committed || generating || snapshot || !labels.length || revision === narrated) return;
    generating = true;
    narrated = revision;
    const abort = AbortSignal.any([controller.signal, AbortSignal.timeout(7500)]);
    try {
      const line = await narrate([...labels], abort);
      // Generated lines cannot claim either of the phone's speech formats.
      if (!abort.aborted && !ended && !committed && !snapshot && narrated === revision &&
          line && !spokenLines.has(line) && !/^((I’m calling|I just called) the “|Tool · )/.test(line))
        activity(line, false);
    } catch {
      // A missing route, auth, permission or transient failure should never
      // trigger a second charge or prevent normal activity and final delivery.
      clearInterval(narrationTimer);
    } finally { generating = false; }
  }

  function event(evt) {
    if (ended || committed || evt?.sessionKey !== sessionKey || evt.runId !== runId ||
        !Number.isSafeInteger(evt.seq) || evt.seq <= sequence || !evt.data) return;
    sequence = evt.seq;
    const { stream, data } = evt;
    if (stream === "lifecycle") {
      if (data.phase === "error" || data.aborted) { draft(""); stop(); }
      else if (data.phase === "finishing" || data.phase === "end") activity("Finishing up…", false);
    } else if (stream === "error") {
      draft("");
      stop();
    } else if (stream === "approval") {
      activity(data.phase === "resolved" ? "Continuing…" : "Waiting for approval…");
    } else if (stream === "thinking" && !running.size && !snapshot && !status) {
      // Signal that work has started without reading the thinking payload.
      activity("Thinking it through…", false);
    } else if (stream === "tool") {
      draft("");
      const key = data.toolCallId || data.name;
      if (data.hideFromChannelProgress || data.suppressChannelProgress || hidden(data) && !(data.isError && running.has(key))) return;
      if (data.phase === "start") {
        if (data.toolCallId && running.has(key)) return;
        let label = activities.get(data.name) ?? "Checking details…";
        if (label === "Searching the web…" && ++searches > 1) label = "Searching again…";
        if (running.size < 64) running.set(key, label);
        activity(label, true, toolName(data.name));
      } else if (data.phase === "result" || data.phase === "end") {
        if (!running.delete(key)) return;
        const current = [...running.values()].at(-1);
        activity(current ?? (data.isError ? "Checking the next step…" : "Reviewing results…"));
      }
    } else if (stream === "assistant") {
      if (hidden(data) || data.phase === "commentary" || data.role && data.role !== "assistant") return;
      // An unclassified assistant event can precede a tool call. Only an
      // explicit answer should suppress the first waiting cue.
      if (data.phase !== "final_answer" && !sent.size && !snapshot) return;
      if (status !== "Writing a reply…") activity("Writing a reply…", false);
      if (full) draft(data.phase === "final_answer" && !data.mediaUrls?.length &&
        !data.managedMediaUrls?.length && previewable(data.text) ? data.text : "");
    } else if (stream === "compaction") activity("Organizing context…", false);
  }

  function transcript(update) {
    if (ended || committed || (update?.target?.sessionKey ?? update?.sessionKey) !== sessionKey ||
        (update.runId ?? update.message?.__openclaw?.runId) !== runId) return;
    const text = committedText(update.message);
    if (!previewable(text)) return;
    // Only a committed assistant stop can authorize audio. A final_answer
    // delta alone may still be replaced by a tool call or a failed attempt.
    committed = true;
    emit({ type: "answer", text });
    stop();
  }

  function stop() {
    if (ended) return;
    ended = true;
    clearTimeout(statusTimer);
    clearTimeout(previewTimer);
    clearInterval(narrationTimer);
    clearTimeout(waitingTimer);
    controller.abort();
    signal?.removeEventListener("abort", stop);
    try { unsubscribe?.(); } catch {}
    try { unsubscribeTranscript?.(); } catch {}
  }
  try {
    unsubscribe = events.onAgentEvent(event);
    if (full) unsubscribeTranscript = events.onSessionTranscriptUpdate?.(transcript);
    scheduleStatus();
    waitingTimer = setTimeout(scheduleStatus, 21_000);
    if (mode !== "simple" && narrate) narrationTimer = setInterval(summarize, 18_000);
    signal?.addEventListener("abort", stop, { once: true });
    return stop;
  } catch { stop(); }
}
