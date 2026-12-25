// Release binaries embed Rust source locations even with debug symbols stripped.
// Remap the checkout and toolchain paths before compiling every dependency.
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const root = dirname(import.meta.dirname)
const env = { ...process.env, CARGO_PROFILE_RELEASE_STRIP: 'symbols' }
const flags = env.CARGO_ENCODED_RUSTFLAGS?.split('\x1f') ?? (env.RUSTFLAGS ?? '').split(/\s+/).filter(Boolean)
const paths = new Map([
  [homedir(), '/build'],
  [env.CARGO_HOME || join(homedir(), '.cargo'), '/cargo'],
  [env.RUSTUP_HOME || join(homedir(), '.rustup'), '/rustup'],
  [root, '/openwaifu'],
])
// rustc uses the last matching prefix. Encoded flags preserve spaces on Windows.
for (const [path, replacement] of paths)
  flags.push('--remap-path-prefix=' + resolve(path) + '=' + replacement)
env.CARGO_ENCODED_RUSTFLAGS = flags.join('\x1f')
// Compile the Rust tests with the same paths and strip settings as the host.
// Cargo can then reuse the release dependencies in the next build step.
const mode = process.argv[2] ?? 'host'
if (!['host', 'test'].includes(mode)) throw Error('Expected host or test.')
execFileSync(process.execPath, ['scripts/build.mjs', mode], { cwd: join(root, 'plugin'), stdio: 'inherit', env })
