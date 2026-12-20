// Run after the web build. Only the agent is simulated; the browser uses the real message API and SSE.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { randomUUID } = require("node:crypto");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "/home/dev/projects/Prompting/node_modules/playwright-core");

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "baton-composer-"));
  process.env.BATON_HOME = tmp;
  process.env.BATON_TMUX_SOCKET = "baton-composer-" + process.pid;
  process.env.PATH = tmp + path.delimiter + process.env.PATH;
  const dir = path.join(tmp, "chat");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(tmp, "claude"), `#!/usr/bin/env node
const out = msg => console.log(JSON.stringify(msg));
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const m = JSON.parse(line);
  if (m.type === "control_request") out({type:"control_response", response:{request_id:m.request_id,subtype:"success"}});
  if (m.type === "user") out({type:"result",subtype:"success",result:"Đã nhận tin nhắn."});
});`, { mode: 0o755 });
  function seed(agent) {
    const id = randomUUID(), at = Date.now();
    const model = agent === "claude" ? "claude-opus-5-5" : "Gemini";
    fs.writeFileSync(path.join(dir, id + ".meta.json"), JSON.stringify({ id, cwd:tmp, agent, model, mode:"auto", modeV:2,
      effort:agent === "claude" ? "medium" : undefined, title:"Tối ưu tính năng đồng bộ Google drive", createdAt:at }));
    const events = [{ t:"init", model, sessionId:id, permissionMode:"auto" },
      { t:"user", text:"Đối chiếu giúp tôi vị trí chọn model với ô đính kèm ảnh." },
      ...["bt/alpha.json", "bt/baton.json"].flatMap((file, i) => [
        {t:"tool_use",id:String(i),name:"Edit",input:{file_path:file}}, {t:"tool_result",id:String(i),output:"",isError:false}]),
      {t:"text",text:"Nút đính kèm nằm ở đầu thanh soạn. Bạn có thể chọn model cho lượt tiếp theo ngay bên cạnh."},
      {t:"turn_end",ok:true,costUsd:null,result:""}];
    fs.writeFileSync(path.join(dir, id + ".jsonl"), events.map((e,i) => JSON.stringify({...e,seq:i+1,at:at+i})).join("\n")+"\n");
    return id;
  }
  const id = seed("claude"), agy = seed("antigravity");
  const { createServer } = await import("../../core/src/server.ts");
  const { closeAllChats, readChatMeta } = await import("../../core/src/chatRoutes.ts");
  const api = createServer();
  const dist = path.resolve(__dirname, "../dist");
  const server = http.createServer((req,res) => {
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (pathname.startsWith("/api/")) return api.emit("request", req, res);
    const file = path.resolve(dist, "." + (path.extname(pathname) ? pathname : "/index.html"));
    if (!file.startsWith(dist + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
    const types = {".html":"text/html",".js":"application/javascript",".css":"text/css",".svg":"image/svg+xml",".woff2":"font/woff2"};
    res.setHeader("content-type", types[path.extname(file)] || "application/octet-stream");
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  const url = base + "/chat/" + id;
  let browser;
  try {
    if (process.argv.includes("--serve")) {
      console.log(url);
      await new Promise(resolve => { process.once("SIGTERM", resolve); process.once("SIGINT", resolve); });
      return;
    }
    browser = await chromium.launch({ executablePath:process.env.CHROMIUM_PATH });
    const context = await browser.newContext({viewport:{width:1280,height:720},colorScheme:"light"});
    const page = await context.newPage();
    const errors = [], posts = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", r => { if (r.method() === "POST" && r.url().endsWith("/messages")) posts.push(r.postDataJSON()); });
    await page.goto(url);
    const trigger = page.locator(".ch-picker-trigger"), box = page.locator(".ch-box textarea");
    await trigger.waitFor();
    assert.match(await trigger.innerText(), /Opus 5.5\s+medium/);
    assert.doesNotMatch(await page.locator(".ch-bar").innerText(), /Tự động/);
    const height = () => box.evaluate(el => el.getBoundingClientRect().height);
    for (let lines=1; lines<=7; lines++) {
      await box.fill(Array(lines).fill("Một dòng").join("\n"));
      assert.equal(await height(), Math.min(lines,6)*20);
      assert.equal(await box.evaluate(el=>el.style.overflowY), lines>6 ? "auto":"hidden");
    }
    await box.fill("");
    assert.equal(await height(),20);
    await box.fill("Bản nháp");
    await box.press("Shift+Enter");
    assert.equal(await box.inputValue(),"Bản nháp\n");
    await box.dispatchEvent("compositionstart");
    await box.dispatchEvent("keydown",{key:"Enter",isComposing:true});
    await box.dispatchEvent("compositionend");
    assert.equal(posts.length,0);
    await trigger.focus();
    await trigger.press("Enter");
    const panel = page.getByRole("dialog",{name:"Lượt tiếp theo"});
    assert.ok((await panel.boundingBox()).y + (await panel.boundingBox()).height < (await trigger.boundingBox()).y);
    assert.equal(await panel.getByRole("radio").count(),9);
    await page.keyboard.press("ArrowDown");
    await panel.getByRole("radio",{name:"xhigh",exact:true}).check();
    assert.equal(await box.inputValue(),"Bản nháp\n");
    assert.equal(readChatMeta(id).model,"claude-opus-5-5");
    if (process.env.BATON_PICKER_SHOT) await page.screenshot({path:process.env.BATON_PICKER_SHOT});
    await page.keyboard.press("Escape");
    assert.ok(await trigger.evaluate(el=>el===document.activeElement));
    await trigger.click();
    await box.click();
    assert.equal(await panel.count(),0);
    await box.press("Enter");
    await page.waitForFunction(()=>document.querySelector(".ch-hdr .ok")?.textContent==="claude-sonnet-5-5");
    assert.equal(posts.length,1);
    assert.deepEqual(posts[0].settings,{model:"claude-sonnet-5-5",effort:"xhigh"});
    // A selection sent from this tab must not mask a later change in a second tab.
    const secondTab = await page.context().newPage();
    await secondTab.goto(url);
    await secondTab.locator(".ch-picker-trigger").click();
    await secondTab.getByRole("radio",{name:"Fable 5.2",exact:true}).check();
    await secondTab.getByRole("radio",{name:"low",exact:true}).check();
    await secondTab.locator(".ch-box textarea").fill("Chuyển model ở tab thứ hai.");
    await secondTab.locator(".ch-box textarea").press("Enter");
    await page.waitForFunction(()=>document.querySelector(".ch-hdr .ok")?.textContent==="claude-fable-5-2");
    assert.match(await trigger.innerText(), /Fable 5.2\s+low/);
    await secondTab.close();
    await page.reload();
    await trigger.waitFor();
    assert.match(await trigger.innerText(), /Fable 5.2\s+low/);
    await page.goto(base + "/chat/" + agy);
    await page.getByText("Antigravity không hỏi quyền").waitFor();
    assert.equal(await trigger.count(),0);
    assert.deepEqual(errors,[]);
    console.log("PASS - vị trí bảng, chọn bằng bàn phím và chuột, 6 dòng rồi cuộn, Shift+Enter, IME, gửi đúng lượt, đồng bộ hai tab, tải lại và ẩn bộ chọn Antigravity.");
  } finally {
    await browser?.close();
    closeAllChats();
    server.closeAllConnections();
    server.close();
    fs.rmSync(tmp,{recursive:true,force:true});
  }
}
main().catch(e => { console.error(e); process.exitCode=1; });
