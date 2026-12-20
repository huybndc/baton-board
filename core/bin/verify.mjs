// Called by baton-live.sh after the build, inside e2e-queue.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [api, out, session, option] = process.argv.slice(2);
const root = resolve(import.meta.dirname, "../..");
const rows = ["Bước | Kết quả | Chi tiết", "Build | ĐẠT | " + api];
const json = file => JSON.parse(readFileSync(file, "utf8"));

async function check(name, run) {
  try {
    const detail = await run();
    rows.push(name + " | ĐẠT | " + detail);
    return true;
  } catch (error) {
    rows.push(name + " | LỖI | " + error.message.split("\n")[0]);
    process.exitCode = 1;
    return false;
  }
}

async function get(path) {
  const res = await fetch(api + path, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw Error(path + " - HTTP " + res.status);
  return res.json();
}

// Unlike update, never interpret an unreachable or malformed endpoint as idle.
// Check after building and queueing, immediately before restarting the owner.
async function ensureIdle() {
  const { jobs } = await get("/api/jobs?limit=200");
  const { sessions: chats } = await get("/api/chat/sessions");
  const { sessions } = await get("/api/sessions/active");
  if (![jobs, chats, sessions].every(Array.isArray)) throw Error("Thiếu danh sách phiên hoặc việc nền");
  const job = jobs.find(j => !["done", "failed"].includes(j.status));
  const busy = [...chats, ...sessions].find(s =>
    s.background > 0 || s.state === "working" ||
    (s.kind !== "terminal" && !["idle", "closed", "interrupted"].includes(s.state)));
  if (job || busy) throw Error("Giữ nguyên core - phiên hoặc việc nền đang bận - " + (busy ?? job).id);
}

async function restart() {
  const cmd = (bin, ...args) => execFileSync(bin, args, { encoding: "utf8" }).trim();
  const target = session + ":server";
  if (spawnSync("tmux", ["has-session", "-t", session]).status === 0) {
    const [cwd, command] = cmd("tmux", "display-message", "-p", "-t", target,
      "#{pane_current_path}\n#{pane_start_command}").split("\n");
    if (cwd !== join(root, "core") || !command?.includes("PORT=" + new URL(api).port + " node src/server.ts"))
      throw Error("Cổng hoặc thư mục không khớp với tmux");
    await ensureIdle();
    cmd("tmux", "respawn-window", "-k", "-t", target);
    return target;
  }
  const unit = "baton.service";
  if (new URL(api).port !== "6856" ||
      !cmd("systemctl", "--user", "show", unit, "-p", "ExecStart", "--value").includes(join(root, "baton-live.sh")))
    throw Error("Cổng hoặc thư mục không khớp với baton.service");
  cmd("systemctl", "--user", "is-active", "--quiet", unit);
  await ensureIdle();
  cmd("systemctl", "--user", "restart", unit);
  return unit;
}

async function health() {
  // Allow a cold Node start. Reject an HTTP 200 with an error body.
  const until = Date.now() + 30000;
  do {
    try {
      if ((await get("/api/health")).ok === true) return "ok";
    } catch { /* Core has not bound its port yet. */ }
    await sleep(500);
  } while (Date.now() < until);
  throw Error("Core chưa sẵn sàng");
}

async function capture(browser, theme) {
  const page = await browser.newPage({ colorScheme: theme, viewport: { width: 1440, height: 900 } });
  let errors = 0;
  page.on("console", msg => { if (msg.type() === "error") errors++; });
  page.on("pageerror", () => errors++);
  try {
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === "/api/sessions/active"),
      page.goto(api + "/"),
    ]);
    if (!response.ok()) throw Error("Không tải được danh sách phiên");
    const nav = page.locator('.ln-sidebar a[href="/"].active span').first();
    await nav.waitFor({ state: "visible" });
    const font = await nav.evaluate(async el => {
      await document.fonts.ready;
      const family = getComputedStyle(el).fontFamily.split(",")[0].replaceAll('"', "");
      const loaded = [...document.fonts].some(f => f.family.replaceAll('"', "") === family && f.status === "loaded");
      return { family, loaded, theme: document.documentElement.dataset.theme };
    });
    await page.screenshot({ path: join(out, theme + ".png"), animations: "disabled" });
    const detail = [font.theme, font.family, font.loaded ? "đã tải" : "chưa tải", errors + " lỗi console"].join(" - ");
    if (font.theme !== theme || !font.loaded || !/^Geist( Variable)?$/.test(font.family) || errors)
      throw Error(detail);
    return detail;
  } finally {
    await page.close();
  }
}

async function screens() {
  // Match the Baton Recipe runner, which borrows Alpha's Playwright installation.
  const { repos } = json(process.env.RECIPE_CONFIG);
  const { chromium } = createRequire(join(repos.alpha, "package.json"))("@playwright/test");
  const browser = await chromium.launch({ headless: true });
  try {
    await check("Màn chính tối", () => capture(browser, "dark"));
    await check("Màn chính sáng", () => capture(browser, "light"));
  } finally {
    await browser.close();
  }
}

function iphone() {
  const result = spawnSync("python3", [join(import.meta.dirname, "verify-iphone.py"), out], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(result.stderr.trim().split("\n").at(-1) || "Không đọc được ảnh iPhone");
  return result.stdout.trim();
}

function gate() {
  const file = join(out, "recipe.json");
  const command = join(homedir(), "agent-notes/tools/browser-recipes/recipe");
  const result = spawnSync(command, ["gate", "--app", "baton", "--worktree", root, "--out", file], { stdio: "inherit" });
  if (result.error) throw result.error;
  const { results, status } = json(file);
  const passed = results.filter(r => r.status === "PASS").length;
  const detail = passed + "/" + results.length + " - recipe.json";
  if (result.status !== 0 || status !== "PASS" || !passed || passed !== results.length) throw Error(detail);
  return detail;
}

if (await check("Khởi động lại", restart) && await check("/api/health", health)) {
  try { await screens(); }
  catch (error) { await check("Chromium", () => { throw error; }); }
  if (option === "--skip-iphone") rows.push("iPhone 16 Pro | BỎ QUA - theo cờ | --skip-iphone");
  else await check("iPhone 16 Pro", iphone);
  await check("Recipe Baton", gate);
}
const summary = rows.join("\n");
console.log(summary);
writeFileSync(join(out, "summary.txt"), summary + "\n");
