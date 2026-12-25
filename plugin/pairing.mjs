import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

async function invoke(args, failure) {
  const child = spawn(process.execPath, [process.argv[1], ...args], { stdio: "inherit" });
  const [code, signal] = await once(child, "exit");
  if (signal || code !== 0) throw Error(failure);
}

export async function onboard(args, run = invoke) {
  if (args.some(arg => /^--(?:profile|dev)(?:=|$)/.test(arg)))
    throw Error("Select the OpenClaw profile before the onboard command.");
  await run(["onboard", ...args], "OpenClaw onboarding did not finish.");
  if (args.some(arg => ["-h", "--help", "-V", "--version", "--dry-run"].includes(arg))) return;
  // A fresh invocation re-reads the roster, profile and enabled plugins.
  await run(["openwaifu", "pair"], "Onboarding finished but pairing failed. Check openclaw agents list.");
}

// Both ends normalize hex to lowercase. Uppercase lets the QR encoder use
// alphanumeric segments and keeps the padded code within 29 terminal rows.
export function scanPayload(pairing) {
  return JSON.stringify({
    ...pairing, host: pairing.host.toUpperCase(), token: pairing.token.toUpperCase(),
  });
}

const reset = "\x1b[0m";

export function terminalQr(compact, { appleTerminal = false } = {}) {
  // OpenClaw's compact renderer supplies one quiet module on each side.
  // Use cell backgrounds for solid areas. Full-block glyphs have gaps between
  // lines in Apple Terminal, breaking the three finder patterns.
  const rows = stripVTControlCharacters(compact).replace(/\r?\n$/, "").split(/\r?\n/);
  const width = rows[0].length;
  if (!width || rows.some(row => row.length !== width || /[^ ▀▄█]/.test(row))) return compact;
  // Palette entries 16 and 231 stay black and white even on tinted Mac themes.
  const white = appleTerminal ? "\x1b[38;5;16;48;5;231m" : "\x1b[30;107m";
  const black = appleTerminal ? "\x1b[38;5;231;48;5;16m" : "\x1b[97;40m";
  const blank = white + " ".repeat(width + 6) + reset;
  const lines = rows.map(row => {
    let line = white + "   ";
    let background = white;
    for (const cell of row) {
      const next = cell === "█" || cell === "▀" ? black : white;
      if (next !== background) line += next;
      background = next;
      line += cell === "▀" || cell === "▄" ? "▄" : " ";
    }
    // Apple Terminal antialiases the bottom scanline of ▄. An underline in
    // the same foreground color fills it. Never underline background spaces.
    if (appleTerminal) line = line.replace(/▄+/g, "\x1b[4m$&\x1b[24m");
    return line + "   " + reset;
  });
  return [blank, blank, ...lines, blank].join("\n");
}

// Pass the image over stdin. The credential never enters a URL, a command
// argument, a temporary file or the system's recent documents list.
const panel = `
ObjC.import('AppKit')
const app = $.NSApplication.sharedApplication
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory)
const bytes = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
const image = $.NSImage.alloc.initWithData(bytes)
const side = Math.min(image.size.width, Math.floor($.NSScreen.mainScreen.visibleFrame.size.height * 0.65))
const view = $.NSImageView.alloc.initWithFrame($.NSMakeRect(0, 0, side, side))
view.imageScaling = $.NSImageScaleProportionallyDown
view.image = image
const alert = $.NSAlert.alloc.init
alert.messageText = 'Pair OpenWaifu'
alert.informativeText = 'Scan with OpenWaifu on a phone you trust. This one-time code grants access to your agent and its tools. It expires in five minutes.'
alert.accessoryView = view
alert.addButtonWithTitle('Close')
app.activateIgnoringOtherApps(true)
alert.runModal
`;

export async function showPairingWindow(png, pairing, stateDir) {
  const child = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", panel],
    { stdio: ["pipe", "ignore", "ignore"] });
  child.stdin.on("error", () => child.kill());
  child.stdin.end(Buffer.from(png, "base64"));
  // Hide the window as soon as the code is used, replaced or expired.
  const timer = setInterval(async () => {
    try {
      const pending = JSON.parse(await readFile(join(stateDir, "pending.json"), "utf8"));
      const prefix = pending.agentId ? pending.agentId + ":" : "";
      const digest = createHash("sha256").update(prefix + pairing.token.toLowerCase()).digest("hex");
      if (pending.digest === digest && Date.now() < pending.expires * 1000) return;
    } catch { /* A successful redemption removes the pending file. */ }
    child.kill();
  }, 1000);
  try {
    const [status] = await once(child, "exit");
    if (status && !child.killed) throw new Error("Could not open the pairing window");
  } finally {
    clearInterval(timer);
  }
}
