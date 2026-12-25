import { createHash } from "node:crypto";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_SOURCE = 12 * 1024 * 1024;
const MAX_IMAGE = 2 * 1024 * 1024; // Base64 plus JSON must fit a 4 MiB Iroh reply.
const raster = /^data:image\/(?:png|jpeg|webp|gif);base64,/i;
const imageFile = /\.(?:png|jpe?g|gif|webp)$/i;

function mime(bytes) {
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
  if (/^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) return "image/gif";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  throw Error("Unsupported image");
}

async function asImage(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_SOURCE) throw Error("Invalid image");
  const type = mime(bytes);
  if (bytes.length <= MAX_IMAGE) return { image: "data:" + type + ";base64," + bytes.toString("base64") };
  const { resizeToJpeg } = await import("openclaw/plugin-sdk/media-runtime");
  const preview = await resizeToJpeg({ buffer: bytes, maxSide: 1600, quality: 82, withoutEnlargement: true });
  if (preview.length > MAX_IMAGE) throw Error("Image too large");
  return { image: "data:image/jpeg;base64," + preview.toString("base64") };
}

// Signed download URLs never leave the host. Only accept a ticket for the
// expected session on the local Gateway, without following redirects.
async function downloadManaged(route, config, signal) {
  const { resolveGatewayPort } = await import("openclaw/plugin-sdk/gateway-config-runtime");
  const { readResponseWithLimit } = await import("openclaw/plugin-sdk/media-runtime");
  const scheme = config.gateway?.tls?.enabled ? "https" : "http";
  const response = await fetch(scheme + "://127.0.0.1:" + resolveGatewayPort(config) + route, {
    redirect: "error", signal,
  });
  if (!response.ok) throw Error("Image unavailable");
  return readResponseWithLimit(response, MAX_SOURCE);
}

async function loadMedia(kind, value, config, agentId, signal) {
  if (kind === "external") {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) throw Error("Invalid image URL");
    const { loadOutboundMediaFromUrl } = await import("openclaw/plugin-sdk/outbound-media");
    return (await loadOutboundMediaFromUrl(url.href, {
      maxBytes: MAX_SOURCE, optimizeImages: false, requestInit: { signal },
    })).buffer;
  }

  // OpenClaw's general outbound loader also permits inbound media. Use
  // explicit roots so a model-provided path cannot read a phone's uploads.
  const { root } = await import("openclaw/plugin-sdk/infra-runtime");
  const { getMediaDir } = await import("openclaw/plugin-sdk/media-runtime");
  const dir = getMediaDir();
  const read = async (folder, file) => (await (await root(folder)).read(file, {
    maxBytes: MAX_SOURCE, symlinks: "reject", hardlinks: "reject", nonBlockingRead: true,
  })).buffer;
  if (kind === "inbound") return read(join(dir, "inbound"), value);
  const { resolveAgentWorkspaceDir } = await import("openclaw/plugin-sdk/agent-runtime");
  const workspace = resolveAgentWorkspaceDir(config, agentId);
  const path = value.startsWith("file://") ? fileURLToPath(value) : resolve(workspace, value);
  const folders = [join(dir, "outbound"), join(dir, "generated")];
  if (kind === "outbound") folders.push(workspace);
  for (const folder of folders) {
    const file = relative(folder, path);
    if (!isAbsolute(file) && file !== ".." && !file.startsWith(".." + sep)) return read(folder, file);
  }
  throw Error("Out of scope");
}

// Only grant reads of image sources actually returned for this phone. A
// request cannot specify a URL, filesystem path, artifact or session key.
export function createImages({ rpc, config = {}, download = downloadManaged, load = loadMedia }) {
  const sources = new Map();
  let size = 0;
  function remember(sessionKey, kind, value) {
    const id = createHash("sha256").update(sessionKey + "\0" + kind + "\0").update(value).digest("hex");
    const prior = sources.get(id);
    if (prior) sources.delete(id);
    else size += value.length;
    sources.set(id, { sessionKey, kind, value });
    while (sources.size > 8192 || size > 32 * 1024 * 1024) {
      const oldest = sources.keys().next().value;
      size -= sources.get(oldest).value.length;
      sources.delete(oldest);
    }
    return kind === "external" ? "external:" + id : id;
  }

  function collect(sessionKey, message, blocks, text) {
    const images = [];
    const structured = new Set();
    const assistant = message.role === "assistant";
    function add(kind, value) {
      if (typeof value !== "string" || !value || value.length > (kind === "inline" ? MAX_SOURCE * 4 / 3 : 8192)) return;
      const id = remember(sessionKey, kind, value);
      images.push(id);
    }
    function media(value, directive = false) {
      if (typeof value !== "string" || (directive && structured.has(value))) return;
      if (!directive) structured.add(value);
      if (raster.test(value)) return add("inline", value.replace(raster, ""));
      const route = "/api/chat/media/outgoing/" + encodeURIComponent(sessionKey) + "/";
      if (assistant && !directive && value.startsWith(route)) {
        const match = /^([a-f0-9-]{36})\/full$/.exec(value.slice(route.length));
        if (match) add("artifact", "artifact_managed_image_" + match[1]);
        return;
      }
      if (assistant && /^https:\/\//i.test(value)) return add("external", value);
      if (assistant && imageFile.test(value) && (value.startsWith("file://") || !/^(?:[a-z]+:|\/\/)/i.test(value)))
        return add(directive ? "generated" : "outbound", value);
      if (!assistant && /^media:\/\/inbound\/[\w.-]+$/i.test(value) && imageFile.test(value))
        add("inbound", value.slice("media://inbound/".length));
    }

    for (const block of blocks) {
      if (block.type === "image" || block.type === "image_url") {
        const data = block.data ?? block.source?.data ?? block.content;
        if (block.artifactId) add("artifact", block.artifactId);
        else if (typeof data === "string" && data) add("inline", data.replace(raster, ""));
        else media(block.url ?? block.openUrl ?? block.source?.url ?? block.image_url?.url ?? block.image_url ?? block.mediaUrl);
      } else if (assistant && (!block.type || block.type === "text")) {
        for (const url of Array.isArray(block.mediaUrls) ? block.mediaUrls : [block.mediaUrl]) media(url);
      }
    }
    // The Gateway can expose both projected image blocks and the underlying
    // media facts. Prefer the projected blocks, including repeated photos.
    if (!images.length) {
      if (!assistant && Array.isArray(message.__openclaw?.media)) {
        for (const fact of message.__openclaw.media) media(fact?.url ?? fact?.path);
      } else if (assistant) {
        const urls = message.openclawDelivery?.mediaUrls ?? message.mediaUrls;
        for (const url of Array.isArray(urls) ? urls : [message.mediaUrl]) media(url);
      }
    }
    if (assistant) {
      const known = new Set(images);
      text = stripImageText(text, url => {
        const count = images.length;
        media(url, true);
        if (images.length > count && known.has(images.at(-1))) images.pop();
      });
    }
    return images.length ? { text, images } : { text };
  }

  async function read(sessionKey, id, signal, agentId) {
    const source = sources.get(id);
    if (!source || source.sessionKey !== sessionKey) throw Error("Unknown image");
    const { kind, value } = source;
    const timeout = AbortSignal.timeout(30_000);
    signal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    if (kind === "inline") return asImage(Buffer.from(value, "base64"));
    if (kind !== "artifact") return asImage(await load(kind, value, config, agentId, signal));
    const result = await rpc("artifacts.download", { json: true, timeout: "15000" },
      { sessionKey, artifactId: value }, { progress: false, signal });
    const { artifact, encoding, data, url } = result;
    if (artifact?.id !== value || artifact.type !== "image" || artifact.sessionKey !== sessionKey)
      throw Error("Invalid image artifact");
    if (encoding === "base64" && typeof data === "string" && data.length <= MAX_SOURCE * 4 / 3)
      return asImage(Buffer.from(data, "base64"));
    const prefix = "/api/chat/media/outgoing/" + encodeURIComponent(sessionKey) + "/";
    if (typeof url !== "string" || !url.startsWith(prefix) ||
        !/^[\w-]+\/full\?mediaTicket=[\w.%-]+$/.test(url.slice(prefix.length))) throw Error("Invalid image ticket");
    return asImage(await download(url, config, signal));
  }
  return { collect, read };
}

// Keep inline bytes and MEDIA directives out of text, speech and push previews.
// Never interpret paths in arbitrary Markdown or a user's prompt as files.
export function stripImageText(text, onImage = () => {}) {
  return text.replace(/^[ \t]*MEDIA:[ \t]*([^\r\n]+)$/gim, (_, source) => {
    onImage(source.trim());
    return "";
  }).replace(/!\[[^\]\n]{0,512}\]\((https:\/\/[^\s)]+|data:image\/[\w+.-]+;base64,[\w+/=]+)\)/gi, (_, url) => {
    onImage(url);
    return "";
  }).replace(/data:image\/[\w+.-]+;base64,[\w+/=]+/gi, url => {
    onImage(url);
    return "";
  });
}
