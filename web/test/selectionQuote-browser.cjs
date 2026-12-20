const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('/home/dev/projects/Prompting/node_modules/playwright-core');
const {installFixture,ids}=require('./reportFixture.cjs');
const base='http://127.0.0.1:53464';
(async()=>{
 const browser=await chromium.launch({executablePath:'/home/dev/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'});
 const c=await browser.newContext({viewport:{width:1280,height:720},permissions:['clipboard-read','clipboard-write']});
 const model=await installFixture(c),p=await c.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));
 const chat='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',at=1700000000000;
 await c.route('**/api/chat/sessions/'+chat+'**',async r=>{
  if(r.request().url().includes('/events'))return r.fulfill({contentType:'text/event-stream',body:': open\n\n'});
  return r.fulfill({json:{id:chat,title:'Hộp thoại kiểm thử',agent:'claude',cwd:'/fixture',state:'idle',mode:'auto',createdAt:1,updatedAt:2,events:[{seq:1,at,t:'user',text:'Câu hỏi gốc'},{seq:2,at:at+60000,t:'text',text:'Trả lời có giờ gốc'},{seq:3,at:at+120000,t:'tool_use',id:'tool',name:'Read',input:{file_path:'file.txt'}},{seq:4,at:at+180000,t:'tool_result',id:'tool',output:'Nội dung công cụ',isError:false}]}});
 });
 const bar=p.getByRole('toolbar',{name:'Vùng chọn'});
 async function select(locator){await locator.scrollIntoViewIfNeeded();await p.waitForTimeout(350);await locator.evaluate(el=>{const s=getSelection();s.removeAllRanges();const r=document.createRange();r.selectNodeContents(el);s.addRange(r)});await bar.locator('button').first().waitFor({timeout:3000}).catch(async e=>{console.log(await p.evaluate(()=>({selection:getSelection().toString(),html:document.querySelector('[role=toolbar]')?.outerHTML,scopes:[...document.querySelectorAll('[data-quote-scope]')].map(e=>({inputs:e.querySelectorAll('[data-quote-input]').length,html:e.outerHTML.slice(0,180)}))})));throw e});assert.deepEqual(await bar.locator('button').allTextContents(),['Sao chép','Trích dẫn']);const b=await bar.boundingBox();assert(b.x>=0&&b.y>=0&&b.x+b.width<=p.viewportSize().width&&b.y+b.height<=p.viewportSize().height);}
 await p.goto(base+'/?head='+ids.head);const msg=p.locator('.ln-mail-msg[data-quote-at] > div').last();await msg.waitFor();
 const input=p.locator('.ln-mail-panel[aria-label="Nhạc trưởng"] textarea');
 await select(msg);const selected=await p.evaluate(()=>getSelection().toString());await p.keyboard.press('Control+c');assert.equal(await p.evaluate(()=>navigator.clipboard.readText()),selected);
 await bar.getByRole('button',{name:'Sao chép',exact:true}).click();assert.equal(await p.evaluate(()=>navigator.clipboard.readText()),selected);
 await select(msg);await p.keyboard.press('Escape');await bar.waitFor({state:'detached'});
 await select(msg);await p.locator('.ln-mail-thread > header').click();await bar.waitFor({state:'detached'});
 await input.fill('Nháp giữ lại');await select(msg);await bar.getByRole('button',{name:'Trích dẫn',exact:true}).click();assert.match(await input.inputValue(),/^Nháp giữ lại\n\n> Nhạc trưởng kiểm thử - \d\d:\d\d/);
 const first=await input.inputValue();await select(msg);await bar.getByRole('button',{name:'Trích dẫn',exact:true}).click();assert((await input.inputValue()).startsWith(first+'> '));assert.equal(await input.evaluate(e=>e.selectionStart===e.value.length&&document.activeElement===e),true);
 await input.selectText();await bar.waitFor({state:'detached'});
 const report=p.locator('.ln-report-message').first();await select(report.locator('h2'));await bar.getByRole('button',{name:'Trích dẫn',exact:true}).click();assert.match(await input.inputValue(),/Trưởng việc đã lưu trữ/);
 await p.locator('.ln-mail-children button').filter({hasText:'Phiên con kiểm thử'}).click();const childInput=p.locator('.ln-mail-panel[aria-label="Phiên con kiểm thử"] textarea');
 await select(p.locator('.ln-mail-panel[aria-label="Phiên con kiểm thử"] [data-quote-source] > div'));await bar.getByRole('button',{name:'Trích dẫn',exact:true}).click();assert.match(await childInput.inputValue(),/> Phiên con kiểm thử - không có giờ tin/);
 await p.goto(base+'/session/'+ids.child+'?tab=terminal');await select(p.locator('.term-surface').first());await bar.getByRole('button',{name:'Trích dẫn',exact:true}).click();assert.match(await p.locator('textarea[data-composer]').inputValue(),/> Phiên con kiểm thử - không có giờ tin/);
 await p.goto(base+'/chat/'+chat);await select(p.locator('.ch-body').first());await bar.getByRole('button',{name:'Trích dẫn',exact:true}).click();const chatInput=p.locator('.ch-comp textarea');assert.match(await chatInput.inputValue(),new RegExp('> Hộp thoại kiểm thử - '+new Date(at+60000).toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit'})));
 await select(p.locator('.ch-user'));await bar.getByRole('button',{name:'Trích dẫn',exact:true}).focus();await p.keyboard.press('Space');assert.match(await chatInput.inputValue(),/> Câu hỏi gốc/);
 await p.getByRole('button',{name:/Read/}).click();await select(p.locator('.ch-tool pre'));await bar.getByRole('button',{name:'Trích dẫn',exact:true}).click();assert.match(await chatInput.inputValue(),/> Nội dung công cụ/);
 await p.setViewportSize({width:780,height:720});await select(p.locator('.ch-body').first());await p.keyboard.press('Escape');
 await p.locator('.ch-body').first().click({clickCount:3});await bar.waitFor({timeout:3000});await p.keyboard.press('Shift+ArrowLeft');await bar.waitFor();
 await p.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw new Error('blocked')}});await bar.getByRole('button',{name:'Sao chép',exact:true}).click();await bar.getByRole('alert').waitFor();await p.keyboard.press('Escape');await bar.waitFor({state:'detached'});
 await chatInput.dispatchEvent('keydown',{key:'Enter',isComposing:true,bubbles:true});assert.equal(model.writes.length,0);assert.deepEqual(errors,[]);
 fs.writeFileSync('docs/mockups/2026-12-06-trich-dan-interactions.json',JSON.stringify({pass:true,fixtureOnly:true,checks:['two buttons','viewport clamp','native copy','copy button','Esc','outside','exclude input','preserve draft','append quotes','caret below','report source','child recipient','terminal no fabricated time','ChatItem original time','keyboard Space','IME no send','tool output and original time','780px clamp','real mouse selection','keyboard extend selection','clipboard failure feedback'],writes:model.writes,errors},null,2));
 await browser.close();console.log('selection quote: 21 browser checks PASS');
})().catch(e=>{console.error(e);process.exit(1)});
