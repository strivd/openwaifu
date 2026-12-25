import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { configureShell, installOpenClaw, onPath, shadowingLauncher, updateWindowsPath } from "../launcher/install.mjs";

const unix = { skip: process.platform === "win32" };
function profile(t) {
  const home = mkdtempSync(join(tmpdir(), "ow-profile-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test("macOS and Linux download the official Bash installer and skip the guided wizard", () => {
  for (const platform of ["darwin", "linux"]) {
    let script;
    const calls = [];
    installOpenClaw(platform, (program, args, options) => {
      calls.push(program);
      assert.equal(options.stdio, "inherit");
      if (program === "curl") {
        assert.equal(args.at(-1), "https://openclaw.ai/install.sh");
        script = args[args.indexOf("--output") + 1];
        writeFileSync(script, "# test installer");
      } else {
        assert.deepEqual(args, [script, "--no-onboard"]);
        assert.equal(readFileSync(script, "utf8"), "# test installer");
      }
    });
    assert.deepEqual(calls, ["curl", "bash"]);
    assert.ok(!existsSync(script));
  }
});

test("a failed download never runs Bash and installer failures clean up the file", () => {
  for (const failure of ["curl", "empty", "bash"]) {
    let script;
    const calls = [];
    assert.throws(() => installOpenClaw("linux", (program, args) => {
      calls.push(program);
      if (program === "curl") {
        script = args[args.indexOf("--output") + 1];
        writeFileSync(script, failure === "empty" ? "" : "# test installer");
      }
      if (program === failure) throw Error(failure);
    }), new RegExp(failure));
    assert.deepEqual(calls, failure === "bash" ? ["curl", "bash"] : ["curl"]);
    assert.ok(!existsSync(script));
  }
});

test("Windows runs the official PowerShell installer without the guided wizard", () => {
  const calls = [];
  installOpenClaw("win32", (...args) => calls.push(args));
  assert.equal(calls.length, 1);
  const [program, args, options] = calls[0];
  assert.ok(program.endsWith("\\WindowsPowerShell\\v1.0\\powershell.exe"));
  assert.deepEqual(args.slice(0, -1), ["-NoProfile", "-Command"]);
  assert.ok(args.at(-1).includes("Invoke-WebRequest -UseBasicParsing -Uri 'https://openclaw.ai/install.ps1'"));
  assert.ok(args.at(-1).endsWith(" -NoOnboard"));
  assert.equal(options.stdio, "inherit");
  assert.throws(() => installOpenClaw("unknown", assert.fail), /Unsupported/);
});

test("PATH matches only complete entries with platform-specific separators and casing", () => {
  assert.ok(onPath("/usr/bin", "/opt:/usr/bin/:/bin", false));
  assert.ok(!onPath("/usr/bin", "/usr/bin2:/USR/bin", false));
  assert.ok(onPath("C:\\Program Files\\npm", 'D:\\bin;"c:/PROGRAM FILES/npm/";C:\\bin', true));
  assert.ok(!onPath("C:\\npm", "C:\\npm2;D:\\npm", true));
});

const powershell = process.platform === "win32" ? "powershell.exe" : process.env.OPENWAIFU_TEST_PWSH;
test("Windows PATH preserves unexpanded entries, value type and existing npm directories", { skip: !powershell }, () => {
  // Never open the user's Environment key. Capture exactly what SetValue would write.
  const script = `
    $ErrorActionPreference = 'Stop'
    $key = New-Object PSObject
    $key | Add-Member ScriptMethod GetValue {
      if ($args[0] -ne 'Path' -or $args[2] -ne 'DoNotExpandEnvironmentNames') { throw 'Expected raw Path' }
      return $env:OW_TEST_PATH
    }
    $key | Add-Member ScriptMethod GetValueKind { return 'String' }
    $key | Add-Member ScriptMethod SetValue { return $args -join '|' }
    ${updateWindowsPath}
  `;
  const bin = "C:\\User Files\\npm";
  function update(old) {
    return execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
      encoding: "utf8", env: { ...process.env, OPENWAIFU_BIN: bin, OW_TEST_ROOT: "C:\\User Files", OW_TEST_PATH: old },
    }).trim();
  }
  assert.equal(update(), "Path|" + bin + "|ExpandString");
  assert.equal(update("%OW_TEST_ROOT%\\bin;"), "Path|%OW_TEST_ROOT%\\bin;" + bin + "|String");
  assert.equal(update('C:\\other;"%OW_TEST_ROOT%\\NPM\\"'), "");
});

test("Bash updates the active login and interactive files once and quotes paths literally", unix, t => {
  const home = profile(t);
  const bin = join(home, "it's a $(echo test) folder", "bin");
  const startup = join(home, ".bashrc");
  const login = join(home, ".bash_login");
  writeFileSync(startup, "# custom settings");
  writeFileSync(login, "");
  for (let i = 0; i < 2; i++) configureShell(bin, home, { SHELL: "/bin/bash" });
  assert.ok(!existsSync(join(home, ".profile")));
  assert.ok(!existsSync(join(home, ".bash_profile")));
  assert.ok(readFileSync(startup, "utf8").startsWith("# custom settings\n"));
  for (const file of [startup, login])
    assert.equal(readFileSync(file, "utf8").match(/# OpenWaifu launcher/g)?.length, 1);
  const path = execFileSync("/bin/sh", ["-c", '. "$1"; . "$2"; printf %s "$PATH"', "sh", startup, login],
    { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
  assert.equal(path, "/usr/bin:/bin:" + bin);
});

test("Zsh and Fish use their configured startup directories", unix, t => {
  const home = profile(t);
  const config = join(home, "config");
  configureShell("/opt/npm/bin", home, { SHELL: "/bin/zsh", ZDOTDIR: config });
  assert.ok(!existsSync(join(home, ".zshrc")));
  assert.match(readFileSync(join(config, ".zshrc"), "utf8"), /export PATH=/);
  for (let i = 0; i < 2; i++)
    configureShell("/opt/it's npm/bin", home, { SHELL: "/usr/bin/fish", XDG_CONFIG_HOME: config });
  assert.equal(readFileSync(join(config, "fish", "config.fish"), "utf8").trim(),
    "# OpenWaifu launcher\nfish_add_path --path --append '/opt/it\\'s npm/bin'");
});

test("refuse unsafe directories, unfamiliar shells and symlinked startup files", unix, t => {
  const home = profile(t);
  const env = { SHELL: "/bin/zsh" };
  for (const bin of ["relative", "/opt/npm:/bin", "/opt/npm\n/bin"])
    assert.throws(() => configureShell(bin, home, env), /Invalid/);
  assert.throws(() => configureShell("/bin", home, { SHELL: "/bin/nu" }), /Unsupported/);
  const target = join(home, "managed");
  writeFileSync(target, "# managed");
  symlinkSync(target, join(home, ".zshrc"));
  assert.throws(() => configureShell("/bin", home, env));
  assert.equal(readFileSync(target, "utf8"), "# managed");
});

test("PATH checks skip the npx shim and flag only a different executable before the launcher", unix, t => {
  const home = profile(t);
  const [cache, old, bin] = ["cache", "old", "bin"].map(name => join(home, name));
  for (const dir of [cache, old, bin]) {
    mkdirSync(dir);
    writeFileSync(join(dir, "openwaifu"), "", { mode: 0o700 });
  }
  const installed = join(bin, "openwaifu");
  assert.equal(shadowingLauncher(installed, [cache, old, bin].join(":"), cache), join(old, "openwaifu"));
  assert.equal(shadowingLauncher(installed, [cache, bin, old].join(":"), cache), undefined);
  assert.equal(shadowingLauncher(installed, old, cache), join(old, "openwaifu"));
});
