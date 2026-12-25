// Save the baseline launcher outside dist/ before repacking. With mobile
// dependencies installed, run from plugin/ after pack:host and pack:plugin:
// node test/benchmark.mjs /path/to/openclaw.mjs /path/to/baseline.tgz 2
// Each sample times launch through terminal QR generation. Decoding both
// resolutions happens outside the timer. Calls include simulated installer
// detection, auth and service requests. Processes count real OpenClaw starts.
// Use the same plugin, host and disposable profile harness for both builds.
// Alternate build order to balance filesystem cache and thermal effects.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const [, , entry, baseline, rounds = "2"] = process.argv;
assert.ok(entry && baseline && /^[1-9]$/.test(rounds), "Pass openclaw.mjs baseline.tgz [rounds]");
const version = JSON.parse(readFileSync("package.json")).version;
const builds = { baseline, optimized: "dist/openwaifu-" + version + ".tgz" };
const samples = [];
for (let i = 0; i < Number(rounds); i++) {
  for (const provider of ["chatgpt", "grok"]) {
    const order = Object.keys(builds);
    if ((i % 2 === 0) === (provider === "grok")) order.reverse();
    for (const build of order) {
      const output = execFileSync(process.execPath, ["test/onboarding.mjs", resolve(entry), provider, resolve(builds[build])],
        { encoding: "utf8", timeout: 600000 });
      const sample = JSON.parse(output.split(/\r?\n/).find(line => line.startsWith("BENCH ")).slice(6));
      assert.equal(sample.provider, provider);
      assert.equal(sample.probes, 1);
      samples.push({ build, ...sample });
      console.log(build, JSON.stringify(sample));
    }
  }
}
for (const provider of ["chatgpt", "grok"]) {
  const mean = build => {
    const runs = samples.filter(s => s.provider === provider && s.build === build);
    return runs.reduce((total, s) => total + s.elapsedMs, 0) / runs.length;
  };
  const before = mean("baseline"), after = mean("optimized");
  console.log(provider, { before, after, savedPercent: (100 * (1 - after / before)).toFixed(1) });
}
