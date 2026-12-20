import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import type http from "node:http";
import path from "node:path";
import { batonHome } from "./paths.ts";

export const MAX_UPLOAD = 10 * 1024 * 1024;
export const UPLOAD_DAYS = 7;
const NAME = /^[0-9a-f-]{36}\.(png|jpg|gif|webp)$/;
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

export class UploadError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const uploadDir = (): string => path.join(batonHome(), "uploads");

/** The format is read from the bytes, never from the name or content-type the client sent. */
export function sniffImage(b: Buffer): "png" | "jpg" | "gif" | "webp" | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 6 && ["GIF87a", "GIF89a"].includes(b.subarray(0, 6).toString("latin1"))) return "gif";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return null;
}

/** Deletes uploads older than `days`; returns how many went. */
export function sweepUploads(days = UPLOAD_DAYS, now = Date.now()): number {
  const dir = uploadDir();
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const f of readdirSync(dir)) {
    if (!NAME.test(f)) continue;
    try {
      if (now - statSync(path.join(dir, f)).mtimeMs > days * 86_400_000) {
        unlinkSync(path.join(dir, f));
        n++;
      }
    } catch {
      /* already gone */
    }
  }
  return n;
}

export function saveUpload(buf: Buffer): { name: string; path: string; bytes: number } {
  if (buf.length === 0) throw new UploadError(400, "empty upload");
  if (buf.length > MAX_UPLOAD) throw new UploadError(413, "image is larger than 10MB");
  const ext = sniffImage(buf);
  if (!ext) throw new UploadError(415, "only PNG, JPEG, WebP and GIF images are accepted");
  const dir = uploadDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  sweepUploads();
  const name = `${randomUUID()}.${ext}`;
  writeFileSync(path.join(dir, name), buf, { mode: 0o600 });
  return { name, path: path.join(dir, name), bytes: buf.length };
}

/** Absolute path of an existing upload, or null (also for any name we did not mint). */
export function uploadPath(name: unknown): string | null {
  if (typeof name !== "string" || !NAME.test(name)) return null;
  const p = path.join(uploadDir(), name);
  return existsSync(p) ? p : null;
}

function readRaw(req: http.IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > max) {
      req.resume();
      return reject(new UploadError(413, "image is larger than 10MB"));
    }
    let size = 0;
    let over = false;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > max) {
        over = true;
        chunks.length = 0;
      } else if (!over) chunks.push(c);
    });
    req.on("end", () => (over ? reject(new UploadError(413, "image is larger than 10MB")) : resolve(Buffer.concat(chunks))));
    req.on("error", reject);
  });
}

/** POST /api/uploads (raw image bytes) and GET /api/uploads/<name>. False = not an upload route. */
export async function uploadRoute(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): Promise<boolean> {
  const json = (status: number, body: unknown): void => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
  };
  const m = req.method ?? "GET";
  if (m === "POST" && pathname === "/api/uploads") {
    try {
      json(200, saveUpload(await readRaw(req, MAX_UPLOAD)));
    } catch (e) {
      if (e instanceof UploadError) json(e.status, { error: e.message });
      else json(500, { error: e instanceof Error ? e.message : String(e) });
    }
    return true;
  }
  const hit = m === "GET" ? /^\/api\/uploads\/([^/]+)$/.exec(pathname) : null;
  if (hit) {
    const p = uploadPath(hit[1]);
    if (!p) json(404, { error: "no such upload" });
    else {
      res.writeHead(200, { "content-type": MIME[p.slice(p.lastIndexOf(".") + 1)], "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" });
      res.end(readFileSync(p));
    }
    return true;
  }
  return false;
}
