import http from "node:http";
import { pipeline } from "node:stream";
import { buffer, json } from "node:stream/consumers";
import { isLoopbackPeer } from "./auth.ts";

// Match the original request target, before URL normalization. Prompting uses 16-digit
// opaque hex IDs and numeric cache keys (mtime, plus an optional manual refresh).
function allowed(method: string, target: string): boolean {
  if (!target.startsWith("/api/mockups")) return false;
  const path = target.slice("/api/mockups".length);
  switch (method) {
    case "GET":
      return /^\?scope=(open|done|all)$/.test(path)
        || /^\/[0-9a-f]{16}(\/reply)?$/.test(path)
        || /^\/files\/[0-9a-f]{16}(\?v=\d+(\.\d+)?(&r=\d+)?)?$/.test(path)
        || /^\/files\/[0-9a-f]{16}\/thumb\?w=(240|640)(&v=\d+(\.\d+)?)?$/.test(path);
    case "POST":
    case "DELETE":
      return /^\/files\/[0-9a-f]{16}\/approve$/.test(path)
        || /^\/[0-9a-f]{16}\/requests$/.test(path)
        || (method === "POST" && (/^\/[0-9a-f]{16}\/reply$/.test(path) || /^\/(files\/)?[0-9a-f]{16}\/hidden$/.test(path)));
    case "PUT":
      return /^\/[0-9a-f]{16}\/answers$/.test(path);
    default:
      return false;
  }
}

// Prompting checks these independently, including the original browser Host/Origin
// for its mailbox callback. Never send the Baton session or Next.js routing headers.
const viewerHeaders = [
  "host", "origin", "sec-fetch-site",
  "x-forwarded-host", "x-forwarded-proto", "x-forwarded-for",
];
const responseHeaders = [
  "content-type", "content-length", "content-encoding", "content-security-policy", "x-content-type-options",
  "referrer-policy", "etag", "cache-control", "last-modified", "vary", "expires",
];

function select(headers: http.IncomingHttpHeaders, names: string[]): http.OutgoingHttpHeaders {
  const selected: http.OutgoingHttpHeaders = {};
  for (const name of names) {
    if (headers[name] !== undefined) selected[name] = headers[name];
  }
  return selected;
}

function promptingRequest(port: number, path: string, headers: http.OutgoingHttpHeaders, res?: http.ServerResponse, body?: string) {
  return new Promise<http.IncomingMessage>((resolve, reject) => {
    const request = http.request({
      agent: false, hostname: "127.0.0.1", port, path, headers, method: body === undefined ? "GET" : "POST",
      signal: AbortSignal.timeout(30_000),
    }, resolve);
    res?.once("close", () => request.destroy());
    request.on("error", reject);
    request.end(body);
  });
}

// Forge itself has no mockup write guard. Check this viewer on every request,
// without a conditional GET, and never reuse a decision across requests.
async function forgePermission(port: number, headers: http.OutgoingHttpHeaders, res: http.ServerResponse) {
  const reply = await promptingRequest(port, "/api/mockups?scope=open", headers, res);
  const status = reply.statusCode ?? 502;
  if (status !== 200) {
    reply.destroy();
    return [401, 403, 503].includes(status) ? status : 502;
  }
  try {
    const list = await json(reply) as { auth?: { canWrite?: unknown } } | null;
    return list?.auth?.canWrite === true ? 200 : 403;
  } catch {
    return 502;
  }
}

type Send = (status: number, body: unknown) => void;
type Deliver = (id: string, text: string) => Promise<unknown>;
type Prepared = {
  recipient?: { id?: unknown; title?: unknown };
  text?: unknown;
  selection?: { id?: unknown; name?: unknown };
};

async function approveSelection(port: number, headers: http.OutgoingHttpHeaders, selection: Prepared["selection"]) {
  const { id, name } = selection ?? {};
  if (typeof id !== "string" || !/^[0-9a-f]{16}$/.test(id) || typeof name !== "string" || !name.trim()) return;
  const body = JSON.stringify({ expectedName: name, singleVariant: true });
  const reply = await promptingRequest(port, `/api/mockups/files/${id}/approve`, {
    ...headers, "content-length": Buffer.byteLength(body),
  }, undefined, body);
  if (reply.statusCode !== 200) {
    reply.destroy();
    return;
  }
  const data = await json(reply) as { task?: unknown };
  if (data?.task && typeof data.task === "object" && !Array.isArray(data.task)) return data.task;
}

async function remoteReply(
  port: number, path: string, headers: http.OutgoingHttpHeaders, body: string, recipientId: unknown,
  res: http.ServerResponse, send: Send, deliver: Deliver,
) {
  const reply = await promptingRequest(port, path, { ...headers, "x-baton-delivery": "prepare" }, res, body);
  const status = reply.statusCode ?? 502;
  const media = reply.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (media && media !== "application/json" && media !== "text/plain") {
    reply.destroy();
    return send(502, { error: "Không đọc được phản hồi từ Prompting." });
  }
  if (status >= 300 && status < 400) {
    reply.destroy();
    return send(502, { error: "Prompting yêu cầu chuyển hướng." });
  }
  const raw = await buffer(reply);
  let data: Prepared;
  try {
    data = JSON.parse(raw.toString("utf8"));
  } catch {
    return send(502, { error: "Không đọc được phản hồi từ Prompting." });
  }
  if (res.destroyed) return;
  if (!data || typeof data !== "object" || Array.isArray(data)) return send(502, { error: "Phản hồi không hợp lệ." });
  // A legacy service may already have delivered this message. Never try again.
  if (!Object.hasOwn(data, "text")) {
    res.writeHead(status, { "cache-control": "no-store", ...select(reply.headers, responseHeaders) });
    res.end(raw);
    return;
  }
  if (status !== 200 || typeof data.text !== "string") {
    return send(status >= 400 ? status : 502, { error: "Prompting chưa xác nhận nội dung gửi." });
  }
  const { id, title } = data.recipient ?? {};
  if (typeof id !== "string" || id !== recipientId || typeof title !== "string") {
    return send(409, { error: "Phiên nhận đã thay đổi. Kiểm tra lại trước khi gửi." });
  }
  const recipient = { id, title };
  await deliver(id, data.text);
  if (!data.selection) return send(200, { recipient });
  // Delivery is final. Do not tie the rename to the phone's connection or prompt a retry.
  const task = await approveSelection(port, headers, data.selection).catch(() => undefined);
  send(200, task ? { recipient, task } : { recipient, warning: "Chưa đánh dấu được bản đã chọn." });
}

export async function mockups(
  req: http.IncomingMessage, res: http.ServerResponse, port: number,
  readBody: () => Promise<Record<string, unknown>>, send: Send, deliver?: Deliver,
) {
  const method = req.method!;
  const forge = method === "POST" && req.url === "/api/mockups/forge";
  if (!forge && !allowed(method, req.url!)) return send(404, { error: "Unknown mockup route" });
  const path = forge ? "/api/forge" : req.url!;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === req.socket.localPort) {
    return send(503, { error: "Cổng Prompting không hợp lệ.", code: "prompting_unavailable" });
  }
  const prepare = deliver && method === "POST" && path.endsWith("/reply");
  const headers = select(req.headers, forge || prepare ? viewerHeaders : [...viewerHeaders, "content-type", "if-none-match"]);
  // The server already checked the remote Host, Origin and Baton session. Only a local
  // Serve proxy may assert identity. Never copy client-supplied X-Proxy-User-* headers.
  const login = req.headers["tailscale-user-login"];
  const name = req.headers["tailscale-user-name"];
  if (isLoopbackPeer(req) && headers["x-forwarded-proto"] === "https"
    && headers["x-forwarded-host"] && headers["x-forwarded-for"]
    && typeof login === "string" && login.trim() && !login.includes(",")) {
    headers["x-proxy-user-login"] = login;
    if (typeof name === "string") headers["x-proxy-user-name"] = name;
  }
  let body: string | undefined;
  if (method !== "GET") {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
      return send(415, { error: "Chỉ nhận JSON.", code: "json_required" });
    }
    const input = await readBody();
    body = JSON.stringify(input);
    if (forge) {
      const status = await forgePermission(port, headers, res);
      if (status !== 200) {
        return send(status, { error: status === 403 ? "Bạn chỉ có quyền xem." : "Không kiểm tra được quyền sửa mockup." });
      }
    }
    headers["content-type"] = req.headers["content-type"];
    headers["content-length"] = Buffer.byteLength(body);
    if (prepare) {
      return remoteReply(port, path, headers, body, input.recipientId, res, send, deliver);
    }
  }
  if (res.destroyed) return;
  const upstream = http.request({ agent: false, hostname: "127.0.0.1", port, method, path, headers }, reply => {
    const status = reply.statusCode!;
    if (status >= 300 && status < 400 && status !== 304) {
      reply.destroy();
      return send(502, { error: "Prompting yêu cầu chuyển hướng." });
    }
    // Never serve a Next.js error page or unsandboxed HTML on the board's origin.
    const csp = String(reply.headers["content-security-policy"] ?? "");
    if (reply.headers["content-type"]?.toLowerCase().startsWith("text/html")
      && !/(?:^|;)\s*sandbox(?:\s+allow-scripts)?\s*(?:;|$)/i.test(csp)) {
      reply.destroy();
      return send(502, { error: "Prompting trả về HTML thiếu sandbox." });
    }
    res.writeHead(status, { "cache-control": "no-store", ...select(reply.headers, responseHeaders) });
    pipeline(reply, res, err => { if (err) res.destroy(); });
  });
  res.once("close", () => upstream.destroy());
  upstream.setTimeout(30_000, () => upstream.destroy(new Error("timeout")));
  upstream.on("error", () => {
    if (res.headersSent || res.destroyed) return res.destroy();
    send(503, { error: "Không kết nối được với Prompting để xử lý mockup.", code: "prompting_unavailable" });
  });
  upstream.end(body);
}
