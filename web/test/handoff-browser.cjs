const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
(async()=>{
 const base=process.env.BATON_UI_TEST_URL;
 assert(base && ['127.0.0.1','localhost'].includes(new URL(base).hostname) && !['6856','34567',''].includes(new URL(base).port),'Dùng BATON_UI_TEST_URL cổng thử, không dùng Baton live');
 const seed=(await (await fetch(base+'/api/sessions/active?detail=1')).json()).sessions;
 const old=seed.find(s=>s.handedOffTo);assert(old,'Chạy fixture handoff trước');const children=seed.filter(s=>s.role!=='head' && s.openedBy?.sessionId===old.handedOffTo);assert.equal(children.length,2);const ids={old:old.id,head:old.handedOffTo,first:children[0].id};
 const browser=await chromium.launch({headless:true});
 const context=await browser.newContext({viewport:{width:1280,height:720}});
 await context.addInitScript(()=>localStorage.setItem('baton.theme','dark'));
 const page=await context.newPage(); const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
 await page.goto(base);await page.waitForSelector('.ln-mail-preview .ln-handoff-note');
 const current=await (await fetch(base+'/api/sessions/active?detail=1')).json();
 assert.equal(current.sessions.find(s=>s.id===ids.old).handedOffTo,ids.head);
 assert.equal(current.sessions.find(s=>s.id===ids.first).openedBy.sessionId,ids.head);
 assert.equal(await page.locator('.ln-cchip-head').count(),1);
 await page.locator('.ln-cchip-head').click();
 if(await page.locator('.ln-cchip-done').count())await page.locator('.ln-cchip-done').click();
 await page.locator('.ln-sidebar .ln-handoff-note').scrollIntoViewIfNeeded();
 await page.screenshot({path:'/tmp/laptop-90-App thật - Tất cả phiên.png'});
 await page.locator('.ln-mail-preview').click();await page.waitForSelector('.ln-mail-thread');
 assert.match(await page.locator('.ln-mail-thread').innerText(),/Bàn giao từ Claude Huy/);
 assert.match(await page.locator('.ln-mail-thread').innerText(),/2 tin chưa đọc/);
 await page.locator('.ln-overview').hover();await page.mouse.wheel(0,-1000);
 await page.screenshot({path:'/tmp/laptop-91-App thật - Hộp thư mới.png'});
 await page.locator('.ln-sidebar .ln-side-sess:has(.ln-handoff-note)').click();await page.waitForSelector('.ln-handoff-banner');
 assert.equal(await page.locator('.ln-handoff-banner').innerText(),'Đã bàn giao cho Claude Capped A');
 await page.screenshot({path:'/tmp/laptop-92-App thật - Phiên đã bàn giao.png'});
 await page.goBack();await page.waitForSelector('.ln-mail-thread');
 // Real input/IME and one send per double click, against the disposable core only.
 const textarea=page.getByRole('textbox',{name:'Nhắn phiên này'});
 const before=(await (await fetch(base+`/api/mailbox/${ids.head}`)).json()).messages.length;
 for(const text of ['Tiếng Việt','한글']){
  await textarea.fill(text);await textarea.dispatchEvent('compositionstart',{data:text});await textarea.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true,bubbles:true,cancelable:true});
  assert.equal((await (await fetch(base+`/api/mailbox/${ids.head}`)).json()).messages.length,before);
  await textarea.dispatchEvent('compositionend',{data:text});
 }
 await textarea.fill('Nháp bàn giao - giữ khi chuyển màn');
 await page.locator('.ln-sidebar .ln-side-sess:has(.ln-handoff-note)').click();await page.waitForSelector('.ln-handoff-banner');await page.goBack();await page.waitForSelector('.ln-mail-thread');
 assert.equal(await page.getByRole('textbox',{name:'Nhắn phiên này'}).inputValue(),'Nháp bàn giao - giữ khi chuyển màn');
 await page.getByRole('textbox',{name:'Nhắn phiên này'}).fill('Tin kiểm gửi trùng');
 const delivered=page.waitForResponse(r=>r.url().endsWith(`/api/mailbox/${ids.head}/send`) && r.request().method()==='POST');
 await page.locator('.ln-mail-compose button[type=submit]').dblclick();
 const sentResponse=await delivered;assert.equal(sentResponse.status(),200);
 await sentResponse.finished();
 assert.equal((await (await fetch(base+`/api/mailbox/${ids.head}`)).json()).messages.length,before+1);
 // Labels remain readable in light mode too.
 await page.locator('.ln-sidebar button[aria-label="Sáng"]').click();
 await page.locator('.ln-overview').hover();await page.mouse.wheel(0,-1000);
 await page.screenshot({path:'/tmp/laptop-93-App thật - Hộp thư sáng.png'});
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({pass:true,checks:['real API ownership','one current head','handoff target/source labels','2 unread transferred','IME Vietnamese/Korean guard','draft retained after Back','double send deduplicated','0 console/pageerror','dark/light screenshots'],ids},null,2));
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
