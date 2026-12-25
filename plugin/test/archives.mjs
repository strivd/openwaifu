// Run on the current platform during package creation, or across all eight
// downloaded artifacts after the platform jobs complete.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { hostTarget, targets } from "../native.mjs";
import { checkBinary } from "../scripts/pack.mjs";
import { archive } from "./registry.mjs";

const source = JSON.parse(readFileSync("package.json"));
const repository = { type: "git", url: "git+https://github.com/strivd/openwaifu.git" };
function inspect(name, directory, files) {
  const file = archive(name);
  const entries = execFileSync("tar", ["-tzf", file], { encoding: "utf8" }).trim().split(/\r?\n/);
  const expected = ["LICENSE", "NOTICE", "package.json", ...files].map(path => "package/" + path);
  assert.deepEqual(entries.sort(), expected.sort(), "Unexpected files in " + name);
  const read = path => execFileSync("tar", ["-xOf", file, "package/" + path], { maxBuffer: 128 * 1024 * 1024 });
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.name, name);
  assert.equal(pkg.version, source.version);
  assert.equal(pkg.license, "Apache-2.0");
  assert.deepEqual(pkg.repository, { ...repository, directory });
  assert.ok(!pkg.private);
  assert.deepEqual(read("LICENSE"), readFileSync("LICENSE"));
  assert.deepEqual(read("NOTICE"), readFileSync("NOTICE"));
  return { pkg, read };
}
const launcher = inspect("openwaifu", "plugin/launcher",
  ["README.md", "openwaifu.mjs", "configure.mjs", "interactive.mjs", "gateway.mjs", "install.mjs", "setup.mjs", "safety.mjs"]);
assert.deepEqual(launcher.pkg.bin, { openwaifu: "openwaifu.mjs" });
const plugin = inspect(source.name, "plugin", ["README.md", ...source.files.filter(path => !path.startsWith("bin/"))]);
assert.deepEqual(plugin.pkg.optionalDependencies, Object.fromEntries(targets.map(t => [t.name, source.version])));
const platforms = process.argv.includes("--all") ? targets : [hostTarget()];
for (const target of platforms) {
  const bin = "bin/" + target.executable;
  const { pkg, read } = inspect(target.name, "plugin/transport", [bin]);
  assert.deepEqual(pkg.os, [target.os]);
  assert.deepEqual(pkg.cpu, [target.cpu]);
  assert.deepEqual(pkg.libc, target.os === "linux" ? ["glibc"] : undefined);
  checkBinary(read(bin), target);
}
console.log("Verified contents and metadata of " + (platforms.length + 2) + " npm archives.");
