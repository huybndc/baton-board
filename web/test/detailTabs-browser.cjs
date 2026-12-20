const assert = require("node:assert/strict"),
  fs = require("node:fs");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = process.env.BATON_UI_TEST_URL;
assert(
  base && new URL(base).hostname === "127.0.0.1" && !["", "6856", "34567"].includes(new URL(base).port),
  "Dùng cổng thử cô lập",
);
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 } }),
      errors = [];
    p.setDefaultTimeout(7000);
    p.on("pageerror", (e) => errors.push(e.message));
    const row = (id, title, extra = {}) => ({
      id,
      title,
      agent: "codex",
      cwd: "/home/dev/projects/baton_old",
      state: "idle",
      live: true,
      ...extra,
    });
    const sessions = [
      row("head", "Baton - Điều phối", { role: "head" }),
      row("worker", "Baton - Dải tab", { openedBy: { agent: "Codex", sessionId: "head" } }),
      row("other", "Baton - Điều phối khác", { role: "head" }),
      row("solo", "Beta - Lệnh giọng nói", { cwd: "/home/dev/projects/Beta" }),
    ];
    const chat = {
      id: "dialog",
      title: "Baton - Kiểm giao diện",
      agent: "codex",
      cwd: "/home/dev/projects/baton_old",
      state: "idle",
      mode: "auto",
      createdAt: 1,
      updatedAt: 2,
      openedBy: { agent: "Codex", sessionId: "head" },
    };
    let pendingSessionList;
    await p.route("**/api/**", async (r) => {
      const path = new URL(r.request().url()).pathname;
      let body = {};
      if (path === "/api/auth/status") body = { needsLogin: false, passwordSet: false };
      else if (path === "/api/sessions/active") {
        await pendingSessionList;
        body = { sessions };
      } else if (path === "/api/chat/sessions") body = { sessions: [chat] };
      else if (path === "/api/chat/sessions/dialog")
        body = { ...chat, events: [{ seq: 1, at: 1700000000000, t: "text", text: "Nội dung hộp thoại kiểm giao diện" }] };
      else if (path.endsWith("/events") || path.endsWith("/stream"))
        return r.fulfill({ contentType: "text/event-stream", body: ": fixture\n\n" });
      else if (path.endsWith("/screen")) body = { screen: "Nội dung terminal Dải tab" };
      else if (path.includes("/transcript"))
        body = {
          view: {
            status: "ok",
            turns: [{ at: "2026-12-06T01:00:00Z", rows: [{ kind: "assistant", text: "Nội dung hội thoại Dải tab" }] }],
          },
          older: null,
        };
      else if (path === "/api/plans") body = { plans: [] };
      else if (path === "/api/conductor") body = { boards: [] };
      else if (path === "/api/baton/status") body = { agents: [], order: [] };
      else if (path.includes("/mailbox/")) body = { messages: [], pending: 0, presence: "offline" };
      else if (path === "/api/sessions/order") body = { order: [] };
      else if (path.includes("/sessions") || path === "/api/tmux/sessions") body = { sessions: [] };
      return r.fulfill({ json: body });
    });
    await p.goto(base + "/session/worker");
    const tabs = p.getByRole("tablist", { name: "Phiên cùng nhóm" });
    await tabs.waitFor();
    assert.deepEqual(await tabs.locator("strong").allTextContents(), [
      "Baton - Điều phối",
      "Baton - Dải tab",
      "Baton - Kiểm giao diện",
    ]);
    assert.match(await tabs.innerText(), /Đầu não/);
    assert.match(await tabs.innerText(), /Phiên con/);
    assert.match(await tabs.innerText(), /Xong/);
    await p.locator("textarea[data-composer]").fill("Nháp riêng worker");
    await tabs.getByRole("tab", { name: /Kiểm giao diện/ }).click();
    await p.waitForURL("**/chat/dialog");
    await p.getByText("Nội dung hộp thoại kiểm giao diện", { exact: true }).waitFor();
    assert.match(await p.locator(".ln-side-sess.active").getAttribute("title", { timeout: 2000 }), /Kiểm giao diện/);
    await p.goBack();
    await p.waitForURL("**/session/worker");
    assert.equal(await p.locator("textarea[data-composer]").inputValue(), "Nháp riêng worker");
    await p.goForward();
    await p.waitForURL("**/chat/dialog");
    await tabs.getByRole("tab", { name: /Dải tab/ }).click();
    await p.getByRole("tab", { name: "Terminal", exact: true }).click();
    await p.locator(".term-surface").waitFor();
    await tabs.getByRole("tab", { name: /Điều phối/ }).click();
    await p.waitForURL("**/session/head?tab=terminal");
    await p.locator(".ln-cchip-head").filter({ hasText: "Baton - Điều phối khác" }).click();
    await p.waitForURL("**/session/other?tab=chat");
    await tabs.getByRole("tab", { name: /Điều phối khác/, selected: true }).waitFor();
    assert.deepEqual(await tabs.locator("strong").allTextContents(), ["Baton - Điều phối khác"]);
    await p.locator(".ln-cchip-loose").click();
    await p.waitForURL("**/session/solo?tab=chat");
    await p.locator(".ln-side-sess.active").filter({ hasText: "Lệnh giọng nói" }).waitFor();
    await tabs.waitFor({ state: "detached" });
    assert.equal(await p.locator(".ln-detail-tabs").count(), 0);
    await p.goto(base + "/session/worker");
    await tabs.waitFor();
    await tabs.getByRole("tab", { name: /Dải tab/ }).focus();
    await p.keyboard.press("End");
    await p.waitForURL("**/chat/dialog");
    await tabs.getByRole("tab", { name: /Kiểm giao diện/, selected: true }).waitFor();
    assert.equal(await tabs.getByRole("tab", { selected: true }).evaluate((el) => el === document.activeElement), true);
    await p.keyboard.press("Home");
    await tabs.getByRole("tab", { name: /Điều phối/, selected: true }).waitFor();
    await p.keyboard.press("End");
    await p.locator(".ch-body").waitFor();
    const quote = async (selector) => {
      await p
        .locator(selector)
        .first()
        .evaluate((el) => {
          const r = document.createRange();
          r.selectNodeContents(el);
          const s = getSelection();
          s.removeAllRanges();
          s.addRange(r);
        });
      await p.getByRole("toolbar", { name: "Vùng chọn" }).getByRole("button", { name: "Trích dẫn", exact: true }).click();
    };
    await quote(".ch-body");
    assert.match(await p.locator(".ch-comp textarea").inputValue(), /> Nội dung hộp thoại kiểm giao diện/);
    await tabs.getByRole("tab", { name: /Dải tab/ }).click();
    await p.getByRole("tab", { name: "Terminal", exact: true }).click();
    await p.locator(".term-surface").waitFor();
    await quote(".term-surface");
    assert.match(await p.locator("textarea[data-composer]").inputValue(), /Nội dung terminal Dải tab/);
    sessions[1].title = "Baton - " + "Tên công việc dài ".repeat(12);
    await p.setViewportSize({ width: 780, height: 720 });
    await p.reload();
    await tabs.getByText(/Tên công việc dài/).waitFor();
    assert(await tabs.evaluate((el) => el.scrollWidth > el.clientWidth));
    await p.evaluate(() =>
      sessionStorage.setItem(
        "baton:composer-stash",
        JSON.stringify({
          path: "/session",
          at: Date.now(),
          text: "Nháp trước khi tải lại",
        }),
      ),
    );
    let releaseSessions;
    pendingSessionList = new Promise((resolve) => {
      releaseSessions = resolve;
    });
    await p.goto(base + "/session");
    await p.locator(".ln-sk-status").first().waitFor();
    releaseSessions();
    await tabs.getByRole("tab", { selected: true }).waitFor();
    assert.equal(await p.locator("textarea[data-composer]").inputValue(), "Nháp trước khi tải lại");
    assert.equal(await p.evaluate(() => sessionStorage.getItem("baton:composer-stash")), null);
    assert.deepEqual(errors, []);
    const checks = [
        "same head only",
        "head first",
        "full names",
        "roles and status",
        "terminal to dialog",
        "Back",
        "Forward",
        "terminal mode preserved",
        "sidebar group selects head",
        "single loose hidden",
        "keyboard End",
        "horizontal overflow",
        "quote dialog after switching",
        "quote terminal after switching",
        "dialog selected in sidebar",
        "draft restored",
        "generic session restores reload draft after delayed list",
        "single head visible",
        "keyboard focus follows terminal and dialog",
      ],
      result = { pass: true, checks, errors };
    if (process.env.BATON_TEST_EVIDENCE)
      fs.writeFileSync(process.env.BATON_TEST_EVIDENCE, JSON.stringify(result, null, 2) + "\n");
    console.log(checks.length + " interaction checks PASS");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
