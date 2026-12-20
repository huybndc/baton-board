// Disposable API fixture, served with the real worktree frontend. Never calls a CLI.
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { spawn } = require("node:child_process");
const { mkdirSync } = require("node:fs");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const question = "Tôi cần chọn gì cho phần nhạc trưởng?";
const answer = "Tôi đã đối chiếu thẻ nhạc trưởng với thẻ phiên con. **Bạn chọn giúp tôi vị trí huy hiệu.**\n\n- Cạnh tên phiên để thấy ngay khi quét danh sách.\n- Ở dòng riêng để tên phiên dài vẫn dễ đọc.";
const haloAnswer = "Tôi đang chạy lại **hai bài test** của Alpha.\n\n- Bài thứ nhất đã qua.\n- Bài thứ hai đang chờ kết quả trên Safari.";
const at = Date.parse("2026-12-11T06:54:00Z");
const head = "22222222-2222-4222-8222-222222222222";
const alpha = "11111111-1111-4111-8111-111111111111";
let state = "waiting", mode = "terminal", empty = false, fail = false, preserve = false, plan = false, long = false, sends = 0;
const headTitle = () => long ? "Baton - Điều phối thẻ nhạc trưởng và hội thoại vòng hai" : "Baton - Điều phối";
const session = (id, title, extra = {}) => ({
  id, agent: "claude", cwd: "/tmp/baton-head-fixture", title, state: "working",
  live: true, createdAt: at, activityAt_ms: at, ...extra,
});
const chat = () => ({ id: "dialog", agent: "claude", role: "head", cwd: "/tmp/baton-head-fixture",
  title: headTitle(), state, mode: "auto", createdAt: at, updatedAt: at, model: null, account: null });
const turn = (q, text) => ({ at: new Date(at).toISOString(),
  rows: [{ kind: "user", text: q }, { kind: "assistant", text }] });
const image = "33333333-3333-4333-8333-333333333333.png";
const box = () => ({ messages: preserve ? [
  { id: 1, at, deliveredAt: at, author: "huy", text: question },
  { id: 2, at: at + 500, deliveredAt: at + 500, author: "huy",
    text: `Ảnh kiểm\n\nẢnh đính kèm (đọc bằng đường dẫn):\n[ảnh] /tmp/uploads/${image}` },
] : [], presence: "listen", preview: "", pending: 0, mascot: null, name: null, retired: false });

async function main() {
  const root = process.env.BATON_TEST_ROOT || path.resolve(__dirname, "../..");
  const port = Number(process.env.BATON_TEST_PORT || 6857);
  assert(![6856, 34567].includes(port));
  const out = process.env.BATON_TEST_EVIDENCE || "/tmp/baton-head-conversation";
  mkdirSync(out, { recursive: true });
  const api = createServer(async (req, res) => {
    const url = new URL(req.url, "http://fixture");
    const p = url.pathname;
    let body = {};
    if (p === "/__fixture" && req.method === "POST") {
      let raw = ""; for await (const chunk of req) raw += chunk;
      const next = JSON.parse(raw);
      state = next.state ?? state; mode = next.mode ?? mode;
      empty = next.empty ?? empty; fail = next.fail ?? fail; preserve = next.preserve ?? preserve;
      plan = next.plan ?? plan; long = next.long ?? long;
      body = { sends };
    } else if (p === "/api/sessions/active") body = { sessions: [
      session(alpha, "Alpha - Đầu não", { role: "head" }),
      ...(mode === "terminal" ? [session(head, headTitle(), { role: "head", state, attention: state === "waiting" ? "approval" : null })] : []),
      session("worker", "Phiên con đang chạy", { openedBy: { agent: "Claude", sessionId: mode === "terminal" ? head : "dialog", name: 'Claude - phiên "Baton - Điều phối"' } }),
    ] };
    else if (p === "/api/chat/sessions") body = { sessions: mode === "chat" ? [chat()] : [] };
    else if (p === "/api/chat/sessions/dialog") body = { ...chat(), events: empty ? [] : [
      { seq: 1, at, t: "user", text: question },
      { seq: 2, at: at + 1, t: "text", text: answer.split("\n\n")[0] },
      { seq: 3, at: at + 2, t: "tool_use", id: "tool", name: "Read", input: {} },
      { seq: 4, at: at + 3, t: "text_delta", text: answer.split("\n\n")[1] },
    ] };
    else if (p === "/api/transcript/view") {
      if (fail) { res.writeHead(503, { "Content-Type": "application/json" }); res.end('{"error":"Fixture offline"}'); return; }
      const isHalo = url.searchParams.get("session") === alpha;
      body = { view: { status: "ok", truncated: !empty && !isHalo && !url.searchParams.has("older"),
        turns: empty ? [] : isHalo ? [turn("Hai bài test của Alpha đến đâu rồi?", haloAnswer)]
          : url.searchParams.has("older") ? [{ ...turn(question, answer.split("\n\n")[0]), rows: [
            { kind: "user", text: question }, { kind: "assistant", text: answer.split("\n\n")[0] },
            { kind: "tool", text: "TOOL OUTPUT MUST NOT APPEAR" },
            { kind: "assistant", text: answer.split("\n\n")[1] + (plan ? "\n\n" + Array.from({ length: 25 }, (_, i) => `- Mục kiểm số ${i}`).join("\n") : "") },
          ] }] : [turn("Việc kế tiếp?", "   ")] },
        older: !empty && !isHalo && !url.searchParams.has("older") ? "30" : null };
    } else if (p === `/api/uploads/${image}`) {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64")); return;
    } else if (p.endsWith("/screen")) body = { screen: "CLI UPDATE MUST NOT APPEAR\n› Ask Claude to do anything" };
    else if (p.endsWith("/events") || p.endsWith("/stream")) {
      res.writeHead(200, { "Content-Type": "text/event-stream" }); res.end(": fixture\n\n"); return;
    } else if (p.endsWith("/send")) {
      sends++; body = { ok: true, head, message: { id: sends, at: at + 5000, author: "huy", text: "Tin kiểm", deliveredAt: at + 5000 } };
    } else if (p.includes("/mailbox/")) body = box();
    else if (p === "/api/conductor") body = { boards: [] };
    else if (p === "/api/plans") body = { plans: plan ? [{
      id: head, plan: { title: "Baton - Điều phối", updatedAt: new Date(at).toISOString(), note: "", waves: [],
        decisions: [{ id: "q1", question: "Bạn muốn chọn phương án nào?", suggest: "Giữ Bản 1", answer: null }] },
    }] : [] };
    else if (p === "/api/baton/status") body = { agents: [], order: [] };
    else if (p === "/api/rate-limits") body = { claude: null, codex: null };
    else if (p === "/api/tmux/sessions" || p === "/api/sessions/unplaced") body = { sessions: [] };
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(body));
  }).listen(0, "127.0.0.1");
  await new Promise(resolve => api.once("listening", resolve));
  const apiURL = `http://127.0.0.1:${api.address().port}`;
  const base = `http://127.0.0.1:${port}`;
  const vite = spawn(process.execPath, [path.join(root, "web/node_modules/vite/bin/vite.js"), "--port", String(port), "--strictPort"],
    { cwd: path.join(root, "web"), env: { ...process.env, BATON_API_URL: apiURL }, stdio: "ignore" });
  const cleanup = () => { vite.kill("SIGTERM"); api.close(); };
  process.once("SIGTERM", () => { cleanup(); process.exit(); });
  process.once("SIGINT", () => { cleanup(); process.exit(); });
  let browser;
  try {
    for (let n = 0; ; n++) {
      try { if ((await fetch(base)).ok) break; } catch {}
      assert(n < 60, "Vite did not become ready");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (process.argv.includes("--fixture-only")) { console.log(`FIXTURE ${base}`); return; }
    browser = await chromium.launch({ headless: true, executablePath: process.env.STUDIO_CHROMIUM });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await context.addInitScript(() => localStorage.setItem("baton.theme", "dark"));
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const configure = async next => {
      await fetch(apiURL + "/__fixture", { method: "POST", body: JSON.stringify(next) });
      await page.goto(base);
    };
    const folder = () => page.locator(".ln-mail-preview").filter({ hasText: "Baton - Điều phối" });
    await page.goto(base);
    await folder().waitFor();
    // The child runs throughout: each label must come from the head, not its children.
    for (const [value, label] of [["waiting", "Chờ duyệt"], ["working", "Đang chạy"], ["idle", "Đã xong"]]) {
      await configure({ state: value });
      await page.locator(".ln-cchip-name").filter({ hasText: "Baton - Điều phối" }).getByText(label, { exact: true }).waitFor();
      assert.equal(await folder().locator(".ln-badge").innerText(), label);
      assert.equal(await page.locator(".ln-hb-tr.top").filter({ hasText: "Baton - Điều phối" }).locator(".ln-badge").innerText(), label);
    }
    // Bản 1: the badge sits on the name's row; a long name shrinks with an ellipsis, the badge never does.
    const nameRows = () => page.evaluate(() => [...document.querySelectorAll(".ln-cchip-name, .ln-mail-preview .ln-mail-id strong, .ln-hb-tr.top .ln-hb-title")]
      .filter(e => e.querySelector(".ln-badge") && e.getClientRects().length).map(e => {
        const r = e.getBoundingClientRect(), badge = e.querySelector(".ln-badge"), b = badge.getBoundingClientRect();
        const name = e.querySelector(":scope > .ln-name-text");
        return { text: e.textContent, h: Math.round(r.height), inside: b.left >= r.left - 0.5 && b.right <= r.right + 0.5 && b.top >= r.top - 0.5 && b.bottom <= r.bottom + 0.5,
          badgeClipped: badge.scrollWidth > badge.clientWidth + 1, nameCut: !!name && name.scrollWidth > name.clientWidth + 1,
          nameW: name ? name.clientWidth : 0, need: name ? name.scrollWidth : 0, label: badge.textContent.trim(), tip: badge.title };
      }));
    for (const long of [false, true]) {
      await configure({ state: "waiting", long });
      await folder().waitFor();
      const rows = await nameRows();
      assert(rows.length >= 4, `expected sidebar and card badges, got ${rows.length}`);
      for (const row of rows) {
        assert(row.h <= 24 && row.inside && !row.badgeClipped, `badge must share the name row: ${JSON.stringify(row)}`);
        if (long && /vòng hai/.test(row.text)) assert(row.nameCut, `long head name must ellipsize: ${JSON.stringify(row)}`);
      }
    }
    // Narrow windows: the badge still never wraps; only the name gives way, with an ellipsis.
    for (const width of [1024, 900]) {
      await page.setViewportSize({ width, height: 720 });
      for (const long of [false, true]) {
        await configure({ state: "waiting", long });
        await folder().waitFor();
        for (const row of await nameRows()) {
          assert(row.h <= 24 && row.inside && !row.badgeClipped, `badge must share the name row at ${width}px: ${JSON.stringify(row)}`);
          if (long && /vòng hai/.test(row.text)) assert(row.nameCut, `long head name must ellipsize at ${width}px: ${JSON.stringify(row)}`);
          assert(row.nameW >= Math.min(row.need, 40), `name must stay readable at ${width}px: ${JSON.stringify(row)}`);
          assert(row.label && row.tip === row.label, `compact badge keeps its status text: ${JSON.stringify(row)}`);
        }
      }
    }
    await configure({ state: "waiting", long: false });
    await folder().waitFor();
    const title = page.locator(".ln-mail-thread > .ln-mail-id strong");
    await folder().click();
    assert.equal(await title.locator(".ln-name-text").count(), 0, "thread header keeps its wrapping title");
    await page.setViewportSize({ width: 1280, height: 720 });
    await configure({ state: "waiting", long: false });
    await page.locator(".ln-hb-tr.top").filter({ hasText: "Baton - Điều phối" }).waitFor();
    await page.screenshot({ path: path.join(out, "overview.png") });
    await folder().click();
    await page.locator(".ln-head-reply").waitFor();
    const reply = page.locator(".ln-head-reply");
    assert.match(await reply.innerText(), /Bạn chọn giúp tôi vị trí huy hiệu/);
    assert.equal(await reply.locator("strong").count(), 2);
    assert.equal(await reply.locator("li").count(), 2);
    assert.match(await page.locator(".ln-mail-messages").innerText(), new RegExp(question.replace("?", "\\?")));
    assert.doesNotMatch(await page.locator(".ln-mail-thread").innerText(), /CLI UPDATE|TOOL OUTPUT|Ask Claude/);
    assert.match(await folder().locator(".ln-mail-excerpt").innerText(), /^Tôi đã đối chiếu/);
    assert(await page.getByRole("textbox", { name: "Nhắn phiên này" }).isVisible());
    assert(await page.getByRole("button", { name: "Chọn ảnh từ máy" }).isVisible());
    await page.screenshot({ path: path.join(out, "conversation.png") });
    await page.getByRole("textbox", { name: "Nhắn phiên này" }).fill("Nháp tiếng Việt 한글");
    await page.locator(".ln-mail-preview").filter({ hasText: "Alpha - Đầu não" }).click();
    await page.locator(".ln-head-reply").filter({ hasText: "hai bài test" }).waitFor();
    await folder().click();
    await page.locator('.ln-mail-thread[aria-label="Baton - Điều phối"]').waitFor();
    assert.equal(await page.getByRole("textbox", { name: "Nhắn phiên này" }).inputValue(), "Nháp tiếng Việt 한글");
    await configure({ empty: true });
    await folder().click();
    await page.getByText("Chưa có trả lời của nhạc trưởng", { exact: true }).last().waitFor();
    assert.equal(await page.locator(".ln-head-reply").count(), 0);
    await configure({ empty: false, mode: "chat" });
    await folder().click();
    await page.locator(".ln-head-reply li").first().waitFor();
    assert.equal(await page.locator(".ln-head-reply li").count(), 2);
    await page.screenshot({ path: path.join(out, "chat.png") });
    await configure({ mode: "terminal", preserve: true });
    await folder().click();
    await page.locator(".ln-mail-msg img").waitFor();
    assert.equal(await page.locator(".ln-mail-msg.huy").count(), 2, "Direct receipt must not duplicate the transcript question");
    assert.match(await page.locator(".ln-mail-msg.huy").first().innerText(), /Đã tới phiên/);
    await page.waitForFunction(() => document.querySelector(".ln-mail-msg img")?.naturalWidth > 0);
    await configure({ preserve: false, plan: true });
    await folder().click();
    await page.locator(".ln-head-reply li").nth(26).waitFor();
    await page.locator(".ln-mail-ask").waitFor();
    await page.screenshot({ path: path.join(out, "plan.png") });
    const positions = await page.evaluate(() => ({
      question: document.querySelector(".ln-mail-ask").getBoundingClientRect().toJSON(),
      log: document.querySelector(".ln-mail-log").getBoundingClientRect().toJSON(),
    }));
    assert(positions.question.top >= positions.log.top && positions.question.bottom <= positions.log.bottom,
      "Pending plan question must remain visible after opening a long head reply");
    // Scrolling up still reaches the beginning of a long reply.
    await page.locator(".ln-mail-log").hover();
    const bottom = await page.locator(".ln-mail-log").evaluate(el => el.scrollTop);
    await page.mouse.wheel(0, -1000);
    await page.waitForFunction(value => document.querySelector(".ln-mail-log").scrollTop < value, bottom);
    assert.deepEqual(errors, []);
    console.log("PASS head badges x3, older transcript, question/answer, MessageBody, no CLI/tool output, excerpt, draft, empty, chat stream, images/receipts, pending plan with long reply/scroll");
    await configure({ mode: "terminal", empty: false, preserve: false, plan: false, state: "waiting" });
    await folder().click();
    await page.locator(".ln-head-reply").waitFor();
    await browser.close(); browser = null;
    console.log(`FIXTURE ${base}`);
    if (!process.argv.includes("--serve")) cleanup();
  } catch (error) {
    if (browser) await browser.close();
    cleanup(); throw error;
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
