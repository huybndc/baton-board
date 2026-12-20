const assert=require('node:assert/strict');
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const {chromium}=require('/home/dev/projects/Prompting/node_modules/playwright-core');
const {installFixture,ids}=require('./reportFixture.cjs');
const base=process.env.BATON_UI_TEST_URL||'http://127.0.0.1:53462';
assert(!['6856','34567',''].includes(new URL(base).port),'Never test writes on live Baton');
(async()=>{
 const browser=await chromium.launch({headless:false,executablePath:'/home/dev/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'});
 const context=await browser.newContext({viewport:{width:1280,height:720}}), model=await installFixture(context),p=await context.newPage();
 const errors=[];p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error'&&!/status of 409/.test(m.text()))errors.push(m.text())});
 await p.goto(base+'/');const folder=p.locator('.ln-mail-preview').filter({hasText:'Nhạc trưởng kiểm thử'}).first();await folder.waitFor();
 assert.equal(await p.locator('.ln-accept').count(),0);assert.match(await folder.innerText(),/4 báo cáo chờ nhận/);
 await folder.click();const pending=p.locator(`[data-report-id="${ids.old}"]`);await pending.waitFor();
 await p.getByRole('tab',{name:'Nhạc trưởng',exact:true}).waitFor();
 assert.match(await pending.locator('.ln-report-row').innerText(),/Trưởng việc đã lưu trữ/);
 assert.equal(await p.getByRole('tab',{name:'Nhạc trưởng',exact:true}).getAttribute('aria-selected'),'true');
 assert.equal(await p.locator('.ln-reports [data-report-state="ready"]').count(),5);
 assert.equal(await p.locator('.ln-mail-log [data-report-id]').count(),0);
 assert.equal(await pending.getByRole('button',{name:'Thu gọn',exact:true}).getAttribute('aria-expanded'),'true');
 await pending.getByRole('button',{name:'Thu gọn',exact:true}).click();await pending.getByRole('button',{name:'Xem đủ 1 mục',exact:true}).click();
 await p.locator('.ln-mail-children button').filter({hasText:'Phiên con kiểm thử'}).first().click();
 assert.equal(await p.getByRole('tab',{name:'Phiên con kiểm thử',exact:true}).getAttribute('aria-selected'),'true');
 await folder.click();assert.equal(await p.getByRole('tab',{name:'Nhạc trưởng',exact:true}).getAttribute('aria-selected'),'true');
 const compose=p.locator('.ln-mail-panel[aria-label="Nhạc trưởng"] .ln-mail-compose');const input=compose.locator('textarea');
 await pending.getByRole('button',{name:'Trả lời',exact:true}).click();assert.match(await input.inputValue(),/Về báo cáo/);assert.equal(model.writes.length,0);
 assert.equal(await compose.locator('.ln-mail-quick-replies').count(),0);await input.fill('Tôi chưa đồng ý với kết quả này.');assert.equal(await input.inputValue(),'Tôi chưa đồng ý với kết quả này.');assert.equal(model.writes.length,0);
 await input.dispatchEvent('compositionstart');await input.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,bubbles:true});assert.equal(model.writes.length,0);
 await input.dispatchEvent('compositionend');const reply=p.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes('/mailbox/'));
 await input.press('Enter');assert.equal((await reply).status(),200);assert.equal(model.writes[0].path,`/api/mailbox/${ids.head}/send`);assert.equal(model.writes[0].body.terminal,true);
 assert.equal(model.writes[0].body.text,'Tôi chưa đồng ý với kết quả này.');
 if(await pending.locator('.ln-report-row').getAttribute('aria-expanded')!=='true')await pending.locator('.ln-report-row').click();
 await pending.getByRole('button',{name:'Nhận',exact:true}).click();await p.getByRole('button',{name:/Lịch sử báo cáo/}).click();await p.locator(`[data-report-id="${ids.old}"][data-report-state="accepted"]`).waitFor();
 if(await pending.locator('.ln-report-row').getAttribute('aria-expanded')!=='true')await pending.locator('.ln-report-row').click();
 assert.equal(await pending.getByRole('button',{name:'Trả lời',exact:true}).isEnabled(),true,'received report remains replyable');assert.match(await folder.innerText(),/3 báo cáo chờ nhận/);
 const failed=p.locator(`[data-report-id="${model.boards[1].head}"]`);await failed.locator('.ln-report-row').click();assert.equal(await failed.getByRole('button',{name:'Nhận',exact:true}).isDisabled(),true,'an incomplete report cannot be accepted');
 await failed.getByRole('button',{name:'Trả lại',exact:true}).click();const note=failed.getByRole('textbox');const send=failed.getByRole('button',{name:'Gửi trả lại',exact:true});assert.equal(await send.isDisabled(),true);
 await note.fill('Cần bổ sung file bằng chứng.');model.failNextDecision();let errorResponse=p.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes('/decision'));await send.click();assert.equal((await errorResponse).status(),409);await failed.getByRole('alert').waitFor();assert.equal(await note.inputValue(),'Cần bổ sung file bằng chứng.');
 await send.click();await p.locator(`[data-report-id="${model.boards[1].head}"][data-report-state="returned"]`).waitFor();assert.match(await folder.innerText(),/2 báo cáo chờ nhận/);
 await input.fill('Nháp phản đối còn giữ.');await p.locator('.ln-mail-folder').first().click();await folder.click();assert.equal(await input.inputValue(),'Nháp phản đối còn giữ.');
 const originalMessageCount=model.messages.length;
 await p.locator('.ln-mail-preview').filter({hasText:'Nhạc trưởng độc lập'}).click();
 const otherInput=p.locator('.ln-mail-panel[aria-label="Nhạc trưởng"] .ln-mail-compose textarea');await otherInput.fill('Ý kiến cho nhạc trưởng độc lập.');
 const otherResponse=p.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes(`/mailbox/${ids.other}/send`));await otherInput.press('Enter');assert.equal((await otherResponse).status(),200);assert.equal(model.messages.length,originalMessageCount,'other head reply never reaches the first head');
 await folder.click();await p.locator(`.ln-overview[data-selected-head="${ids.head}"]`).waitFor();assert.equal(await input.inputValue(),'Nháp phản đối còn giữ.');
 await p.goto(base+`/?head=${ids.old}&report=${ids.old}`);await p.locator(`.ln-overview[data-selected-head="${ids.head}"]`).waitFor();assert.match(await p.locator('.ln-mail-thread > header').innerText(),/Nhạc trưởng kiểm thử/);
 await p.goto(base+`/?head=${model.boards[2].head}`);await p.locator(`.ln-overview[data-selected-head="${ids.head}"]`).waitFor();
 await p.goto(base+'/inbox');await p.locator('.ln-overview').waitFor();assert.equal(new URL(p.url()).pathname,'/');assert.equal(await p.locator('a[href="/inbox"]').count(),0);
 assert.deepEqual(model.unexpected,[]);assert.deepEqual(errors,[]);
 const {runSuite,GROUPS}=await import('/home/dev/agent-notes/skills/skill-k/interaction/check-interaction.mjs');
 const head='.ln-mail-preview:nth-of-type(2)',probe={selector:'.ln-overview',attr:'data-selected-head'};
 const groups=Object.fromEntries(GROUPS.map(g=>[g,{na:({zoom:'No zoom on this list.',pan:'No canvas pan.',shortcuts:'History keys tested in history; no new shortcut.',breadcrumbs:'Folder navigation tested in history.',narrow:'Desktop 1280x720 requested.',touch:'Desktop scope.', 'context-menu':'Child menu unchanged.',dedupe:'Report and draft sends verified separately above.',states:'Actual report error/retry tested above; no new offline state UI.',restore:'URL reload covered in history, draft restore tested above.',attachments:'No upload changes.', 'input-ime':'IME and preserved draft tested above.', 'touch-advanced':'No iOS requested.'})[g]||'Not applicable'}]));
 groups.history={cases:[{name:'Head URL, Back/Forward, Alt and mouse',steps:[{action:'history',hash:false,probe,transition:[{action:'click',selector:head}]}]}]};
 groups.focus={cases:[{name:'Tab from All to head',steps:[{action:'focus',start:'.ln-mail-folder:first-child',order:[head]}]}]};
 groups.activate={cases:['Enter','Space'].map(key=>({name:key+' opens pending report',steps:[{action:'activate',selector:head,key,probe}]}))};
 groups.hover={cases:[{name:'Head hover feedback',steps:[{action:'hover',selector:head,probe:{selector:head,css:'background-color'},cursor:'pointer'}]}]};
 groups.scroll={cases:[{name:'Session list scrolls independently',steps:[{action:'scroll',selector:'.ln-side-sessions',dy:300}]},{name:'Chat scrolls independently',setup:[{action:'click',selector:head}],steps:[{action:'scroll',selector:'.ln-mail-log',dy:300}]}]};
 groups.selection={cases:[{name:'Native text selection/copy intact',steps:[{action:'selection',selector:'.ln-overview-reset-row strong'}]}]};
 groups['reduced-motion']={cases:[{name:'Head opens without motion under reduce',steps:[{action:'reducedMotion',target:'.ln-head-content',trigger:[{action:'click',selector:head}],probe:{selector:'.ln-head-content',property:'hidden'},after:false}]}]};
 // Shared suite synthesizes DOM history keys/mousedown, which do not invoke Chrome's
 // native navigation after main removed duplicate app handlers. Drive real browser inputs.
 const nativeHistory=async page=>{
  const cdp=await page.context().newCDPSession(page),press=page.keyboard.press.bind(page.keyboard),evaluate=page.evaluate.bind(page);
  page.keyboard.press=async(key,...args)=>{
   if(!['Alt+ArrowLeft','Alt+ArrowRight'].includes(key))return press(key,...args);
   await page.bringToFront();
   execFileSync('python3',['-c',`
import ctypes
x=ctypes.CDLL('libX11.so.6');t=ctypes.CDLL('libXtst.so.6')
x.XOpenDisplay.restype=ctypes.c_void_p
x.XKeysymToKeycode.argtypes=[ctypes.c_void_p,ctypes.c_ulong]
x.XSync.argtypes=[ctypes.c_void_p,ctypes.c_int]
t.XTestFakeKeyEvent.argtypes=[ctypes.c_void_p,ctypes.c_uint,ctypes.c_int,ctypes.c_ulong]
d=x.XOpenDisplay(None);alt=x.XKeysymToKeycode(d,0xffe9);arrow=x.XKeysymToKeycode(d,${key==='Alt+ArrowLeft'?'0xff51':'0xff53'})
for k,down in [(alt,1),(arrow,1),(arrow,0),(alt,0)]:t.XTestFakeKeyEvent(d,k,down,0)
x.XSync(d,0)
`]);
  };
  page.evaluate=async(fn,arg)=>{
   if([3,4].includes(arg)&&String(fn).includes("new MouseEvent('mousedown'")){
    const button=arg===3?'back':'forward';
    await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x:900,y:350,button,buttons:arg===3?8:16,clickCount:1});
    await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:900,y:350,button,buttons:0,clickCount:1});return;
   }
   return evaluate(fn,arg);
  };
 };
 const fixtureBrowser={newContext:async opts=>{const c=await browser.newContext(opts);await installFixture(c);const create=c.newPage.bind(c);c.newPage=async()=>{const page=await create();await nativeHistory(page);return page};return c}};
 const suite=await runSuite(base+'/?head=all',{type:'list',ready:head,settleMs:200,groups},{browser:fixtureBrowser});
 const evidence={fixtureOnly:true,neverUsedForUILabScreenshots:true,historyDriver:'Headful Chrome, native X11 Alt-arrow and CDP mouse back/forward; app has no duplicate handlers.',checks:['overview chip only','all pending reports retained','head tab and report focus','child tab reset','direct reply context','IME guard','correct recipient and terminal delivery','accept then reply','return with note','error retry without lost note','draft retained across folders','closed/transferred deep link','inbox redirect','independent head reply isolation','archived report title','deep link core owner without metadata','zero unexpected API/errors'],writes:model.writes,suite};
 fs.writeFileSync('docs/mockups/2026-12-06-implementation-interactions.json',JSON.stringify(evidence,null,2));
 console.log(JSON.stringify({checks:evidence.checks.length,suite:suite.rows.filter(r=>r.status==='FAIL'),pass:suite.ok}));await browser.close();if(!suite.ok)process.exit(1);
})().catch(e=>{console.error(e);process.exit(1)});
