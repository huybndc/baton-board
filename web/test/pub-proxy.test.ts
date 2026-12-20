import assert from "node:assert/strict";
import { createServer as createHttpServer, get as httpGet } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createServer, preview } from "vite";

const rawStatus = (port: number, pathname: string): Promise<number | undefined> =>
  new Promise((resolve, reject) => {
    httpGet({ hostname: "127.0.0.1", port, path: pathname }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    }).on("error", reject);
  });

test("dev and preview do not forward PUB snapshots but preserve other API proxy routes", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-proxy-"));
  writeFileSync(path.join(tmp, "index.html"), "<!doctype html>");
  const seen: string[] = [];
  const upstream = createHttpServer((req, res) => {
    seen.push(req.url ?? "");
    res.end("upstream");
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => upstream.once("listening", resolve));
  const oldTarget = process.env.BATON_API_URL;
  process.env.BATON_API_URL = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;
  const configFile = path.resolve("vite.config.ts");
  try {
    const dev = await createServer({ configFile, server: { host: "127.0.0.1", port: 0 }, logLevel: "silent" });
    await dev.listen();
    try {
      const port = (dev.httpServer!.address() as { port: number }).port;
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/pub/snapshot`)).status, 404);
      assert.equal(await rawStatus(port, "/api/other/../pub/snapshot"), 404);
      assert.equal(await rawStatus(port, "/api/other/%2e%2e/pub/snapshot"), 404);
      assert.equal(await (await fetch(`http://127.0.0.1:${port}/api/health`)).text(), "upstream");
    } finally {
      await dev.close();
    }

    const app = await preview({
      configFile,
      build: { outDir: tmp },
      preview: { host: "127.0.0.1", port: 0 },
      logLevel: "silent",
    });
    try {
      const port = (app.httpServer.address() as { port: number }).port;
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/pub/snapshot?x=1`)).status, 404);
      assert.equal(await rawStatus(port, "/api/other/../pub/snapshot"), 404);
      assert.equal(await rawStatus(port, "/api/other/%2e%2e/pub/snapshot"), 404);
      assert.equal(await (await fetch(`http://127.0.0.1:${port}/api/health`)).text(), "upstream");
    } finally {
      await new Promise<void>((resolve, reject) => app.httpServer.close((err) => err ? reject(err) : resolve()));
    }
    assert.deepEqual(seen, ["/api/health", "/api/health"]);
  } finally {
    if (oldTarget === undefined) delete process.env.BATON_API_URL; else process.env.BATON_API_URL = oldTarget;
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    rmSync(tmp, { recursive: true, force: true });
  }
});
