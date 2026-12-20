import assert from "node:assert/strict";
import http from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-static-"));
const dist = path.join(tmp, "dist");
process.env.BATON_HOME = path.join(tmp, "home");
process.env.BATON_WEB_DIST = dist;
process.env.BATON_TMUX_SOCKET = `baton-static-test-${process.pid}`;
mkdirSync(path.join(dist, "assets"), { recursive: true });
writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>Baton</title>");
writeFileSync(path.join(dist, "assets", "index-AbCdEf12.js"), "console.log(1)");
writeFileSync(path.join(dist, "favicon.svg"), "<svg/>");
writeFileSync(path.join(dist, "icon.png"), Buffer.from([137, 80, 78, 71]));
const css = ".title { color: navy }\n".repeat(100);
writeFileSync(path.join(dist, "assets", "main-AbCdEf12.css"), css);
writeFileSync(path.join(tmp, "secret.txt"), "KHONG-DUOC-DOC");

const { createServer } = await import("../src/server.ts");

let server: http.Server;
let port = 0;
before(async () => {
  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
});
after(async () => {
  await new Promise((r) => server.close(r));
  rmSync(tmp, { recursive: true, force: true });
});

type Res = { status: number; headers: http.IncomingHttpHeaders; body: string; raw: Buffer };
const call = (p: string, opts: { method?: string; headers?: Record<string, string> } = {}): Promise<Res> =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method: opts.method ?? "GET", path: p, headers: { host: `127.0.0.1:${port}`, ...opts.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: raw.toString(), raw });
      });
    });
    req.on("error", reject);
    req.end();
  });

test("serves index.html at / with no-cache", async () => {
  const r = await call("/");
  assert.equal(r.status, 200);
  assert.match(r.headers["content-type"] ?? "", /text\/html/);
  assert.equal(r.headers["cache-control"], "no-cache");
  assert.match(r.body, /<title>Baton<\/title>/);
});

test("hashed assets are immutable, other files cache briefly", async () => {
  const js = await call("/assets/index-AbCdEf12.js");
  assert.equal(js.status, 200);
  assert.match(js.headers["content-type"] ?? "", /javascript/);
  assert.match(js.headers["cache-control"] ?? "", /immutable/);
  assert.equal(js.body, "console.log(1)");
  const svg = await call("/favicon.svg");
  assert.equal(svg.status, 200);
  assert.equal(svg.headers["content-type"], "image/svg+xml");
  assert.doesNotMatch(svg.headers["cache-control"] ?? "", /immutable/);
});

test("app routes fall back to index.html; missing files and assets are 404", async () => {
  for (const p of ["/sessions", "/sessions/abc-123", "/history?x=1"]) {
    const r = await call(p);
    assert.equal(r.status, 200, p);
    assert.match(r.body, /<title>Baton/, p);
    assert.equal(r.headers["cache-control"], "no-cache", p);
  }
  assert.equal((await call("/assets/missing-AbCdEf12.js")).status, 404);
  assert.equal((await call("/nope.png")).status, 404);
});

test("a rebuilt dist shows at the next load, no restart", async () => {
  writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>Baton v2</title>");
  assert.match((await call("/")).body, /Baton v2/);
  assert.match((await call("/some/route")).body, /Baton v2/);
});

test("negotiates static text by quality, including wildcard exclusions and identity", async () => {
  for (const [accept, coding] of [
    ["gzip, br", "br"], ["br;q=0.4, GZip", "gzip"], ["br;q=0, *;q=1", "gzip"],
    ["gzip;q=0, *;q=1", "br"], ["*;q=0, identity", undefined],
    ["gzip;q=0, br;q=0", undefined], ["gzip;q=0.3, identity;q=0.9", undefined],
    ["zstd", undefined], ["", undefined],
  ] as const) {
    const r = await call("/assets/main-AbCdEf12.css", { headers: { "accept-encoding": accept } });
    assert.equal(r.status, 200);
    assert.equal(r.headers["content-encoding"], coding, accept);
    assert.equal(r.headers.vary, "Accept-Encoding");
    assert.equal(r.headers["cache-control"], "public, max-age=31536000, immutable");
    assert.match(r.headers["content-type"]!, /text\/css/);
    if (coding) assert.ok(r.raw.length < css.length);
    const decoded = coding === "br" ? brotliDecompressSync(r.raw) : coding === "gzip" ? gunzipSync(r.raw) : r.raw;
    assert.equal(decoded.toString(), css);
  }
  for (const accept of ["*;q=0", "identity;q=0, gzip;q=0, br;q=0"]) {
    assert.equal((await call("/", { headers: { "accept-encoding": accept } })).status, 406);
  }
});

test("GET and HEAD agree for SPA and assets and preserve existing CSP and Vary", async () => {
  const headers = { "accept-encoding": "gzip" };
  const policy = (_req: http.IncomingMessage, res: http.ServerResponse) => {
    res.setHeader("Content-Security-Policy", "default-src 'self'");
    res.setHeader("Vary", "Origin");
  };
  server.prependListener("request", policy);
  try {
    for (const url of ["/", "/index.html", "/history", "/assets/index-AbCdEf12.js", "/favicon.svg"]) {
      const plain = await call(url);
      const get = await call(url, { headers });
      const head = await call(url, { method: "HEAD", headers });
      assert.equal(get.headers["content-encoding"], "gzip");
      assert.deepEqual(gunzipSync(get.raw), plain.raw);
      assert.equal(head.raw.length, 0);
      for (const r of [plain, get, head]) {
        assert.equal(r.status, 200);
        assert.equal(r.headers.vary, "Origin, Accept-Encoding");
        assert.equal(r.headers["content-security-policy"], "default-src 'self'");
        assert.equal(r.headers["cache-control"], plain.headers["cache-control"]);
        assert.equal(r.headers["content-type"], plain.headers["content-type"]);
      }
      assert.equal(head.headers["content-encoding"], get.headers["content-encoding"]);
    }
  } finally {
    server.off("request", policy);
  }
});

test("does not compress binary files, API replies or static errors", async () => {
  for (const url of ["/icon.png", "/api/auth/status", "/missing.js"]) {
    const r = await call(url, { headers: { "accept-encoding": "br, gzip" } });
    assert.equal(r.headers["content-encoding"], undefined);
    assert.deepEqual(r.raw, (await call(url)).raw);
  }
});

test("never reads outside dist", async () => {
  for (const p of ["/../secret.txt", "/assets/../../secret.txt", "/%2e%2e/secret.txt", "/%2e%2e%2fsecret.txt", "/..%2f..%2fsecret.txt", "/%00", "/%E0%A4%A"]) {
    const r = await call(p);
    assert.doesNotMatch(r.body, /KHONG-DUOC-DOC/, p);
    assert.notEqual(r.status, 500, p);
  }
});

test("/api is still the API, not the SPA", async () => {
  const r = await call("/api/khong-ton-tai");
  assert.equal(r.status, 404);
  assert.match(r.headers["content-type"] ?? "", /application\/json/);
  assert.deepEqual(JSON.parse(r.body), { error: "not found" });
  const s = await call("/api/auth/status");
  assert.equal(s.status, 200);
  assert.match(s.headers["content-type"] ?? "", /application\/json/);
});

test("static files keep the Host check; non-GET is refused", async () => {
  assert.equal((await call("/", { headers: { host: "evil.example" } })).status, 403);
  assert.equal((await call("/assets/index-AbCdEf12.js", { headers: { host: "evil.example:6856" } })).status, 403);
  assert.equal((await call("/", { method: "POST" })).status, 405);
  const head = await call("/", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.body, "");
});

test("PUB snapshot is hidden behind a proxy, as the old vite front did", async () => {
  for (const h of [{ "tailscale-user-login": "x@y" }, { "x-forwarded-for": "100.1.2.3" }] as Record<string, string>[]) {
    assert.equal((await call("/api/pub/snapshot", { headers: h })).status, 404);
  }
  assert.equal((await call("/api/pub/snapshot", { headers: { host: "localhost.evil.example" } })).status, 403);
  assert.notEqual((await call("/api/pub/snapshot")).status, 404);
});

// Weak mobile network (19/12): non-hashed files (index.html, fonts, mascots.png) expire after 5 minutes.
// Without a validator the phone downloads them again in full; with an ETag it gets an empty 304.
test("non-hashed files carry an ETag and answer If-None-Match with an empty 304", async () => {
  for (const p of ["/", "/favicon.svg", "/icon.png"]) {
    const first = await call(p, { headers: { "accept-encoding": "br" } });
    assert.equal(first.status, 200, p);
    const etag = first.headers.etag;
    assert.ok(etag, `${p} has an ETag`);
    const again = await call(p, { headers: { "accept-encoding": "br", "if-none-match": etag } });
    assert.equal(again.status, 304, p);
    assert.equal(again.raw.length, 0, p);
    assert.equal(again.headers.etag, etag, p);
    assert.equal(again.headers["cache-control"], first.headers["cache-control"], p);
  }
  const stale = await call("/favicon.svg", { headers: { "if-none-match": '"old"' } });
  assert.equal(stale.status, 200);
});

test("an ETag changes when the file changes", async () => {
  const a = (await call("/favicon.svg")).headers.etag;
  writeFileSync(path.join(dist, "favicon.svg"), "<svg><g/></svg>");
  const b = await call("/favicon.svg", { headers: { "if-none-match": a ?? "" } });
  assert.equal(b.status, 200);
  assert.notEqual(b.headers.etag, a);
  writeFileSync(path.join(dist, "favicon.svg"), "<svg/>");
});

test("compressed text is cached per file version and uses strong Brotli", async () => {
  const big = Array.from({ length: 4000 }, (_, i) => `const v${i % 97} = "${"ab".repeat(i % 13)}";`).join("\n");
  writeFileSync(path.join(dist, "assets", "big-AbCdEf12.js"), big);
  const r = await call("/assets/big-AbCdEf12.js", { headers: { "accept-encoding": "br" } });
  assert.equal(r.headers["content-encoding"], "br");
  assert.equal(brotliDecompressSync(r.raw).toString(), big);
  const { brotliCompressSync, constants } = await import("node:zlib");
  const q11 = brotliCompressSync(Buffer.from(big), { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
  assert.ok(r.raw.length <= q11 * 1.02, `br ${r.raw.length} vs q11 ${q11}`);
});

// Weak mobile network (19/12): /api/conductor was ~1 MB of plain JSON on every board refresh.
test("large API replies are compressed when the browser accepts it; small ones stay plain", async () => {
  const plain = await call("/api/baton/status");
  assert.ok(plain.raw.length > 1024, `status is ${plain.raw.length} bytes`);
  for (const [accept, coding, open] of [["br, gzip", "br", brotliDecompressSync], ["gzip", "gzip", gunzipSync]] as const) {
    const r = await call("/api/baton/status", { headers: { "accept-encoding": accept } });
    assert.equal(r.status, 200);
    assert.equal(r.headers["content-encoding"], coding);
    assert.match(r.headers.vary ?? "", /Accept-Encoding/i);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.deepEqual(Object.keys(JSON.parse(open(r.raw).toString())), Object.keys(JSON.parse(plain.body)));
    assert.ok(r.raw.length < plain.raw.length);
  }
  const none = await call("/api/baton/status", { headers: { "accept-encoding": "identity" } });
  assert.equal(none.headers["content-encoding"], undefined);
});
