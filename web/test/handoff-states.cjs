const assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
(async()=>{
 const browser=await chromium.launch({headless:true});const base=process.env.BATON_UI_TEST_URL;
 assert(base && ['127.0.0.1','localhost'].includes(new URL(base).hostname) && !['6856','34567',''].includes(new URL(base).port),'Dùng BATON_UI_TEST_URL cổng thử, không dùng Baton live');
 // Keep the primary snapshot pending while allowing the real app bundle to load.
 const load=await browser.newContext();const p=await load.newPage();let release;const gate=new Promise(r=>release=r);
 await p.route('**/api/sessions/active**',async route=>{await gate;await route.continue()});
 await p.goto(base,{waitUntil:'domcontentloaded'});await p.getByRole('status').filter({hasText:'Đang nối máy chủ Baton'}).waitFor();release();await p.waitForSelector('.ln-mail-preview .ln-handoff-note');await load.close();
 const empty=await browser.newContext(),ep=await empty.newPage();
 for(const [pattern,body] of [['**/api/tmux/sessions',{sessions:[]}],['**/api/sessions/active**',{sessions:[],archivedCount:0}],['**/api/plans',{plans:[]}],['**/api/chat/sessions',{sessions:[]}],['**/api/conductor',{boards:[]}]])await ep.route(pattern,route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)}));
 await ep.goto(base);await ep.getByText('Chưa có phiên agent nào đang chạy',{exact:true}).waitFor();assert(await ep.getByRole('button',{name:'+ Mở phiên đầu tiên',exact:true}).isVisible());await empty.close();
 const offline=await browser.newContext(),op=await offline.newPage();await op.goto(base);await op.waitForSelector('.ln-mail-preview .ln-handoff-note');await op.locator('.ln-mail-preview').click();await op.getByRole('textbox',{name:'Nhắn phiên này'}).fill('Nháp giữ khi mất mạng');
 await offline.setOffline(true);await op.getByText('Không kết nối được máy chủ Baton',{exact:true}).waitFor({timeout:15000});
 await offline.setOffline(false);await op.getByRole('button',{name:'Thử kết nối lại',exact:true}).click();await op.waitForSelector('.ln-mail-preview .ln-handoff-note');if(!await op.locator('.ln-mail-thread').isVisible())await op.locator('.ln-mail-preview').click();await op.waitForSelector('.ln-mail-thread');assert.equal(await op.getByRole('textbox',{name:'Nhắn phiên này'}).inputValue(),'Nháp giữ khi mất mạng');await offline.close();
 console.log('PASS: loading có chữ, empty có hành động mở phiên, offline có lỗi+retry, nháp giữ khi nối lại');await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
