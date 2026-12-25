import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostTarget } from "../native.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const cwd = join(root, "transport");
const xcode = "/Applications/Xcode.app/Contents/Developer";
if (process.platform === "darwin" && existsSync(xcode)) process.env.DEVELOPER_DIR ??= xcode;

if (process.argv[2] === "test") {
  execFileSync("cargo", ["test", "--locked", "--release"], { cwd, stdio: "inherit" });
} else {
  const { executable } = hostTarget();
  const output = execFileSync("cargo", [
    "build", "--locked", "--release", "--bin", "openwaifu-host", "--message-format=json-render-diagnostics",
  ], { cwd, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  const host = output.trim().split("\n").map(line => JSON.parse(line))
    .find(item => item.target?.name === "openwaifu-host" && item.executable);
  if (!host) throw Error("Cargo did not produce openwaifu-host");
  const dest = join(root, "bin", executable);
  mkdirSync(join(root, "bin"), { recursive: true });
  copyFileSync(host.executable, dest);
  chmodSync(dest, 0o755);
}
