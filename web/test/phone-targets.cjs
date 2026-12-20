// Run with e2e-queue against a built preview, BATON_UI_TEST_URL and PLAYWRIGHT_MODULE.
// Never contact the live core. Keep the controls mounted even when the account or send action is disabled.
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = new URL(process.env.BATON_UI_TEST_URL);
assert(base.hostname === "127.0.0.1" && base.port && base.port !== "6856");
const now = Date.now();
const session = {
  id:"sample", title:"Kiểm tra ảnh", cwd:"/demo/Atlas", agent:"codex", live:true,
  state:"waiting", attention:"approval", tail:["$ npm test"], idleSeconds:5,
  createdAt_ms:now, activityAt_ms:now
};
const chat = {...session, id:"dialog", state:"working", role:"head", createdAt:now, updatedAt:now};
const item = {...session, key:"sample", project:"Atlas", updatedAt:now, turns:1, edits:0};
const data = {
  "/api/auth/status":{needsLogin:false,passwordSet:false},
  "/api/sessions/active":{sessions:[session], screens:{sample:session.tail[0]}, order:[]},
  "/api/chat/sessions":{sessions:[chat,{...chat,id:"other",role:undefined,title:"Kiểm tra bộ lọc",state:"waiting"}]},
  "/api/chat/sessions/dialog":{...chat,events:[]},
  "/api/baton/status":{order:["codex"],agents:[{agent:"codex",key:"codex",label:"Codex",loginState:"ok",verdict:{ok:true},threshold:80}]},
  "/api/history":{items:[item],total:1,offset:0,limit:50},
  "/api/history/status":{progress:{state:"idle",sources:[]},agents:{codex:1},projects:[{name:"Atlas",count:1}],sessions:1,cleanup:{days:null}},
  "/api/history/sample":{item,turns:[],start:0,total:0,from:"original",resumable:true},
  "/api/conductor":{boards:[]},
  "/api/plans":{plans:[]}
};
let searches = 0;
async function fixture(route) {
  const path = new URL(route.request().url()).pathname;
  if (/\/(events|stream)$/.test(path)) return route.fulfill({contentType:"text/event-stream",body:"retry: 60000\n\n"});
  if (path.endsWith("/reply")) {
    searches++;
    return route.fulfill({json:{recipient:null}});
  }
  if (path.includes("/mockups/files/")) return route.fulfill({contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg"/>'});
  if (path.startsWith("/api/mockups")) return route.fulfill({json:{
    open:[{id:"demo",project:"Atlas",name:"Phiên",status:"wait",files:[
      {id:"shot",name:"phone-01-App thật.png",type:"png",device:"phone",approved:false}
    ]}],done:[],auth:{canWrite:true}
  }});
  return route.fulfill({json:data[path] ?? {sessions:[],messages:[],accounts:[],order:[]}});
}

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({hasTouch:true,isMobile:true,viewport:{width:402,height:874}});
    page.setDefaultTimeout(5000);
    await page.route("**/api/**",fixture);
    await page.routeWebSocket("**/*",()=>{});
    const errors = [];
    page.on("pageerror",e=>errors.push(e.message));
    async function check(path, targets) {
      await page.goto(new URL(path,base).href);
      for (const [selector,min] of targets) {
        const controls = page.locator(selector);
        await controls.nth(min-1).waitFor({state:"visible"}).catch(async error => {
          console.error(path, await page.locator("body").innerText(),errors);
          throw error;
        });
        await page.evaluate(()=>document.fonts.ready);
        const small = await controls.evaluateAll(nodes=>nodes.flatMap(el=>{
          const {width,height} = el.getBoundingClientRect();
          return width>=44 && height>=44 ? [] : [el.ariaLabel || el.title || el.textContent.trim() || el.className, width, height];
        }));
        if (small.length) errors.push([path,selector,small]);
      }
    }
    const find = ".mr-to button";
    await check("/mockups?viec=demo",[[find,1]]);
    for(const width of [402,375,360]) {
      await page.setViewportSize({width,height:874});
      const {x,y,width:w,height:h} = await page.locator(find).boundingBox();
      const next = await page.locator(".mr-say [aria-label='Ẩn file']").boundingBox();
      if (w<44 || h<44 || x+w>next.x) {
        errors.push([width,"Tìm lại phiên nhận",w,h]);
        continue;
      }
      const previous = searches;
      const response = page.waitForResponse(r=>r.url().endsWith("/reply") && r.request().method()==="GET");
      await page.touchscreen.tap(x+42,y+22);
      await response;
      assert.equal(searches,previous+1);
    }
    await page.setViewportSize({width:402,height:874});
    const tabs = [".orca-tabs button:visible",3];
    await check("/chat/dialog", [tabs,[".ch-hdr button:visible",2],[".ch-attach",1]]);
    await check("/session/sample", [tabs,[".orca-head button:visible",1],[".cp-left button:text-is('Sao chép')",1],[".orca-result button",1],[".orca-controls > button:visible",5]]);
    await check("/session/sample?tab=terminal", [[".ln-key-btn",6],[".cp-left button:text-is('Sao chép')",1]]);
    await check("/approvals", [[".orca-head button:visible",3],[".orca-question header button",1]]);
    await check("/history?s=sample", [[".hs-chk",9],[".hs-in",2],[".hs-acts button",2]]);
    await check("/settings", [["button[title^='Bấm để đổi Hạn chế quota']",1],["[data-testid=linear-settings] .ln-seg button",5],["[data-testid=remote-access] form button",2]]);
    await page.locator(".ln-mob-header button.ln-btn").click();
    const modal = page.locator(".ln-modal");
    await modal.waitFor();
    const controls = modal.locator("button:visible, input.ln-input:visible");
    assert(await controls.count()>=10);
    for(const control of await controls.all()) {
      const {width,height} = await control.boundingBox();
      if(width<44||height<44) errors.push(["Mở phiên",await control.innerText(),width,height]);
    }
    assert.deepEqual(errors,[]);
    console.log("PASS - phone targets and right edge of recipient lookup");
  } finally { await browser.close(); }
})();
