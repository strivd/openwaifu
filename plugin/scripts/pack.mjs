import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hostTarget, targets } from "../native.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const { version } = source;

// Fail before packing if a cross-build was mislabeled or a stale binary was copied.
export function checkBinary(bytes, { os, cpu, id }) {
  const arm = cpu === "arm64";
  if (os === "darwin" && bytes.readUInt32LE() === 0xfeedfacf &&
      bytes.readUInt32LE(4) === (arm ? 0x0100000c : 0x01000007) && bytes.readUInt32LE(12) === 2) return;
  if (os === "linux" && bytes.toString("hex", 0, 6) === "7f454c460201" &&
      bytes.readUInt16LE(18) === (arm ? 183 : 62)) return;
  if (os === "win32" && bytes.toString("ascii", 0, 2) === "MZ") {
    if (bytes.includes(Buffer.from("libunwind.dll\0")))
      throw Error("OpenWaifu must run without an external libunwind.dll. Use MSVC or link libunwind statically.");
    const pe = bytes.readUInt32LE(0x3c);
    if (bytes.readUInt32LE(pe) === 0x4550 && bytes.readUInt16LE(pe + 4) === (arm ? 0xaa64 : 0x8664)) return;
  }
  throw Error("Expected a native OpenWaifu host for " + id);
}

function pack(manifest, files, localName) {
  const directory = manifest.bin ? "plugin/launcher" : manifest.cpu && !manifest.private ? "plugin/transport" : "plugin";
  const repository = { ...source.repository, directory };
  files = { ...files, LICENSE: join(root, "LICENSE"), NOTICE: join(root, "NOTICE") };
  const out = join(root, "dist", localName ? "local" : "");
  mkdirSync(out, { recursive: true });
  const cwd = mkdtempSync(join(out, ".pack-"));
  try {
    for (const [dest, src] of Object.entries(files)) {
      const path = join(cwd, dest);
      mkdirSync(dirname(path), { recursive: true });
      copyFileSync(src, path);
      if (dest.startsWith("bin/") || dest === "openwaifu.mjs") chmodSync(path, 0o755);
    }
    writeFileSync(join(cwd, "package.json"), JSON.stringify({
      ...manifest, version, license: source.license, repository, files: Object.keys(files),
    }, null, 2) + "\n");
    const archive = execFileSync(process.execPath, [process.env.npm_execpath,
      "pack", "--ignore-scripts", "--offline", "--silent",
    ], { cwd, encoding: "utf8" }).trim();
    const dest = join(out, localName ?? archive);
    renameSync(join(cwd, archive), dest);
    console.log(dest);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const plugin = { name: source.name, description: source.description, type: source.type, openclaw: source.openclaw };
const pluginFiles = Object.fromEntries([...source.files.filter(path => !path.startsWith("bin/")), "README.md"]
  .map(path => [path, join(root, path)]));

function packHost(id, path) {
  const target = hostTarget(id);
  const { name, os, cpu, executable } = target;
  const binary = path ? resolve(path) : join(root, "bin", executable);
  checkBinary(readFileSync(binary), target);
  const platform = { os: [os], cpu: [cpu], ...(os === "linux" ? { libc: ["glibc"] } : {}) };
  const bin = { ["bin/" + executable]: binary };
  pack({ name, description: "Native OpenWaifu host for " + target.id, ...platform }, bin);
  pack({ ...plugin, ...platform, private: true }, { ...pluginFiles, ...bin }, "openwaifu-" + target.id + ".tgz");
}

function packPlugin() {
  // The source archive is self-contained. The registry package has no bundled
  // executable and pins every target to the same version as the JS bridge.
  pack({
    ...plugin,
    optionalDependencies: Object.fromEntries(targets.map(({ name }) => [name, version])),
  }, pluginFiles);
  pack({
    name: "openwaifu", description: "Install OpenWaifu in OpenClaw and pair a phone.",
    bin: { openwaifu: "openwaifu.mjs" }, engines: { node: ">=24" },
  }, {
    "openwaifu.mjs": join(root, "launcher/openwaifu.mjs"),
    "configure.mjs": join(root, "launcher/configure.mjs"),
    "gateway.mjs": join(root, "launcher/gateway.mjs"),
    "interactive.mjs": join(root, "launcher/interactive.mjs"),
    "install.mjs": join(root, "launcher/install.mjs"),
    "setup.mjs": join(root, "launcher/setup.mjs"),
    "safety.mjs": join(root, "launcher/safety.mjs"),
    "README.md": join(root, "launcher/README.md"),
  });
}

if (import.meta.main) {
  const [mode, id, path] = process.argv.slice(2);
  if (mode === "host") packHost(id, path);
  else if (mode === "plugin") packPlugin();
  else throw Error("Use npm run pack:host or npm run pack:plugin");
}
