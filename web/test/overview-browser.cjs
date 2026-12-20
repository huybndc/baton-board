// Run via e2e-queue against a worktree Vite preview. No API writes leave the browser.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const base = process.env.BATON_UI_TEST_URL;
const out = process.env.BATON_TEST_EVIDENCE;
assert(base && new URL(base).hostname === "127.0.0.1" && new URL(base).port !== "6856");

async function checkPhone(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setSafeAreaInsetsOverride", {insets:{top:62,bottom:34,left:0,right:0}});
  await page.evaluate(() => document.fonts.ready);
  for (const width of [402, 375, 360]) {
    await page.setViewportSize({width, height:874});
    const problems = await page.evaluate(() => {
      const issues = [];
      const rect = el => el.getBoundingClientRect();
      const name = el => el.ariaLabel || el.title || el.className;
      const project = document.querySelector(".home-top>button");
      const head = document.querySelector(".home-target select");
      const model = document.querySelector(".orca-controls>select[aria-label=Model]");
      const tools = [...document.querySelectorAll(".home-start .orca-controls>:is(button,select)")];
      const archive = document.querySelector(".home-list [role=button][aria-expanded]");
      const menus = [...document.querySelectorAll(".home-row>button:last-child")];
      if (!archive || menus.length < 2 || tools.length !== 5) throw Error("Missing phone fixtures");
      const header = document.querySelectorAll(".ln-mob-header :is(a,button),.ln-overview>.ln-head button");
      for (const el of [...header, ...menus, archive, project, head, ...tools, ...document.querySelectorAll(".home-filters :is(input,select)")]) {
        const {width:w,height:h,top} = rect(el);
        if (!w && !h) continue; // desktop-only actions
        if (w < 44 || h < 44) issues.push(name(el) + " " + w + "×" + h);
        if (top < 62) issues.push(name(el) + " in top inset");
      }
      const title = project.querySelector("span");
      const permission = document.querySelector(".orca-controls>button[aria-label=Quyền] span");
      for (const el of [title, permission, head, model, ...document.querySelectorAll(".home-filters :is(input,select)")]) {
        if (getComputedStyle(el).fontSize !== "16px") issues.push(name(el) + " font " + getComputedStyle(el).fontSize);
      }
      if (title.scrollWidth > title.clientWidth) issues.push("Default project label clipped");
      const send = document.querySelector(".home-submit button");
      const checkRows = () => {
        for (const row of [[project, head], tools]) {
          row.forEach((el, i) => {
            const r = rect(el);
            if (r.top !== rect(row[0]).top || r.right > innerWidth || (i && r.left < rect(row[i-1]).right)) {
              issues.push(name(el) + " wrapped or overlaps");
            }
          });
        }
        if (document.documentElement.scrollWidth > innerWidth || rect(send).top < rect(tools[0]).bottom) issues.push("Overflow");
      };
      checkRows();
      const before = rect(send);
      const nodes = [title, head.selectedOptions[0], model.selectedOptions[0]];
      const original = nodes.map(el => el.textContent);
      nodes.forEach(el => { el.textContent = "Tên dự án, đầu não hoặc model dài hơn chiều rộng điện thoại"; });
      checkRows();
      for (const el of [title, head, model]) {
        if (getComputedStyle(el).textOverflow !== "ellipsis") issues.push(name(el) + " missing ellipsis");
      }
      if (rect(send).top !== before.top || rect(send).right !== before.right) issues.push("Start moved");
      nodes.forEach((el,i) => { el.textContent = original[i]; });
      return issues;
    });
    assert.deepEqual(problems, [], width + "px: " + problems.join(", "));
  }
}

async function check(browser) {
  const page = await browser.newPage({viewport:{width:1280,height:720}, colorScheme:"light"});
  page.setDefaultTimeout(6000);
  const errors = [], posts = [];
  page.on("pageerror", e => {console.log(e.stack);errors.push(e.message)});
  page.on("console", m => { if (m.type() === "error") {console.log(m.text()); errors.push(m.text());} });
  const shot = async name => {
    if (out) await page.screenshot({path:out + "/" + name + ".png"});
  };
  const home = page.locator(".home-start");
  const overview = page.locator(".ln-nav a[href='/']");
  const cwd = "/home/dev/projects/Baton";
  const chats = [
    ["one","codex","Đồng bộ phiên","working",30],
    ["two","claude","Sửa thanh hạn mức","waiting",20],
    ["three","copilot","Kiểm tra thông báo","idle",40],
  ].map(([id,agent,title,state,minutes]) => ({
    id, agent, title, state, cwd, mode:"auto", role:id === "one" ? "head" : undefined,
    createdAt:Date.now()-minutes*60000, updatedAt:Date.now(), model:null, account:null
  }));
  const item = {sessionId:"three",title:chats[2].title,status:"passed",verdict:null,note:"",round:1,checks:[],evidence:[],accept:{doneWhen:[]},dirty:[]};
  await page.route("**/api/**", route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (req.method() === "POST") {
      posts.push({p,body:req.postDataJSON()});
      return route.fulfill({json:{ok:true,sessionId:"new-head",kind:"dialog"}});
    }
    if (p.endsWith("/events") || p.endsWith("/stream")) return route.fulfill({contentType:"text/event-stream",body:": ok\n\n"});
    let json = {sessions:[]};
    if (p === "/api/sessions/active") json = {sessions:[], archivedCount:1, screens:{}, order:[]};
    if (p === "/api/conductor") json = {boards:[{head:"one",state:"ready",items:{three:item}}]};
    if (p === "/api/baton/status") json = {order:["codex"],agents:[{agent:"codex",verdict:{ok:true}}]};
    if (p === "/api/chat/sessions") json = {sessions:chats};
    if (p.startsWith("/api/chat/sessions/")) json = {...chats[0],events:[]};
    if (p.includes("/mailbox/")) json = {messages:[],presence:"offline",preview:"",pending:0,retired:false};
    if (p === "/api/plans") json = {plans:[]};
    if (p === "/api/rate-limits") json = {claude:null,codex:null};
    return route.fulfill({json});
  });
  await page.goto(base);
  await home.waitFor();
  await page.locator(".home-reports").waitFor();
  assert.deepEqual(await page.locator(".home-state").allTextContents(),["Đang chạy","Chờ bạn","Đã xong"]);
  assert.equal(await page.locator(".ln-head-actions").getByText(/Mở phiên mới|Giao việc/).count(),0);
  await page.locator(".ln-mail-preview").first().click();
  await page.locator(".ln-head-content").waitFor();
  await overview.click();
  await home.waitFor();
  assert.equal(await page.locator(".orca-reports").count(),0);
  const task = page.getByLabel("Mô tả việc");
  const start = page.getByRole("button",{name:"Bắt đầu",exact:true});
  const projects = page.getByRole("button",{name:"Dự án",exact:true});
  assert.match(await projects.innerText(),/Chưa chọn dự án/);
  await task.fill("Tìm nguyên nhân khiến thanh hạn mức cập nhật chậm sau khi đổi tài khoản.");
  await projects.click();
  await page.locator(".home-menu").getByText("Baton",{exact:true}).click();
  await page.keyboard.press("Escape");
  assert.equal(await page.getByLabel("Hỏi tôi trước khi mở phiên").count(), 0);
  const controls = await page.locator(".orca-controls > button, .orca-controls > select").evaluateAll(els => els.map(el => el.getBoundingClientRect()));
  for (let i=1; i<controls.length; i++) assert(controls[i-1].right <= controls[i].left);
  await task.evaluate(el=>el.blur());
  await shot("compare");
  await start.click();
  await page.locator(".ln-head-content").waitFor();
  assert.equal(posts[0].p,"/api/chat/sessions/one/messages");
  assert.match(posts[0].body.text,/Dự án: Baton/);
  await overview.click();
  await page.getByLabel("Đầu não",{exact:true}).selectOption("new");
  await task.fill("Đầu não mới");
  await start.click();
  await page.waitForURL("**/?head=new-head");
  assert.equal(posts[1].p,"/api/sessions");
  assert.equal(posts[1].body.role,"head");
  assert.equal(posts[1].body.cwd,cwd);
  assert.match(posts[1].body.prompt,/tự đoán/);
  await page.goto(base);
  await task.fill("Mở thẳng");
  await page.getByText("Mở phiên thẳng",{exact:true}).click();
  assert.equal(await task.inputValue(),"Mở thẳng");
  await home.getByLabel("Agent",{exact:true}).selectOption("codex");
  await home.getByLabel("Model",{exact:true}).selectOption("gpt-6.3-astra");
  await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished)));
  await shot("direct");
  await start.click();
  await page.waitForURL("**/chat/new-head");
  assert.equal(posts[2].body.cwd,"/home/dev/projects/_scratch");
  assert.equal(posts[2].body.model,"gpt-6.3-astra");
  assert.equal(posts[2].body.role,undefined);
  await page.goto(base);
  await page.getByText("Mở phiên thẳng",{exact:true}).click();
  await projects.click();
  await page.locator(".home-menu").getByText("Alpha",{exact:true}).click();
  await page.keyboard.press("Escape");
  await task.fill("Alpha");
  await start.click();
  await page.waitForURL("**/chat/new-head");
  assert.equal(posts[3].body.cwd,"/home/dev/projects/work/alpha_app");
  await overview.click();
  await page.locator(".home-reports").click();
  await page.locator(".ln-report-row").waitFor();
  await page.goto(base);
  await page.setViewportSize({width:390,height:844});
  await home.waitFor();
  await page.locator(".home-state").first().waitFor();
  await shot("phone");
  assert(await page.locator(".home-state").first().evaluate(el => el.getBoundingClientRect().height <= 20));
  assert(await page.locator(".home-list").evaluate(el=>el.scrollWidth <= el.clientWidth));
  const toggle = home.getByRole("button",{name:"Chọn đích giao việc"});
  assert(await home.locator("h2").isHidden());
  assert(await projects.isHidden());
  assert(await page.evaluate(() => {
    const box = sel => document.querySelector(sel).getBoundingClientRect();
    return box(".home-filters").top < box(".home-start").top &&
      Math.abs(box(".home-start").bottom - box(".orca-quota").top) < 1 &&
      box(".home-start textarea").height === 44;
  }));
  await task.fill("Kiểm giao việc");
  await toggle.click();
  await checkPhone(page);
  await page.getByText("Mở phiên thẳng",{exact:true}).click();
  await home.getByLabel("Agent",{exact:true}).selectOption("codex");
  await home.getByLabel("Model",{exact:true}).selectOption("gpt-6.3-astra");
  await toggle.click();
  assert.equal(await task.inputValue(),"Kiểm giao việc");
  await start.click();
  await page.waitForURL("**/chat/new-head");
  assert.equal(posts.length,5);
  assert.equal(posts[4].body.prompt,"Kiểm giao việc");
  assert.equal(posts[4].body.model,"gpt-6.3-astra");
  assert.deepEqual(errors,[]);
  console.log("PASS overview, head navigation, chat, new head, direct model, scratch, Alpha, reports, phone, console");
}
(async () => {
  const browser = await chromium.launch({headless:true, executablePath:process.env.CHROMIUM_PATH});
  try { await check(browser); } finally { await browser.close(); }
})().catch(e=>{ console.error(e); process.exitCode=1; });
