// Serve only locally packed files on an ephemeral loopback port. No npm login,
// external registry, or preinstalled plugin is needed for these tests.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { hostTarget } from "../native.mjs";

const { name, version } = JSON.parse(readFileSync("package.json"));
export function archive(pkg) {
  return resolve("dist", pkg.replace(/^@/, "").replace("/", "-") + "-" + version + ".tgz");
}

export async function withRegistry(test) {
  const files = new Map();
  const downloads = new Set();
  for (const pkg of ["openwaifu", name, hostTarget().name]) {
    const file = archive(pkg);
    const manifest = JSON.parse(execFileSync("tar", ["-xOf", file, "package/package.json"]));
    const content = readFileSync(file);
    const integrity = "sha512-" + createHash("sha512").update(content).digest("base64");
    files.set(pkg, { manifest, content, integrity });
  }
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url.split("?")[0].slice(1));
    const pkg = path.replace(/\/-\/package\.tgz$/, "");
    const entry = files.get(pkg);
    if (!entry || req.method !== "GET") {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end('{"error":"Unknown test package"}');
    }
    const { manifest, content, integrity } = entry;
    if (path !== pkg) {
      downloads.add(pkg);
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": content.length });
      return res.end(content);
    }
    const dist = { integrity, tarball: registry + pkg + "/-/package.tgz" };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ name: pkg, "dist-tags": { latest: version },
      versions: { [version]: { ...manifest, dist } } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const registry = "http://127.0.0.1:" + server.address().port + "/";
  try {
    await test(registry, downloads);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
