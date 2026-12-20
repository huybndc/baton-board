import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-auth-"));
process.env.BATON_HOME = tmp;
process.env.BATON_TMUX_SOCKET = `baton-auth-test-${process.pid}`;
process.env.BATON_ALLOWED_HOSTS = "box.tail.ts.net";

const auth = await import("../src/auth.ts");
const { createServer } = await import("../src/server.ts");

after(() => rmSync(tmp, { recursive: true, force: true }));

// What `tailscale serve` adds (measured 2026-12-04 from the Mac through :8443).
const TS = {
  host: "box.tail.ts.net:8443",
  "tailscale-headers-info": "https://tailscale.com/s/serve-headers",
  "tailscale-user-login": "huy@github",
  "x-forwarded-for": "100.64.0.11",
  "x-forwarded-host": "box.tail.ts.net:8443",
  "x-forwarded-proto": "https",
};
const req = (headers: Record<string, string>, remoteAddress = "127.0.0.1") => ({ headers, socket: { remoteAddress } });

test("isRemote: local only for a loopback socket, a loopback Host and no proxy header", () => {
  assert.equal(auth.isRemote(req({ host: "127.0.0.1:6856" })), false);
  assert.equal(auth.isRemote(req({ host: "localhost:34567" }, "::ffff:127.0.0.1")), false);
  assert.equal(auth.isRemote(req({ host: "[::1]:6856" }, "::1")), false);
  assert.equal(auth.isRemote(req(TS)), true);
  // the real name alone, with no header, is still remote
  assert.equal(auth.isRemote(req({ host: "box.tail.ts.net:8443" })), true);
  // a loopback Host does not make a proxied call local
  for (const h of ["tailscale-user-login", "x-forwarded-for", "x-forwarded-host", "forwarded", "x-real-ip"]) {
    assert.equal(auth.isRemote(req({ host: "127.0.0.1:6856", [h]: "x" })), true, h);
  }
  assert.equal(auth.isRemote(req({ host: "127.0.0.1:6856" }, "100.64.0.11")), true);
  assert.equal(auth.isRemote(req({})), true);
});

test("password: no strength rule (only not empty, ≤200), scrypt on disk with mode 600, change revokes devices", async () => {
  const now = new Date("2026-12-04T05:00:00Z");
  await assert.rejects(auth.setPassword("", now), auth.PasswordRule);
  await assert.rejects(auth.setPassword("x".repeat(201), now), /200/);
  assert.equal(auth.passwordSet(), false);
  await auth.setPassword("abc", now);
  assert.equal(await auth.verifyPassword("abc"), true, "a short password is allowed");
  await auth.setPassword("dung-mat-khau-1", now);
  assert.equal(auth.passwordSet(), true);
  assert.equal(statSync(auth.authFile()).mode & 0o777, 0o600);
  const { readFileSync } = await import("node:fs");
  assert.doesNotMatch(readFileSync(auth.authFile(), "utf8"), /dung-mat-khau-1/);
  assert.equal(await auth.verifyPassword("dung-mat-khau-1"), true);
  assert.equal(await auth.verifyPassword("dung-mat-khau-2"), false);

  const t = auth.issueToken("iPhone", now);
  assert.equal(auth.tokenValid(t, now), true);
  assert.equal(auth.tokenValid(t + "x", now), false);
  assert.equal(auth.tokenValid(t, new Date(now.getTime() + 31 * 86_400_000)), false, "30-day expiry");
  await auth.setPassword("mat-khau-moi-22", now);
  assert.equal(auth.tokenValid(t, now), false, "changing the password signs every device out");
  const t2 = auth.issueToken("Mac", now);
  auth.revokeAll();
  assert.equal(auth.tokenValid(t2, now), false);
});

test("limiter: 5 misses lock 1 min, doubling to 15 min; 20 an hour lock everyone", () => {
  const l = new auth.Limiter();
  let now = 1_000_000;
  for (let i = 0; i < 4; i++) l.fail("a", now);
  assert.equal(l.retryAfter("a", now), 0);
  l.fail("a", now);
  assert.equal(l.retryAfter("a", now), 60_000);
  now += 60_000;
  assert.equal(l.retryAfter("a", now), 0);
  l.fail("a", now);
  assert.equal(l.retryAfter("a", now), 120_000);
  for (let i = 0; i < 6; i++) {
    now += 20 * 60_000;
    l.fail("a", now);
  }
  assert.equal(l.retryAfter("a", now), 15 * 60_000);
  l.succeed("a");
  assert.equal(l.retryAfter("a", now), 0);

  const g = new auth.Limiter();
  const t = 5_000_000;
  for (let i = 0; i < 20; i++) g.fail(`src${i}`, t + i);
  assert.equal(g.retryAfter("other", t + 30), 0);
  g.fail("src20", t + 30);
  assert.equal(g.retryAfter("other", t + 31), 15 * 60_000 - 1);
});

async function serve() {
  const server = createServer({ loginDelayMs: 0 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const call = (method: string, p: string, headers: Record<string, string>, body?: unknown) =>
    new Promise<{ status: number; json: Record<string, unknown>; cookie: string | undefined; retry: string | undefined }>((resolve, reject) => {
      const h: Record<string, string> = { ...headers };
      if (body !== undefined) h["content-type"] = "application/json";
      if (method !== "GET" && h.host && h["x-forwarded-proto"]) h.origin = `https://${h.host}`;
      const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: h }, (res) => {
        let s = "";
        res.on("data", (c) => (s += c));
        res.on("end", () => {
          const sc = res.headers["set-cookie"];
          resolve({ status: res.statusCode ?? 0, json: s ? JSON.parse(s) : {}, cookie: sc?.[0], retry: res.headers["retry-after"] as string | undefined });
        });
      });
      r.on("error", reject);
      r.end(body === undefined ? undefined : JSON.stringify(body));
    });
  return { call, LOCAL: { host: `127.0.0.1:${port}` }, close: () => new Promise((r) => server.close(r)) };
}

test("server: remote needs the cookie; this machine never does", async () => {
  rmSync(auth.authFile(), { force: true });
  const { call, LOCAL, close } = await serve();
  try {
    assert.equal((await call("GET", "/api/rate-limits", TS)).status, 401);
    assert.notEqual((await call("GET", "/api/rate-limits", LOCAL)).status, 401);
    assert.equal((await call("GET", "/api/terminal/00000000-0000-0000-0000-000000000000/stream", TS)).status, 401);
    let st = await call("GET", "/api/auth/status", TS);
    assert.deepEqual(st.json, { remote: true, passwordSet: false, loggedIn: false });
    assert.equal((await call("POST", "/api/auth/login", TS, { password: "bat-ky-gi-1234" })).status, 409, "no password: closed");

    assert.equal((await call("POST", "/api/auth/password", TS, { password: "tu-xa-dat-12345" })).status, 403, "set only on this machine");
    assert.equal((await call("POST", "/api/auth/password", LOCAL, { password: "" })).status, 400);
    assert.equal((await call("POST", "/api/auth/password", LOCAL, { password: "mat-khau-cua-huy" })).status, 200);

    const bad = await call("POST", "/api/auth/login", TS, { password: "sai-mat-khau-00" });
    assert.equal(bad.status, 401);
    assert.equal(bad.cookie, undefined);
    const ok = await call("POST", "/api/auth/login", TS, { password: "mat-khau-cua-huy" });
    assert.equal(ok.status, 200);
    assert.match(ok.cookie ?? "", /^__Host-baton=[A-Za-z0-9_-]{43}; /);
    for (const attr of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/", "Max-Age=2592000"]) assert.ok(ok.cookie!.includes(attr), attr);
    const cookie = ok.cookie!.split(";")[0];
    const WITH = { ...TS, cookie: `other=1; ${cookie}` };
    assert.notEqual((await call("GET", "/api/rate-limits", WITH)).status, 401);
    st = await call("GET", "/api/auth/status", WITH);
    assert.equal(st.json.loggedIn, true);
    assert.equal((await call("POST", "/api/auth/revoke-all", WITH)).status, 403, "remote cannot sign everyone out");

    const local = await call("GET", "/api/auth/status", LOCAL);
    assert.equal(local.json.remote, false);
    assert.equal((local.json.devices as { count: number }).count, 1);
    assert.equal(local.json.failures7d, 1);

    const out = await call("POST", "/api/auth/logout", WITH);
    assert.equal(out.status, 200);
    assert.match(out.cookie ?? "", /^__Host-baton=; .*Max-Age=0/);
    assert.equal((await call("GET", "/api/rate-limits", WITH)).status, 401);

    for (let i = 0; i < 4; i++) assert.equal((await call("POST", "/api/auth/login", TS, { password: `sai-lan-${i}-xxxx` })).status, 401);
    const locked = await call("POST", "/api/auth/login", TS, { password: "sai-lan-5-xxxx" });
    assert.equal(locked.status, 429);
    assert.equal(locked.retry, "60");
    assert.equal((await call("POST", "/api/auth/login", TS, { password: "mat-khau-cua-huy" })).status, 429, "locked even with the right password");
    assert.equal((await call("GET", "/api/auth/status", TS)).json.retryAfter, 60);
  } finally {
    await close();
  }
});

test("server: remote password change needs the cookie and the current password", async () => {
  rmSync(auth.authFile(), { force: true });
  const { call, LOCAL, close } = await serve();
  try {
    await call("POST", "/api/auth/password", LOCAL, { password: "tam-thoi-123456" });
    const phone = (await call("POST", "/api/auth/login", { ...TS, "user-agent": "iPhone" }, { password: "tam-thoi-123456" })).cookie!.split(";")[0];
    const laptop = (await call("POST", "/api/auth/login", TS, { password: "tam-thoi-123456" })).cookie!.split(";")[0];
    const WITH = { ...TS, cookie: laptop };

    assert.equal((await call("POST", "/api/auth/password", TS, { current: "tam-thoi-123456", password: "moi-cua-huy-123" })).status, 403, "no cookie");
    const wrong = await call("POST", "/api/auth/password", WITH, { current: "sai-roi-000000", password: "moi-cua-huy-123" });
    assert.equal(wrong.status, 401);
    assert.equal((await call("POST", "/api/auth/password", WITH, { current: "tam-thoi-123456", password: "" })).status, 400);
    assert.ok(await auth.verifyPassword("tam-thoi-123456"), "rule error keeps the old password");

    const ok = await call("POST", "/api/auth/password", WITH, { current: "tam-thoi-123456", password: "moi-cua-huy-123" });
    assert.equal(ok.status, 200);
    assert.ok(await auth.verifyPassword("moi-cua-huy-123"));
    const fresh = ok.cookie!.split(";")[0];
    assert.match(fresh, /^__Host-baton=[A-Za-z0-9_-]{43}$/, "this device stays signed in");
    assert.equal((await call("GET", "/api/rate-limits", { ...TS, cookie: fresh })).status !== 401, true);
    assert.equal((await call("GET", "/api/rate-limits", { ...TS, cookie: phone })).status, 401, "other devices signed out");
    assert.equal((await call("GET", "/api/rate-limits", WITH)).status, 401, "old cookie dropped");

    for (let i = 0; i < 4; i++) await call("POST", "/api/auth/password", { ...TS, cookie: fresh }, { current: `sai-${i}-xxxxxxx`, password: "khac-nua-123456" });
    const locked = await call("POST", "/api/auth/password", { ...TS, cookie: fresh }, { current: `sai-5-xxxxxxx`, password: "khac-nua-123456" });
    assert.equal(locked.status, 429, "wrong current passwords count toward the lock");
  } finally {
    await close();
  }
});

test("remember: unticked gives a session cookie and a 12-hour token", async () => {
  rmSync(auth.authFile(), { force: true });
  const t0 = new Date("2026-12-04T00:00:00Z");
  const short = auth.issueToken("laptop", t0, { remember: false });
  assert.equal(auth.tokenValid(short, new Date(t0.getTime() + 11 * 3_600_000)), true);
  assert.equal(auth.tokenValid(short, new Date(t0.getTime() + 13 * 3_600_000)), false);
  const long = auth.issueToken("laptop", t0);
  assert.equal(auth.tokenValid(long, new Date(t0.getTime() + 29 * 86_400_000)), true);

  const { call, LOCAL, close } = await serve();
  try {
    assert.equal((await call("POST", "/api/auth/password", LOCAL, { password: "mk" })).status, 200);
    const off = await call("POST", "/api/auth/login", TS, { password: "mk", remember: false });
    assert.equal(off.status, 200);
    assert.doesNotMatch(off.cookie ?? "", /Max-Age/i, "session cookie: gone when the browser closes");
    assert.match(off.cookie ?? "", /HttpOnly/);
    const on = await call("POST", "/api/auth/login", TS, { password: "mk", remember: true });
    assert.match(on.cookie ?? "", /Max-Age=2592000/);
    const WITH = { ...TS, cookie: off.cookie!.split(";")[0] };
    const changed = await call("POST", "/api/auth/password", WITH, { current: "mk", password: "mk2" });
    assert.equal(changed.status, 200);
    assert.doesNotMatch(changed.cookie ?? "", /Max-Age/i, "changing the password keeps the device's choice");
  } finally {
    await close();
  }
});

test("build info: served from Baton's home behind the login, 404 until a build writes it", async () => {
  rmSync(auth.authFile(), { force: true });
  const file = path.join(tmp, "build-info.json");
  rmSync(file, { force: true });
  const { call, LOCAL, close } = await serve();
  try {
    assert.equal((await call("GET", "/api/build-info", LOCAL)).status, 404);
    writeFileSync(file, JSON.stringify({ agent: "copilot", commits: [] }));
    const local = await call("GET", "/api/build-info", LOCAL);
    assert.equal(local.status, 200);
    assert.equal(local.json.agent, "copilot");
    assert.equal((await call("GET", "/api/build-info", TS)).status, 401, "remote needs the cookie");
  } finally {
    await close();
  }
});
