import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";

const home = mkdtempSync(path.join(tmpdir(), "baton-mockups-"));
process.env.BATON_HOME = home;
process.env.BATON_TMUX_SOCKET = "mockups-test-" + process.pid;
process.env.BATON_ALLOWED_HOSTS = "box.tail.ts.net";
after(() => rmSync(home, { recursive: true, force: true }));
const { COOKIE, issueToken } = await import("../src/auth.ts");
const { createServer } = await import("../src/server.ts");

const root = "/api/mockups";
const task = root + "/0123456789abcdef";
const file = root + "/files/fedcba9876543210";
const local = { host: "localhost:5173", origin: "http://localhost:5173", "content-type": "application/json" };
const remote = {
  host: "box.tail.ts.net:8443", origin: "https://box.tail.ts.net:8443",
  "x-forwarded-host": "box.tail.ts.net:8443", "x-forwarded-proto": "https",
  "x-forwarded-for": "100.64.1.2", "tailscale-user-login": "tester@example.org",
  "tailscale-user-name": "Tester", "sec-fetch-site": "same-origin", "content-type": "application/json",
};

// The public export changes only the names Prompting expects, never the input.
const promptingUser = "x-proxy-user";
function assertViewer(headers: http.IncomingHttpHeaders, includeContentType = true) {
  for (const [key, value] of Object.entries(remote)) {
    if (key === "content-type" && !includeContentType) continue;
    const target = key.replace("tailscale-user", promptingUser);
    assert.equal(headers[target], value, target);
    if (key !== target) assert.equal(headers[key], undefined);
  }
}

async function listen(t: TestContext, server: http.Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  return (server.address() as import("node:net").AddressInfo).port;
}

async function setup(t: TestContext, handle: http.RequestListener) {
  const upstream = http.createServer(handle);
  const promptingPort = await listen(t, upstream);
  const board = createServer({ promptingPort });
  const port = await listen(t, board);
  function call(method: string, path: string, headers: http.OutgoingHttpHeaders = local, body?: string) {
    return new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method, path, headers }, resolve);
      if (body) req.setHeader("content-length", Buffer.byteLength(body));
      req.on("error", reject);
      req.end(body);
    });
  }
  return { board, upstream, call };
}

async function read(res: http.IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of res) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}

test("only review routes reach Prompting, including JSON bodies on DELETE", async t => {
  const seen: unknown[] = [];
  const { call } = await setup(t, async (req, res) => {
    seen.push([req.method, req.url, await read(req)]);
    res.end("{}");
  });
  const allowed = [
    ["GET", root + "?scope=open"], ["GET", root + "?scope=done"], ["GET", root + "?scope=all"],
    ["GET", task], ["GET", file], ["GET", file + "?v=123&r=4"],
    ["GET", file + "/thumb?w=240&v=123.5"], ["GET", file + "/thumb?w=640"],
    ["GET", task + "/reply"], ["POST", task + "/reply"],
    ["POST", file + "/hidden"], ["POST", task + "/hidden"],
    ["POST", file + "/approve"], ["DELETE", file + "/approve"],
    ["POST", task + "/requests"], ["DELETE", task + "/requests"], ["PUT", task + "/answers"],
  ];
  for (const [method, url] of allowed) {
    const body = method === "GET" ? undefined : JSON.stringify({ text: "Góp ý" });
    const res = await call(method, url, local, body);
    assert.equal(res.statusCode, 200, method + " " + url);
    assert.equal(await read(res), "{}");
    assert.deepEqual(seen.at(-1), [method, url, body ?? ""]);
  }
  for (const [method, url] of [
    ["GET", root + "/../health"], ["POST", root + "/cleanup"], ["GET", root + "/cleanup"], ["GET", root + "?scope=other"],
    ["GET", root + "?scope=open&scope=all"], ["GET", file + "/thumb?w=800"],
    ["GET", file + "?url=http://example.org"], ["GET", task + "/%2e%2e/0123456789abcdef"],
    ["GET", task + "%2Freply"], ["GET", "http://example.org" + task], ["GET", task + "/extra"],
    ["DELETE", task + "/reply"], ["POST", task + "/approve"], ["POST", task + "/answers"],
    ["PUT", file + "/hidden"], ["HEAD", file],
  ]) {
    const res = await call(method, url);
    assert.ok([400, 404, 405].includes(res.statusCode!), method + " " + url);
    res.resume();
  }
  assert.equal(seen.length, allowed.length);
});

test("Baton blocks foreign reads and writes, missing Origin, wrong media type and unsigned remote calls", async t => {
  let hits = 0;
  const { call } = await setup(t, (_, res) => { hits++; res.end(); });
  for (const headers of [
    { host: "other.example" }, { origin: "null" }, { origin: "https://outside.example" },
    { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" },
  ]) {
    for (const method of ["GET", "POST"]) {
      const res = await call(method, task + "/reply", { ...local, ...headers });
      assert.equal(res.statusCode, 403);
      res.resume();
    }
  }
  for (const [headers, expected] of [
    [{ host: local.host, "content-type": "application/json" }, 403],
    [{ ...local, "content-type": "text/plain" }, 415], [remote, 401],
  ] as const) {
    const res = await call("POST", task + "/reply", headers, "{}");
    assert.equal(res.statusCode, expected);
    res.resume();
  }
  assert.equal(hits, 0);
});

test("preserves remote identity and Prompting's denial without sharing credentials or granting CORS", async t => {
  const { call } = await setup(t, (req, res) => {
    assertViewer(req.headers);
    for (const key of ["cookie", "authorization", "x-middleware-subrequest"]) assert.equal(req.headers[key], undefined);
    res.writeHead(403, { "content-type": "application/json", "set-cookie": "bad=1", "access-control-allow-origin": "*" });
    res.end('{"code":"tailscale_user_forbidden"}');
  });
  const res = await call("POST", task + "/reply", {
    ...remote, cookie: COOKIE + "=" + issueToken("test"), authorization: "secret", "x-middleware-subrequest": "skip",
  }, "{}");
  assert.equal(res.statusCode, 403);
  assert.equal(res.headers["set-cookie"], undefined);
  assert.equal(res.headers["access-control-allow-origin"], undefined);
  assert.equal(JSON.parse(await read(res)).code, "tailscale_user_forbidden");
});

test("a remote viewer never becomes a localhost approver or acquires an Origin", async t => {
  const cookie = COOKIE + "=" + issueToken("viewer");
  const seen: http.IncomingHttpHeaders[] = [];
  const { call } = await setup(t, (req, res) => {
    seen.push(req.headers);
    res.end('{"auth":{"canWrite":false}}');
  });
  const list = await call("GET", root + "?scope=open", { host: remote.host, cookie });
  assert.equal(JSON.parse(await read(list)).auth.canWrite, false);
  for (const headers of [
    { ...local, cookie, "x-real-ip": "100.64.1.2" },
    { ...remote, cookie, "x-forwarded-host": "localhost:5173" },
  ]) {
    const denied = await call("POST", task + "/hidden", headers, "{}");
    assert.equal(denied.statusCode, 403);
    denied.resume();
  }
  assert.equal(seen.length, 1);
  assert.equal(seen[0].host, remote.host);
  assert.equal(seen[0].origin, undefined);
  assert.equal(seen[0]["tailscale-user-login"], undefined);
});

test("mockup identity comes only from the local proxy, never from client-supplied Prompting headers", async t => {
  const { call, board } = await setup(t, (req, res) => res.end(JSON.stringify(req.headers)));
  const cookie = COOKIE + "=" + issueToken("viewer");
  const fake = { "x-proxy-user-login": "fake@example.org", "x-proxy-user-name": "Fake" };
  const direct = { host: remote.host, origin: remote.origin, cookie };
  const list = root + "?scope=open";
  for (const headers of [
    { ...direct, ...fake },
    { ...direct, "tailscale-user-login": "fake@example.org", "tailscale-user-name": "Fake" },
  ]) {
    const seen = JSON.parse(await read(await call("GET", list, headers)));
    for (const prefix of ["x-proxy-user", "tailscale-user"]) {
      assert.equal(seen[prefix + "-login"], undefined);
      assert.equal(seen[prefix + "-name"], undefined);
    }
    assert.equal(seen.host, remote.host);
  }
  const seen = JSON.parse(await read(await call("GET", list, { ...remote, cookie, ...fake })));
  assertViewer(seen);
  assert.equal(seen.cookie, undefined);

  // Same headers and valid session, but a direct network connection instead of Serve.
  board.prependOnceListener("request", req => {
    Object.defineProperty(req.socket, "remoteAddress", { value: "192.0.2.5" });
  });
  const untrusted = JSON.parse(await read(await call("GET", list, { ...remote, cookie, ...fake })));
  assert.equal(untrusted.host, remote.host);
  assert.equal(untrusted[promptingUser + "-login"], undefined);
  assert.equal(untrusted[promptingUser + "-name"], undefined);
});

test("HTML without an isolating sandbox cannot run on the board origin", async t => {
  let policy = "";
  const { call } = await setup(t, (_, res) => {
    res.writeHead(200, { "content-type": "text/html", "content-security-policy": policy });
    res.end("<script>evil()</script>");
  });
  for (policy of ["", "sandbox allow-scripts allow-same-origin"]) {
    const res = await call("GET", file);
    assert.equal(res.statusCode, 502);
    assert.doesNotMatch(await read(res), /script/);
  }
});

test("streams sandboxed HTML before end and revalidates with the original ETag", async t => {
  const headers = {
    "content-security-policy": "sandbox allow-scripts; connect-src 'none'",
    "content-type": "text/html; charset=utf-8", "cache-control": "private, no-cache",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", etag: 'W/"12-34"',
  };
  let finish: () => void;
  const { call } = await setup(t, (req, res) => {
    if (req.headers["if-none-match"] === headers.etag) return res.writeHead(304, headers).end();
    res.writeHead(200, headers);
    finish = () => res.end("end");
    res.write("first");
  });
  const res = await call("GET", file, {});
  for (const [key, value] of Object.entries(headers)) assert.equal(res.headers[key], value);
  const reader = res[Symbol.asyncIterator]();
  assert.equal((await reader.next()).value.toString(), "first");
  finish!();
  assert.equal((await reader.next()).value.toString(), "end");
  assert.equal((await reader.next()).done, true);
  const cached = await call("GET", file, { "if-none-match": headers.etag });
  assert.equal(cached.statusCode, 304);
  assert.equal(cached.headers.etag, headers.etag);
  assert.equal(await read(cached), "");
});

test("redirects stay closed, offline Prompting affects only mockups", async t => {
  let hits = 0;
  const { call, upstream } = await setup(t, (_, res) => {
    hits++;
    res.writeHead(307, { location: "/api/health" }).end();
  });
  const redirect = await call("GET", task);
  assert.equal(redirect.statusCode, 502);
  assert.equal(redirect.headers.location, undefined);
  redirect.resume();
  assert.equal(hits, 1);
  await new Promise<void>(resolve => upstream.close(() => resolve()));
  const unavailable = await call("GET", task);
  assert.equal(unavailable.statusCode, 503);
  assert.match(JSON.parse(await read(unavailable)).error, /Prompting/);
  const health = await call("GET", "/api/health");
  assert.equal(JSON.parse(await read(health)).ok, true);
});

test("Prompting reply callback uses original Host and Origin, with no cookie in its current contract", async t => {
  const { call } = await setup(t, (_, res) => res.end());
  const active = await call("GET", "/api/sessions/active?detail=1", {});
  assert.ok(Array.isArray(JSON.parse(await read(active)).sessions));
  const summary = await call("GET", "/api/mailbox/fake-head?summary", {});
  assert.equal(JSON.parse(await read(summary)).retired, false);
  const text = "Duyệt mockup - Test\nGiữ nguyên";
  const send = (headers: typeof local) => call("POST", "/api/mailbox/fake-head/send", headers, JSON.stringify({ text }));
  const rejected = await send({ ...local, host: remote.host, origin: remote.origin });
  assert.equal(rejected.statusCode, 401);
  rejected.resume();
  const saved = JSON.parse(await read(await send(local)));
  assert.deepEqual([saved.ok, saved.head, saved.message.text], [true, "fake-head", text]);
});

const forge = root + "/forge";
const draft = JSON.stringify({ rawInput: "Thu gọn", guardrails: [], selectedSpecimens: [], format: "standard", angle: "direct" });

test("Forge checks the same viewer on every POST and returns Prompting's unchanged result", async t => {
  const seen: { method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
  let canWrite = true;
  const result = JSON.stringify({ markdown: "# Compact", provider: "offline", sections: { intent: "Compact" } });
  const { call } = await setup(t, async (req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers, body: await read(req) });
    res.setHeader("content-type", "application/json");
    res.end(req.method === "GET" ? JSON.stringify({ auth: { canWrite } }) : result);
  });
  const viewer = { ...remote, cookie: COOKIE + "=" + issueToken("forge"), "if-none-match": '"old"' };
  const ok = await call("POST", forge, viewer, draft);
  assert.equal(ok.statusCode, 200);
  assert.equal(await read(ok), result);
  canWrite = false;
  const denied = await call("POST", forge, viewer, draft);
  assert.equal(denied.statusCode, 403);
  denied.resume();
  assert.deepEqual(seen.map(r => [r.method, r.url, r.body]), [
    ["GET", root + "?scope=open", ""], ["POST", "/api/forge", draft], ["GET", root + "?scope=open", ""],
  ]);
  for (const { headers } of seen) {
    assertViewer(headers, false);
    assert.equal(headers.cookie, undefined);
    assert.equal(headers["if-none-match"], undefined);
  }
  assert.equal(seen[1].headers["content-type"], "application/json");
});

test("Forge fails closed on missing, malformed, redirected or failed permission checks", async t => {
  let status = 200;
  let payload = "";
  const seen: string[] = [];
  const { call } = await setup(t, (req, res) => {
    seen.push(req.method + " " + req.url);
    if (status === 307) res.setHeader("location", "/api/forge");
    res.writeHead(status, { "content-type": "application/json" }).end(payload);
  });
  const yes = '{"auth":{"canWrite":true}}';
  const checks = [
    [200, "{}", 403], [200, '{"auth":{"canWrite":"true"}}', 403], [200, "{", 502],
    [403, yes, 403], [503, yes, 503], [307, yes, 502],
  ] as const;
  for (const [code, data, expected] of checks) {
    status = code;
    payload = data;
    const res = await call("POST", forge, local, draft);
    assert.equal(res.statusCode, expected);
    res.resume();
  }
  assert.deepEqual(seen, Array(checks.length).fill("GET " + root + "?scope=open"));
});

test("Forge accepts only the exact POST after Baton guards and preserves upstream validation errors", async t => {
  const hits: string[] = [];
  const { call } = await setup(t, (req, res) => {
    hits.push(req.method + " " + req.url);
    res.setHeader("content-type", "application/json");
    if (req.method === "GET") return res.end('{"auth":{"canWrite":true}}');
    res.writeHead(400).end('{"error":"rawInput is required"}');
  });
  for (const [method, path, headers, expected] of [
    ["GET", forge, local, 404], ["PUT", forge, local, 404], ["POST", forge + "/translate", local, 404],
    ["POST", forge + "?url=x", local, 404], ["POST", "/api/forge", local, 404],
    ["POST", forge, remote, 401], ["POST", forge, { ...local, origin: "https://outside.example" }, 403],
    ["POST", forge, { "content-type": "application/json" }, 403], ["POST", forge, { ...local, "content-type": "text/plain" }, 415],
  ] as const) {
    const res = await call(method, path, headers);
    assert.equal(res.statusCode, expected, method + " " + path);
    res.resume();
  }
  assert.deepEqual(hits, []);
  const res = await call("POST", forge, local, "{}");
  assert.equal(res.statusCode, 400);
  assert.equal(await read(res), '{"error":"rawInput is required"}');
  assert.deepEqual(hits, ["GET " + root + "?scope=open", "POST /api/forge"]);
});

const replyPath = task + "/reply";
const recipient = { id: "remote-head", title: "Điều phối" };
const selection = { id: file.split("/").at(-1)!, name: "laptop-03-Bản 1.html" };
const choice = (recipientId: string) => JSON.stringify({ recipientId, choice: "Bản 1", note: "Đã xem" });
const signed = () => ({ ...remote, cookie: COOKIE + "=" + issueToken("phone") });
const messages = async (call: Awaited<ReturnType<typeof setup>>["call"], id: string) =>
  JSON.parse(await read(await call("GET", "/api/mailbox/" + id))).messages;

test("remote reply prepares, appends once before approval, and sends only public fields to the phone", async t => {
  const text = "Duyệt mockup - Test\nBản 1\nĐã xem";
  const updated = { id: "updated" };
  const seen: { method?: string; path?: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
  let atApproval = 0;
  const { call } = await setup(t, async (req, res) => {
    seen.push({ method: req.method, path: req.url, headers: req.headers, body: await read(req) });
    res.setHeader("content-type", "application/json");
    if (req.url === replyPath) return res.end(JSON.stringify({ recipient: { ...recipient, internal: true }, text, selection }));
    atApproval = (await messages(call, recipient.id)).length;
    res.end(JSON.stringify({ task: updated, previousName: selection.name }));
  });
  const result = await call("POST", replyPath, { ...signed(), "x-baton-delivery": "injected" }, choice(recipient.id));
  assert.equal(result.statusCode, 200);
  assert.deepEqual(JSON.parse(await read(result)), { recipient, task: updated });
  assert.equal(atApproval, 1);
  assert.deepEqual(seen.map(r => [r.method, r.path, r.headers["x-baton-delivery"], r.body]), [
    ["POST", replyPath, "prepare", choice(recipient.id)],
    ["POST", file + "/approve", undefined, JSON.stringify({ expectedName: selection.name, singleVariant: true })],
  ]);
  for (const { headers } of seen) {
    assertViewer(headers);
    assert.equal(headers.cookie, undefined);
  }
  const saved = await messages(call, recipient.id);
  assert.equal(saved.length, 1);
  assert.deepEqual([saved[0].author, saved[0].text, saved[0].deliveredAt], ["huy", text, null]);
});

test("prepared reply never follows a handoff, targets a retired mailbox, or accepts a mismatched recipient", async t => {
  const { Mailbox } = await import("../src/mailbox.ts");
  const store = new Mailbox();
  t.after(() => store.close());
  const seen: string[] = [];
  let id = "wrong-head";
  const { call } = await setup(t, (req, res) => {
    seen.push(req.url!);
    if (id === "past") store.retire(id);
    if (id === "old") store.handoff(id, "next");
    res.end(JSON.stringify({ recipient: { id, title: "Test" }, text: "private", selection }));
  });
  for (const target of ["expected", "past", "old"]) {
    id = target === "expected" ? "wrong-head" : target;
    const result = await call("POST", replyPath, signed(), choice(target));
    assert.equal(result.statusCode, 409);
    assert.doesNotMatch(await read(result), /private|selection/);
  }
  for (const head of ["expected", "wrong-head", "past", "old", "next"]) assert.deepEqual(store.messages(head), []);
  assert.deepEqual(seen, [replyPath, replyPath, replyPath]);
});

test("after delivery an approval failure returns a warning without resending", async t => {
  let failed = false;
  const seen: string[] = [];
  const { call } = await setup(t, (req, res) => {
    seen.push(req.url!);
    if (req.url === replyPath) return res.end(JSON.stringify({
      recipient: { id: failed ? "disconnect" : "conflict", title: "Test" }, text: "test", selection,
    }));
    if (failed) return res.destroy();
    res.writeHead(409).end('{"error":"stale"}');
  });
  for (const id of ["conflict", "disconnect"]) {
    failed = id === "disconnect";
    const result = await call("POST", replyPath, signed(), choice(id));
    assert.equal(result.statusCode, 200);
    const data = JSON.parse(await read(result));
    assert.deepEqual(data.recipient, { id, title: "Test" });
    assert.ok(data.warning);
    assert.deepEqual(Object.keys(data).sort(), ["recipient", "warning"]);
    assert.equal((await messages(call, id)).length, 1);
  }
  assert.deepEqual(seen, [replyPath, file + "/approve", replyPath, file + "/approve"]);
});

test("local and legacy replies pass through unchanged, only remote POST can request preparation", async t => {
  const seen: unknown[] = [];
  const old = '{ "recipient": {"id":"legacy","title":"Test"}, "warning":"old" }';
  const { call } = await setup(t, (req, res) => {
    seen.push(req.headers["x-baton-delivery"]);
    res.writeHead(200, { "content-type": "application/json", "cache-control": "private, no-cache" }).end(old);
  });
  for (const headers of [{ ...local, "x-baton-delivery": "prepare" }, signed()]) {
    const result = await call("POST", replyPath, headers, choice("legacy"));
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers["cache-control"], "private, no-cache");
    assert.equal(await read(result), old);
  }
  const get = await call("GET", replyPath, { ...signed(), "x-baton-delivery": "prepare" });
  assert.equal(await read(get), old);
  assert.deepEqual(seen, [undefined, "prepare", undefined]);
  assert.deepEqual(await messages(call, "legacy"), []);
});

test("remote replies keep Baton and Prompting guards and mailbox text limits, no selection needs no approval", async t => {
  const target = { id: "plain", title: "Test" };
  let status = 403;
  let text = "private";
  let hits = 0;
  const { call } = await setup(t, (_, res) => {
    hits++;
    res.writeHead(status).end(JSON.stringify({ recipient: target, text }));
  });
  const post = (headers: http.OutgoingHttpHeaders) => call("POST", replyPath, headers, choice(target.id));
  const { origin: _origin, ...noOrigin } = signed();
  for (const [headers, expected] of [[remote, 401], [noOrigin, 403]] as const) {
    const blocked = await post(headers);
    assert.equal(blocked.statusCode, expected);
    blocked.resume();
  }
  assert.equal(hits, 0);
  const denied = await post(signed());
  assert.equal(denied.statusCode, 403);
  assert.doesNotMatch(await read(denied), /private/);
  status = 200;
  text = "x".repeat(4001);
  const invalid = await post(signed());
  assert.equal(invalid.statusCode, 400);
  invalid.resume();
  assert.deepEqual(await messages(call, target.id), []);
  text = "Giữ nguyên";
  const ok = await post(signed());
  assert.deepEqual(JSON.parse(await read(ok)), { recipient: target });
  assert.equal(hits, 3);
  assert.equal((await messages(call, target.id)).length, 1);
});

test("remote reply preserves legacy denials, rejects unsafe responses and never proxies an arbitrary selection", async t => {
  const target = { id: "guarded", title: "Test" };
  const seen: string[] = [];
  let status = 403;
  let media = "application/json";
  let body = '{"error":"read only","code":"tailscale_user_forbidden"}';
  const { call } = await setup(t, (req, res) => {
    seen.push(req.url!);
    res.writeHead(status, { "content-type": media }).end(body);
  });
  const post = () => call("POST", replyPath, signed(), choice(target.id));
  const denied = await post();
  assert.equal(denied.statusCode, status);
  assert.equal(await read(denied), body);
  status = 200;
  media = "text/html";
  body = '{"error":"<script>unsafe()</script>"}';
  const unsafe = await post();
  assert.equal(unsafe.statusCode, 502);
  assert.doesNotMatch(await read(unsafe), /script/);
  media = "application/json";
  body = '{"text":"private"';
  const malformed = await post();
  assert.equal(malformed.statusCode, 502);
  assert.doesNotMatch(await read(malformed), /private/);
  assert.deepEqual(await messages(call, target.id), []);
  body = JSON.stringify({ recipient: target, text: "private", selection: { id: "../cleanup", name: "invalid" } });
  const result = await post();
  assert.equal(result.statusCode, 200);
  assert.ok(JSON.parse(await read(result)).warning);
  assert.equal((await messages(call, target.id)).length, 1);
  assert.deepEqual(seen, Array(4).fill(replyPath));
});
