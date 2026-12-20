import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-uploads-"));
process.env.BATON_HOME = tmp;
const { MAX_UPLOAD, saveUpload, sniffImage, sweepUploads, uploadPath, uploadRoute } = await import("../src/uploads.ts");
after(() => rmSync(tmp, { recursive: true, force: true }));

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

test("sniffImage reads the bytes, not the name", () => {
  assert.equal(sniffImage(PNG), "png");
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0])), "jpg");
  assert.equal(sniffImage(Buffer.from("GIF89a....")), "gif");
  assert.equal(sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), "webp");
  assert.equal(sniffImage(Buffer.from("<svg onload=alert(1)>")), null);
  assert.equal(sniffImage(Buffer.from("MZ executable")), null);
});

test("saveUpload: random name, private file, rejects non-images and oversize", () => {
  const a = saveUpload(PNG);
  assert.match(a.name, /^[0-9a-f-]{36}\.png$/);
  assert.equal(statSync(a.path).mode & 0o777, 0o600);
  assert.equal(uploadPath(a.name), a.path);
  assert.throws(() => saveUpload(Buffer.from("hello")), { status: 415 });
  assert.throws(() => saveUpload(Buffer.alloc(0)), { status: 400 });
  assert.throws(() => saveUpload(Buffer.concat([PNG, Buffer.alloc(MAX_UPLOAD)])), { status: 413 });
});

test("uploadPath refuses names it did not mint", () => {
  for (const bad of ["../../etc/passwd", "a.png", "x/y.png", "00000000-0000-0000-0000-000000000000.svg", 5, undefined]) assert.equal(uploadPath(bad), null);
});

test("sweepUploads removes files older than 7 days only", () => {
  const old = saveUpload(PNG);
  const fresh = saveUpload(PNG);
  const t = (Date.now() - 8 * 86_400_000) / 1000;
  utimesSync(old.path, t, t);
  assert.equal(sweepUploads(), 1);
  assert.equal(existsSync(old.path), false);
  assert.equal(existsSync(fresh.path), true);
});

test("HTTP: upload then fetch the same bytes; bad type and big file are refused", async () => {
  const server = http.createServer((req, res) => void uploadRoute(req, res, req.url ?? "").then((h) => h || (res.writeHead(404), res.end())));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const ok = await fetch(`${base}/api/uploads`, { method: "POST", body: PNG });
    assert.equal(ok.status, 200);
    const { name } = (await ok.json()) as { name: string };
    const got = await fetch(`${base}/api/uploads/${name}`);
    assert.equal(got.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), PNG);
    assert.equal((await fetch(`${base}/api/uploads`, { method: "POST", body: "nope" })).status, 415);
    assert.equal((await fetch(`${base}/api/uploads`, { method: "POST", body: Buffer.alloc(MAX_UPLOAD + 1, 1) })).status, 413);
    assert.equal((await fetch(`${base}/api/uploads/..%2Fsecret.png`)).status, 404);
  } finally {
    server.close();
  }
});
