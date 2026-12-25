import { execFileSync } from "node:child_process";
import {
  accessSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync,
  mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, win32 } from "node:path";

export function onPath(bin, path, windows) {
  const paths = windows ? win32 : posix;
  function normalize(dir) {
    const value = paths.resolve(dir);
    return windows ? value.toLowerCase() : value;
  }
  return path.split(paths.delimiter).some(entry => {
    const dir = windows ? entry.trim().replace(/^"(.*)"$/, "$1") : entry;
    return paths.isAbsolute(dir) && normalize(dir) === normalize(bin);
  });
}

// npm exec prepends a temporary bin directory. Only a different, persistent
// executable ahead of the installed launcher needs the operator's attention.
export function shadowingLauncher(command, path, transientBin) {
  const windows = process.platform === "win32";
  const names = windows ? ["openwaifu.com", "openwaifu.exe", "openwaifu.bat", "openwaifu.cmd", "openwaifu.ps1"] : ["openwaifu"];
  const installed = realpathSync(command);
  const temporary = transientBin && existsSync(transientBin) && realpathSync(transientBin);
  for (const raw of path.split(windows ? ";" : ":")) {
    const dir = windows ? raw.trim().replace(/^"(.*)"$/, "$1") : raw;
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      try {
        if (!statSync(candidate).isFile()) continue;
        if (temporary && realpathSync(dir) === temporary) break;
        accessSync(candidate, constants.X_OK);
        if (realpathSync(candidate) === installed) return;
        return candidate;
      } catch { /* Not an executable on this PATH. */ }
    }
  }
}

function appendOnce(file, line) {
  if (!isAbsolute(file)) throw Error("Expected an absolute shell startup file path.");
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const fd = openSync(file, constants.O_CREAT | constants.O_APPEND | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    if (!fstatSync(fd).isFile()) throw Error("Expected a regular shell startup file at " + file);
    if (!readFileSync(fd, "utf8").split("\n").includes(line))
      writeFileSync(fd, "\n# OpenWaifu launcher\n" + line + "\n");
  } finally {
    closeSync(fd);
  }
}

// Append at the end so existing commands retain priority. A login Bash reads
// the first existing profile, while other interactive Bash shells read .bashrc.
export function configureShell(bin, home, env) {
  if (!isAbsolute(bin) || /[:\r\n]/.test(bin)) throw Error("Invalid npm executable directory");
  const shell = basename(env.SHELL || "");
  if (shell === "fish") {
    const config = env.XDG_CONFIG_HOME || join(home, ".config");
    const quoted = bin.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
    appendOnce(join(config, "fish", "config.fish"), "fish_add_path --path --append '" + quoted + "'");
    return;
  }
  const quoted = "'" + bin.replaceAll("'", "'\\''") + "'";
  const line = 'case ":${PATH-}:" in *:' + quoted + ':*) ;; *) export PATH="${PATH:+$PATH:}"' + quoted + ' ;; esac';
  if (shell === "zsh") return appendOnce(join(env.ZDOTDIR || home, ".zshrc"), line);
  if (shell === "bash") {
    const profile = [".bash_profile", ".bash_login", ".profile"].find(file => existsSync(join(home, file)));
    appendOnce(join(home, ".bashrc"), line);
    appendOnce(join(home, profile || ".profile"), line);
    return;
  }
  if (shell === "sh" || shell === "dash") return appendOnce(join(home, ".profile"), line);
  throw Error("Unsupported login shell " + (shell || "(unknown)"));
}

// Keep the registry handle separate so the same logic can run against an
// in-memory key in tests. Preserve %VARIABLE% references and the value type.
export const updateWindowsPath = `
    $old = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')
    $kind = if ($null -eq $old) { 'ExpandString' } else { $key.GetValueKind('Path') }
    $dir = $env:OPENWAIFU_BIN
    foreach ($entry in ([Environment]::ExpandEnvironmentVariables([string]$old) -split ';')) {
      if ($entry.Trim().Trim('"').TrimEnd('\\') -eq $dir.TrimEnd('\\')) { exit 0 }
    }
    $next = if ($old) { $old.TrimEnd(';') + ';' + $dir } else { $dir }
    $key.SetValue('Path', $next, $kind)
`;

function windowsPowerShell() {
  return win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function configureWindows(bin) {
  if (/[;\r\n]/.test(bin)) throw Error("Invalid npm executable directory");
  const script = `
    $ErrorActionPreference = 'Stop'
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
    try { ${updateWindowsPath} } finally { $key.Close() }
    Add-Type -Namespace OpenWaifu -Name Desktop -MemberDefinition '
      [System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
      public static extern System.IntPtr SendMessageTimeout(System.IntPtr wnd, uint msg, System.UIntPtr w, string l, uint flags, uint ms, out System.UIntPtr result);'
    $result = [UIntPtr]::Zero
    [void][OpenWaifu.Desktop]::SendMessageTimeout([IntPtr]65535, 26, [UIntPtr]::Zero, 'Environment', 2, 2000, [ref]$result)
  `;
  execFileSync(windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, OPENWAIFU_BIN: bin }, windowsHide: true, stdio: "inherit",
  });
}

// The launcher follows the installer with baseline setup. Keep the full
// interactive wizard available separately through openwaifu onboard.
export function installOpenClaw(platform = process.platform, exec = execFileSync) {
  const options = { stdio: "inherit" };
  if (platform === "win32") {
    exec(windowsPowerShell(), ["-NoProfile", "-Command",
      "$ErrorActionPreference = 'Stop'\n& ([scriptblock]::Create((Invoke-WebRequest -UseBasicParsing -Uri 'https://openclaw.ai/install.ps1').Content)) -NoOnboard",
    ], options);
    return;
  }
  if (platform !== "darwin" && platform !== "linux") throw Error("Unsupported OpenClaw installer platform.");

  // Finish downloading before executing anything.
  const dir = mkdtempSync(join(tmpdir(), "openwaifu-install-"));
  const file = join(dir, "install.sh");
  try {
    exec("curl", ["-q", "-fsSL", "--proto", "=https", "--output", file, "https://openclaw.ai/install.sh"], options);
    if (!statSync(file).size) throw Error("The OpenClaw installer download was empty.");
    exec("bash", [file, "--no-onboard"], options);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// PATH changes made by a child installer only reach future shells.
export function includeOpenClawBin() {
  const windows = process.platform === "win32";
  const bins = windows
    ? [join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "npm")]
    : [join(homedir(), ".npm-global/bin"), join(homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  for (const bin of bins) {
    if (!isAbsolute(bin) || bin.includes(windows ? ";" : ":") || onPath(bin, process.env.PATH || "", windows)) continue;
    if (!existsSync(join(bin, windows ? "openclaw.cmd" : "openclaw"))) continue;
    process.env.PATH = [process.env.PATH, bin].filter(Boolean).join(windows ? ";" : ":");
    break;
  }
}

// Distro packages can point npm at a root-owned /usr. Check where npm
// would write before installing, without changing the user's npm settings.
function writable(dir) {
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  try {
    accessSync(dir, constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function installLauncher() {
  const { npm_execpath: npm, npm_config_global_prefix: globalPrefix } = process.env;
  if (!npm || !globalPrefix || !isAbsolute(globalPrefix) || !existsSync(join(import.meta.dirname, "package.json")))
    throw Error("Run npx openwaifu install to install the launcher.");
  const windows = process.platform === "win32";
  const prefix = windows || (writable(join(globalPrefix, "lib", "node_modules")) && writable(join(globalPrefix, "bin")))
    ? globalPrefix : join(homedir(), ".local");
  if (prefix !== globalPrefix) console.log("Using a writable user prefix at " + prefix);
  const bin = windows ? prefix : join(prefix, "bin");
  const command = join(bin, windows ? "openwaifu.cmd" : "openwaifu");
  const installed = join(prefix, windows ? "" : "lib", "node_modules", "openwaifu");
  if (!existsSync(installed) || realpathSync(installed) !== realpathSync(import.meta.dirname)) {
    // Copy this exact launcher out of npm's temporary npx cache. No second
    // registry fetch, lifecycle hooks or permanent links to the cache.
    execFileSync(process.execPath, [npm, "install", "--global", "--prefix", prefix, "--install-links",
      "--bin-links", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", import.meta.dirname,
    ], { stdio: "inherit" });
  }
  accessSync(command, constants.X_OK);
  const transientBin = join(dirname(import.meta.dirname), ".bin");
  const shadow = shadowingLauncher(command, process.env.PATH || "", transientBin);
  if (shadow) console.error("Another launcher takes precedence on PATH: " + shadow +
    ". Use " + command + " or put " + bin + " first. To upgrade run npx openwaifu@latest install.");
  if (onPath(bin, process.env.PATH || "", windows)) return;
  try {
    if (windows) configureWindows(bin);
    else configureShell(bin, homedir(), process.env);
  } catch (error) {
    throw Error("Installed openwaifu. Could not update your user PATH. Add " + bin + " manually.\n" + error.message);
  }
  process.env.PATH = [process.env.PATH, bin].filter(Boolean).join(windows ? ";" : ":");
  console.log("Open a new terminal to use openwaifu. Your user PATH now includes " + bin);
}
