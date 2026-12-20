// Only real core data. Fixture-based interaction tests live in reportBrowser.cjs.
const fs=require('node:fs');const assert=require('node:assert/strict');
const {chromium}=require('/home/dev/projects/Prompting/node_modules/playwright-core');
const base='http://127.0.0.1:53462',out='/home/dev/Desktop/UI Lab/Baton/_Selected-Thu gọn báo cáo nhạc trưởng (6-12)';
(async()=>{
 const b=await chromium.launch({executablePath:'/home/dev/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'});
 const p=await b.newPage({viewport:{width:1280,height:720},deviceScaleFactor:1});const writes=[],errors=[];
 p.on('request',r=>{if(r.url().includes('/api/')&&!['GET','HEAD'].includes(r.method()))writes.push(r.url())});p.on('pageerror',e=>errors.push(e.message));
 await p.goto(base+'/');await p.locator('.ln-mail-preview').first().waitFor();
 assert(await p.locator('script[type=module]').evaluateAll(es=>es.some(e=>e.src.includes('/src/main.tsx'))));
 const core=await(await p.request.get(base+'/api/sessions/active?detail=1')).json();const head=core.sessions.find(s=>s.role==='head'&&!s.handedOffTo&&/Baton/.test(s.title));assert(head,'Need real Baton head');
 assert.equal(await p.locator('a[href="/inbox"]').count(),0);
 await p.screenshot({path:out+'/laptop-03-App thật - Tổng quan sau triển khai.png'});
 await p.locator('.ln-mail-preview').filter({hasText:head.title}).first().click();await p.locator(`.ln-overview[data-selected-head="${head.id}"]`).waitFor();
 const reports=p.locator('.ln-report-message');await reports.first().waitFor();
 const pending=p.locator('.ln-report-message[data-report-state="ready"]');const report=await pending.count()?pending.first():reports.last();await report.scrollIntoViewIfNeeded();
 await report.getByRole('button',{name:'Trả lời',exact:true}).click();
 await p.screenshot({path:out+'/laptop-04-App thật - Báo cáo và trả lời.png'});
 const evidence={url:p.url(),head:{id:head.id,title:head.title},coreIds:core.sessions.map(s=>s.id),reports:await reports.count(),pending:await pending.count(),draft:await p.locator('.ln-mail-panel[aria-label="Nhạc trưởng"] .ln-mail-compose textarea').inputValue(),quickReplies:await p.locator('.ln-mail-panel[aria-label="Nhạc trưởng"] .ln-mail-quick-replies button').allTextContents(),writes,errors};
 await p.evaluate(()=>localStorage.setItem('baton.theme','dark'));await p.reload();await p.locator('.ln-report-message').first().waitFor();await p.screenshot({path:out+'/laptop-05-App thật - Tối sau triển khai.png'});
 assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);fs.writeFileSync('docs/mockups/2026-12-06-implementation-app.json',JSON.stringify(evidence,null,2));console.log(JSON.stringify(evidence));await b.close();
})().catch(e=>{console.error(e);process.exit(1)});
