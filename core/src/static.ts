// The built GUI (web/dist) served by core itself, so Baton is one process on one port.
// Read from disk on every request: `npm run build` in web/ takes effect at the next page load, no restart.
import { readFile, stat } from "node:fs/promises";
import type http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

/** web/dist next to core/, or BATON_WEB_DIST. */
export const webDist = (): string =>
  process.env.BATON_WEB_DIST ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/dist");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

/** Vite's hashed output (`assets/name-AbC123xy.js`) never changes under the same name. */
const HASHED = /^\/assets\/.+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/;

const compressGzip = promisify(gzip);
const compressBrotli = promisify(brotliCompress);
// Each file version is compressed once and kept, so take the strongest setting: on the 700 KB bundle Brotli 11
// is 16% smaller than the old on-demand 4 (172 KB vs 204 KB), which is seconds on a weak phone network.
const brotliOptions = { params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY } };
const gzipOptions = { level: 9 };
/** `<file>\0<coding>` -> the compressed bytes of one file version (its ETag). web/dist is a few files. */
const compressed = new Map<string, { tag: string; body: Promise<Buffer> }>();
const COMPRESSED_MAX = 64;

/** Same size and mtime = same bytes for web/dist (written by the build, never in place within a millisecond). */
const etagOf = (size: number, mtimeMs: number): string => `W/"${size.toString(36)}-${Math.floor(mtimeMs).toString(36)}"`;

function compressOnce(file: string, tag: string, coding: "br" | "gzip"): Promise<Buffer> {
  const key = `${file}\0${coding}`;
  const hit = compressed.get(key);
  if (hit?.tag === tag) return hit.body;
  const body = readFile(file).then((raw) => (coding === "br" ? compressBrotli(raw, brotliOptions) : compressGzip(raw, gzipOptions)));
  body.catch(() => compressed.delete(key));
  compressed.delete(key);
  compressed.set(key, { tag, body });
  if (compressed.size > COMPRESSED_MAX) compressed.delete(compressed.keys().next().value as string);
  return body;
}

/** If-None-Match holds this tag (weak comparison, list or `*`). */
function notModified(header: string | undefined, tag: string): boolean {
  if (!header) return false;
  const bare = (t: string): string => t.trim().replace(/^W\//, "");
  return header.split(",").some((t) => t.trim() === "*" || bare(t) === bare(tag));
}

export function encoding(accept = ""): "br" | "gzip" | "identity" | null {
  const weights = new Map<string, number>();
  for (const item of accept.split(",")) {
    const match = /^(br|gzip|identity|\*)(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(item.trim());
    if (match) weights.set(match[1].toLowerCase(), Number(match[2] ?? 1));
  }
  const wildcard = weights.get("*");
  const br = weights.get("br") ?? wildcard ?? 0;
  const gz = weights.get("gzip") ?? wildcard ?? 0;
  // Implicit identity is the fallback unless explicitly excluded, including by *;q=0.
  const identity = weights.get("identity");
  if (identity !== undefined && identity > Math.max(br, gz)) return "identity";
  if (br > 0 || gz > 0) return br >= gz ? "br" : "gzip";
  return (identity ?? wildcard) === 0 ? null : "identity";
}

async function fileAt(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** Serves `pathname` from `dist`. Paths that are not files and look like app routes (no extension)
 *  get index.html, for react-router. Never reads outside `dist`. Returns false only for non-GET/HEAD. */
export async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string, dist: string = webDist()): Promise<boolean> {
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") return false;
  const reply = (status: number, body: Buffer | string, headers: Record<string, string>): void => {
    res.writeHead(status, { "x-content-type-options": "nosniff", ...headers });
    res.end(method === "HEAD" ? undefined : body);
  };
  const notFound = (): void => reply(404, "not found", { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  const sendFile = async (file: string, cache: string): Promise<void> => {
    const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    const headers: Record<string, string> = { "content-type": type, "cache-control": cache };
    const text = type.startsWith("text/") || type.includes("json") || type === "image/svg+xml";
    const coding = text ? encoding(req.headers["accept-encoding"]) : "identity";
    if (text) res.appendHeader("Vary", "Accept-Encoding");
    if (!coding) return reply(406, "", { "cache-control": "no-store" });
    const info = await stat(file);
    const tag = etagOf(info.size, info.mtimeMs);
    headers.etag = tag;
    // Revalidating index.html, fonts or mascots.png costs one empty reply instead of the whole file.
    if (notModified(req.headers["if-none-match"] as string | undefined, tag)) {
      return reply(304, "", { etag: tag, "cache-control": cache });
    }
    if (coding !== "identity") headers["content-encoding"] = coding;
    if (method === "HEAD") return reply(200, "", headers);
    reply(200, coding === "identity" ? await readFile(file) : await compressOnce(file, tag, coding), headers);
  };

  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    notFound();
    return true;
  }
  const root = path.resolve(dist);
  const file = path.resolve(root, "." + path.posix.normalize("/" + rel));
  if (rel.includes("\0") || (file !== root && !file.startsWith(root + path.sep))) {
    notFound();
    return true;
  }

  if (file !== root && (await fileAt(file))) {
    const name = path.basename(file);
    const cache = HASHED.test(pathname) ? "public, max-age=31536000, immutable" : name === "index.html" ? "no-cache" : "public, max-age=300";
    await sendFile(file, cache);
    return true;
  }
  // A missing file with an extension (or under /assets/) is a real 404, not an app route.
  if (path.posix.extname(rel) !== "" || rel.startsWith("/assets/")) {
    notFound();
    return true;
  }
  const index = path.join(root, "index.html");
  if (!(await fileAt(index))) {
    reply(503, "Baton web chưa được build: chạy `npm run build` trong web/.", { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    return true;
  }
  await sendFile(index, "no-cache");
  return true;
}

// Live JSON is compressed on every reply, so a fast setting: the 1 MB /api/conductor becomes ~170 KB in ~7 ms.
const liveBrotli = { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } };
const liveGzip = { level: 6 };
const LIVE_MIN = 1024;

/** A JSON API reply, compressed when it is big enough and the browser accepts it. */
export function sendJson(req: http.IncomingMessage, res: http.ServerResponse, status: number, body: string | undefined, headers: Record<string, string>): void {
  const coding = body !== undefined && Buffer.byteLength(body) >= LIVE_MIN ? encoding(req.headers["accept-encoding"]) : "identity";
  if (coding !== "br" && coding !== "gzip") {
    res.writeHead(status, headers);
    res.end(body);
    return;
  }
  const done = (err: Error | null, out: Buffer): void => {
    if (res.destroyed) return;
    if (err) {
      res.writeHead(status, headers);
      res.end(body);
      return;
    }
    res.writeHead(status, { ...headers, "content-encoding": coding, vary: "Accept-Encoding" });
    res.end(out);
  };
  if (coding === "br") brotliCompress(body as string, liveBrotli, done);
  else gzip(body as string, liveGzip, done);
}
