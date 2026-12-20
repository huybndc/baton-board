// Run via e2e-queue against a local Vite preview. No calls to a real session.
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = process.env.BATON_UI_TEST_URL;
assert(base && new URL(base).hostname === "127.0.0.1" && new URL(base).port !== "6856");

async function check(browser) {
  const context = await browser.newContext({ viewport:{width:1360,height:840}, serviceWorkers:"block" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(3500);
    const errors = [], posts = [];
    page.on("pageerror", e => errors.push(e.message));
    const sessions = [["head",null],["nested","job"],["solo",null],["job","head"]].map(([id,parent],i)=>({
      id,title:id,agent:"claude",mode:"auto",state:i===1?"waiting":"working",cwd:"/tmp",
      createdAt:Date.now()-60000,updatedAt:Date.now(),role:i===0?"head":undefined,
      openedBy:parent?{agent:"Claude",sessionId:parent}:null,
    }));
    const questions = [
      {question:"Máy nào?",options:[{label:"Laptop"},{label:"iPhone"}]},
      {question:"Kiểm gì?",multiSelect:true,allowOther:true,options:[{label:"Gửi"},{label:"Dừng"}]},
    ];
    let state="waiting", queued=["Tin đầu"], connections=0, tool="AskUserQuestion", reject=false;
    const snapshot = () => ({state,queuedCount:queued.length,queued});
    await context.route("**/api/**", route=>{
      const req=route.request(), p=new URL(req.url()).pathname;
      if (p.endsWith("/terminal")) return route.fulfill({status:409,json:{error:"Hộp thoại đang chạy. Chờ hết lượt hoặc bấm Dừng rồi mở Terminal."}});
      if (req.method()==="POST") {
        const body=req.postDataJSON();
        posts.push({p,body});
        if (p.endsWith("/messages")) {
          if (reject) return route.fulfill({status:409,json:{error:"Hàng chờ đã đầy"}});
          queued.push(body.text);
        }
        if (p.endsWith("/interrupt")) { state="idle"; queued=[]; }
        return route.fulfill({json:{ok:true}});
      }
      if (p.endsWith("/events") || p.endsWith("/stream")) {
        // The first connection has no status. The next ones replay the replacement driver's snapshot.
        const status=p.endsWith("/nested/events") && ++connections>1 && posts.length>0;
        return route.fulfill({contentType:"text/event-stream",body:"retry: 250\n\n"+(status?"event: status\ndata: "+JSON.stringify(snapshot())+"\n\n":"")});
      }
      const json={
        "/api/conductor":{boards:[]}, "/api/plans":{plans:[]}, "/api/chat/sessions":{sessions},
        "/api/baton/status":{order:["claude"],agents:[{agent:"claude",verdict:{ok:true}}]},
        "/api/chat/sessions/nested":{...sessions[1],...snapshot(),events:[
          {seq:1,at:Date.now(),t:"permission",tool,reqId:"r",input:tool==="Bash"?{command:"pwd"}:{questions}},
        ]},
      }[p] ?? (p.includes("/mailbox/")?{messages:[],pending:0}:{sessions:[]});
      return route.fulfill({json});
    });
    async function test(name,fn) {
      try { await fn(); console.log("PASS",name); }
      catch(e) { console.error("FAIL",name,e.message); process.exitCode=1; }
    }
    const open=async()=>{
      await page.goto(base+"/chat/nested");
      await page.locator(".ch-stop").waitFor();
    };
    const input=page.locator(".ch-comp textarea"), queue=page.locator(".ch-queue");
    await open();
    await test("GET queue, Enter when waiting, reconnect, send while working, draft on failure, stop",async()=>{
      assert.equal(await queue.count(),1);
      assert.match(await queue.innerText(),/Tin đầu/);
      await input.fill("Gõ tiếng Việt");
      await input.dispatchEvent("compositionstart");
      await input.press("Enter");
      assert.equal(posts.length,0);
      await input.dispatchEvent("compositionend");
      await input.fill("Tin hai");
      await input.press("Enter");
      await queue.getByText("2 tin đang chờ").waitFor();
      assert.deepEqual(queued,["Tin đầu","Tin hai"]);
      const previous=connections;
      queued.shift(); state="working";
      await queue.getByText("1 tin đang chờ").waitFor();
      assert(connections>previous);
      assert.doesNotMatch(await queue.innerText(),/Tin đầu/);
      assert.match(await queue.innerText(),/Tin hai/);
      await input.fill("Tin ba");
      await page.locator(".ch-comp .orca-send").evaluate(button => { button.click(); button.click(); });
      await queue.getByText("2 tin đang chờ").waitFor();
      assert.deepEqual(queued,["Tin hai","Tin ba"]);
      reject=true;
      await input.fill("Giữ nháp");
      await input.press("Enter");
      await page.locator(".ch-comp [role=alert]").waitFor();
      assert.equal(await input.inputValue(),"Giữ nháp");
      await page.locator(".ch-stop").click();
      await queue.waitFor({state:"detached"});
      assert(posts.at(-1).p.endsWith("/interrupt"));
    });
    state="waiting";
    await open();
    await test("409 by Terminal, dismissal preserves draft",async()=>{
      await input.fill("Bản nháp");
      const terminal=page.locator(".orca-tabs").getByText("Terminal",{exact:true});
      await terminal.click();
      const note=page.locator(".ch-terminal-note");
      await note.waitFor();
      assert.match(await note.innerText(),/Chờ Claude.*Terminal/);
      assert((await note.boundingBox()).y > (await terminal.boundingBox()).y);
      await note.getByRole("button").click();
      assert.equal(await note.count(),0);
      assert.equal(await input.inputValue(),"Bản nháp");
    });
    await test("AskUserQuestion radio, multi, other, deny and normal permission",async()=>{
      assert.match(await page.locator(".ch-hdr").innerText(),/Chờ trả lời/);
      const card=page.locator(".ch-col .orca-question");
      const submit=card.getByText("Gửi lựa chọn");
      assert(await submit.isDisabled());
      await card.getByText("Laptop").click();
      await card.getByText("iPhone").click();
      assert(await submit.isDisabled());
      await card.getByText("Dừng").click();
      await card.getByText("Gửi",{exact:true}).click();
      await card.getByText("Khác",{exact:true}).click();
      assert(await submit.isDisabled());
      await card.getByRole("textbox").fill("  Dán ảnh  ");
      async function reply(button,expected) {
        const sent=page.waitForRequest(r=>r.url().endsWith("/nested/permission"));
        await button.click();
        assert.deepEqual((await sent).postDataJSON(),{reqId:"r",...expected});
      }
      await reply(submit,{allow:true,answers:{"Máy nào?":"iPhone","Kiểm gì?":"Gửi, Dừng, Dán ảnh"}});
      await open();
      await reply(card.getByText("Từ chối"),{allow:false});
      tool="Bash";
      await open();
      assert.match(await page.locator(".ch-hdr").innerText(),/Chờ quyền/);
      await reply(page.locator(".ch-perm").getByText("Cho phép",{exact:true}),{allow:true});
    });
    await test("overview parent first, 24px per level, loose last, filter",async()=>{
      await page.goto(base+"/?head=all");
      const rows=page.locator(".home-row");
      await rows.nth(3).waitFor();
      assert.deepEqual(await rows.locator(".home-task").allTextContents(),["headNhạc trưởng","job","nested","soloPhiên lẻ"]);
      const xs=await rows.locator(".home-name").evaluateAll(ns=>ns.map(n=>n.getBoundingClientRect().x));
      assert.deepEqual(xs.map(x=>x-xs[0]),[0,24,48,0]);
      await page.locator(".home-filters").getByLabel("Lọc phiên").fill("nested");
      assert.deepEqual(await rows.locator(".home-task").allTextContents(),["nested"]);
      assert.deepEqual(await page.locator(".home-context .home-name").allTextContents(),["head","job"]);
    });
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
}
(async()=>{
  const browser=await chromium.connectOverCDP(process.env.BATON_CDP || "http://127.0.0.1:9333");
  try { await check(browser); } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
