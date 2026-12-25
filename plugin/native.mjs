import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { createRequire } from "node:module";
import { toNamespacedPath } from "node:path";
import { fileURLToPath } from "node:url";

// Node reports Linux for Omarchy as well. npm filters on the Node OS/CPU pair.
export const targets = ["darwin", "linux", "win32"].flatMap(os =>
  ["arm64", "x64"].map(cpu => ({
    os, cpu, id: os + "-" + cpu,
    name: "@strivd/openwaifu-host-" + os + "-" + cpu,
    executable: os === "win32" ? "openwaifu-host.exe" : "openwaifu-host",
  })),
);

export function hostTarget(id = process.platform + "-" + process.arch) {
  const target = targets.find(entry => entry.id === id);
  if (!target) throw Error("Unsupported OpenWaifu host " + id + ". Use macOS, Linux or Windows on x64 or ARM64.");
  return target;
}

export function resolveHost() {
  const { name, executable, os, cpu } = hostTarget();
  const require = createRequire(import.meta.url);
  const manifest = require("./package.json");
  const local = !manifest.optionalDependencies;
  try {
    let path;
    if (local) {
      if ((manifest.os && !manifest.os.includes(os)) || (manifest.cpu && !manifest.cpu.includes(cpu)))
        throw Error("Wrong platform for the plugin archive");
      path = fileURLToPath(new URL("./bin/" + executable, import.meta.url));
    } else {
      const host = require(name + "/package.json");
      if (host.name !== name || host.version !== manifest.version || manifest.optionalDependencies[name] !== host.version
          || !host.os?.includes(os) || !host.cpu?.includes(cpu))
        throw Error("Mismatched OpenWaifu host package");
      path = require.resolve(name + "/bin/" + executable);
    }
    accessSync(path, constants.X_OK);
    // OpenClaw can stage the native executable beyond Windows MAX_PATH.
    return process.platform === "win32" ? toNamespacedPath(path) : path;
  } catch (cause) {
    const remedy = local ? "Install the archive for " + os + "-" + cpu + " or build on this machine with npm run build."
      : "Reinstall the plugin with npm optional dependencies enabled.";
    throw Error("Cannot load " + name + "@" + manifest.version + ". " + remedy, { cause });
  }
}

export function checkHost() {
  const binary = resolveHost();
  const { os, cpu, id } = hostTarget();
  const expected = "openwaifu-host/2 " + ({ darwin: "macos", win32: "windows", linux: "linux" })[os] + " " +
    (cpu === "arm64" ? "aarch64" : "x86_64");
  try {
    const output = execFileSync(binary, ["health"], {
      encoding: "utf8", timeout: 5000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {},
    });
    if (output.trim() !== expected) throw Error("Unexpected host response");
    return "OpenWaifu native host ready (" + id + ").";
  } catch (cause) {
    throw Error("OpenWaifu host check failed. Reinstall the matching " + id + " package.", { cause });
  }
}
