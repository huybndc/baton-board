// Exercise the production bundle in a headless viewport. No desktop, mouse or keyboard driver.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {chromium} = require('/home/dev/projects/Prompting/node_modules/playwright-core');
const origin='http://127.0.0.1:54917';
const output=process.argv[2];
if(!output) throw Error('Provide an output directory for viewport evidence');
fs.mkdirSync(output,{recursive:true});
const id=n=>String(n).padStart(8,'0')+'-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const [head,child,chat,old]=[1,2,3,4].map(id);
const overview='/?head='+head;
const reset=()=>fetch(origin+'/fixture/reset',{method:'POST'});
const fixture=()=>fetch(origin+'/fixture/state').then(r=>r.json());
const button=(within,name)=>within.getByRole('button',{name,exact:true});
async function invoke(locator,action='onClick') {
  await locator.waitFor({state:'visible'});
  assert(await locator.isEnabled());
  await locator.evaluate((el,key)=>{
    const props=el[Object.keys(el).find(k=>k.startsWith('__reactProps$'))];
    if(!props?.[key]) throw Error('Missing component action '+key);
    props[key]({target:el,currentTarget:el,preventDefault(){},stopPropagation(){}});
  },action);
}
async function input(locator,value) {
  await locator.evaluate((el,s)=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,s);
    el.setSelectionRange(s.length,s.length);
    el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:s}));
  },value);
}
async function attach(page,textarea,paste) {
  const sample=(await page.locator('.ln-mail-thread > header').screenshot({animations:'disabled'})).toString('base64');
  const file={name:'Bản kiểm tra.png',mimeType:'image/png',buffer:Buffer.from(sample,'base64')};
  if(paste) await textarea.evaluate((el,base64)=>{
    const dt=new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],'ảnh dán.png',{type:'image/png'}));
    el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));
  },sample);
  else await page.locator('.ln-compose-images input[type=file]').setInputFiles(file);
  await button(page,'Bỏ ảnh').waitFor();
}
async function run(browser,theme) {
  await reset();
  const ctx=await browser.newContext({viewport:{width:1280,height:720},colorScheme:theme,serviceWorkers:'block'});
  const page=await ctx.newPage();
  page.setDefaultTimeout(6000);
  const errors=[],shots=[],checks=[];
  page.on('pageerror',e=>errors.push(e.message));
  await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await ctx.routeWebSocket('**/*',s=>s.close());
  const snap=async label=>{
    const name='laptop-21-App Chat A, '+label+' - '+(theme==='light'?'Sáng':'Tối')+'.png';
    assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:path.join(output,name),fullPage:false,animations:'disabled'});
    shots.push({name,url:page.url()});
  };
  try {
    await page.goto(origin+overview);
    const thread=page.locator('.ln-mail-thread'), composer=thread.getByRole('textbox',{name:'Nhắn phiên này'});
    const report=id=>page.locator('[data-report-id="'+id+'"]'), good=report(head),bad=report(old);
    await composer.waitFor();await good.waitFor();await snap('Tổng quan');
    assert.equal(await thread.locator('[data-report-id]').count(),0);
    assert.equal(await good.locator('.ln-report-row').getAttribute('aria-expanded'),'false');
    await invoke(good.locator('.ln-report-row'));assert(await button(good,'Nhận').isEnabled());
    await invoke(bad.locator('.ln-report-row'));assert(await button(bad,'Nhận').isDisabled());
    assert.equal(await good.locator('table').count(),0);await snap('Báo cáo thiếu');
    await invoke(button(bad,'Đóng'));assert.equal((await fixture()).writes.length,0);
    await invoke(bad.locator('.ln-report-row'));await invoke(button(bad,'Trả lại'));
    assert(await button(bad,'Gửi trả lại').isDisabled());await input(bad.locator('textarea'),'Bổ sung ảnh');
    assert(await button(bad,'Gửi trả lại').isEnabled());await invoke(button(bad,'Trả lời'));
    await page.waitForFunction(()=>document.querySelector('.ln-compose-images textarea')?.value.includes('Kiểm phím Enter'));
    await invoke(thread.getByRole('button',{name:/Kiểm lại bằng chứng cho/}));
    assert.match(await composer.inputValue(),/Kiểm phím Enter/);
    checks.push('Đúng báo cáo, gợi ý, điều kiện Nhận/Trả lại, mỗi lần một bảng, Đóng không ghi quyết định');
    if(await bad.locator('.ln-report-row').getAttribute('aria-expanded')!=='true') await invoke(bad.locator('.ln-report-row'));
    await invoke(button(bad,'Bỏ qua'));await bad.waitFor({state:'hidden'});
    await invoke(page.getByRole('button',{name:/Lịch sử báo cáo/}));await bad.waitFor();
    assert.equal(await bad.getAttribute('data-report-state'),'skipped');assert.equal(await good.getAttribute('data-report-state'),'ready');
    await invoke(good.locator('.ln-report-row'));await invoke(button(good,'Nhận'));
    await page.locator('[data-report-state="accepted"]').waitFor();
    assert.equal(await bad.getAttribute('data-report-state'),'skipped');
    checks.push('Bỏ qua riêng dòng thiếu, lịch sử vẫn ghi bỏ qua sau khi nhận dòng đủ');
    await input(composer, Array(12).fill('Kiểm chiều cao').join('\n'));
    const height = await composer.evaluate(el => el.clientHeight);
    assert(height >= await composer.evaluate(el => 6 * parseFloat(getComputedStyle(el).lineHeight)));
    await input(composer,'- ');assert.equal(await composer.inputValue(),'• ');
    await input(composer,'• Ảnh giao diện');await attach(page,composer,false);
    await invoke(thread.locator('.ch-atimg'));await invoke(button(page,'Phóng to'));await invoke(button(page,'Vừa khung'));await invoke(button(page.getByRole('dialog'),'Đóng'));
    await invoke(button(thread,'Vẽ'));await button(page,'Hoàn tác').waitFor();await snap('Vẽ ảnh');await invoke(button(page,'Huỷ'));await invoke(button(page.getByRole('dialog'),'Đóng'));
    await invoke(button(thread,'Bỏ ảnh'));await button(thread,'Bỏ ảnh').waitFor({state:'hidden'});
    await attach(page,composer,true);await snap('Ảnh và danh sách');
    const newHead=page.locator('.ln-mail-preview').filter({hasText:'Kiểm hộp thoại'});
    await invoke(newHead);await page.waitForFunction(()=>document.querySelector('.ln-compose-images textarea')?.value==='');
    assert.equal(await button(thread,'Bỏ ảnh').count(),0);
    await invoke(page.locator('.ln-mail-preview').filter({hasText:'Điều phối Baton'}));
    await button(thread,'Bỏ ảnh').waitFor();assert.equal(await composer.inputValue(),'• Ảnh giao diện');
    await invoke(button(thread,'Terminal'));await page.getByTestId('linear-terminal-full').waitFor();assert.equal(new URL(page.url()).pathname,'/session/'+head);
    await snap('Terminal');await page.goBack();await composer.waitFor();assert.equal(await composer.inputValue(),'• Ảnh giao diện');await button(thread,'Bỏ ảnh').waitFor();
    await invoke(button(thread,'Chi tiết phiên'));await page.waitForURL('**/session/'+head+'?tab=chat');await page.goBack();await composer.waitFor();
    assert.equal(await composer.inputValue(),'• Ảnh giao diện');
    const submit=async()=>{
      await composer.evaluate(el=>el.form.requestSubmit());
      await page.waitForFunction(()=>document.querySelector('.ln-compose-images textarea')?.value===''&&!document.querySelector('.ln-compose-images .ch-at'));
    };
    await submit();await attach(page,composer,true);await submit();
    const sent=(await fixture()).writes.filter(x=>x.path==='/api/mailbox/'+head+'/send');
    assert.deepEqual(sent.map(x=>[x.body.text,x.body.images.length]),[['• Ảnh giao diện',1],['',1]]);
    checks.push('Chọn/dán/bỏ, xem lớn và vẽ, ảnh riêng/kèm chữ, đúng người nhận, đúng tab, Back giữ ảnh và chữ');
    const childButton=thread.locator('.ln-mail-children button').filter({hasText:'Kiểm gửi ảnh'}).first();
    await invoke(childButton,'onContextMenu');await page.getByRole('menuitem',{name:'Mở tab xem nhanh'}).waitFor();
    await snap('Menu phiên con');
    await invoke(page.getByRole('menuitem',{name:'Mở tab xem nhanh'}));
    const quick=thread.getByRole('tab',{name:'Kiểm gửi ảnh',exact:true});
    const preview = page.getByRole('tabpanel', {name:'Kiểm gửi ảnh'});
    const childInput = preview.getByRole('textbox');
    await input(childInput,Array(12).fill('Kiểm chiều cao').join('\n'));
    assert.equal(await childInput.evaluate(el => el.clientHeight),height);
    await input(childInput,'');
    await attach(page,childInput,true);
    await childInput.evaluate(el=>el.form.requestSubmit());
    await preview.locator('.ch-at').waitFor({state:'hidden'});
    const childSend=(await fixture()).writes.find(w=>w.path==='/api/terminal/'+child+'/reply');
    assert.equal(childSend.body.text,'');
    assert.equal(childSend.body.messageOnly,true);
    assert.equal(childSend.body.images.length,1);
    assert.match(childSend.body.images[0],/\.png$/);
    await invoke(quick.locator('..'),'onContextMenu');await page.getByRole('menuitem',{name:'Đóng tab',exact:true}).waitFor();
    await invoke(page.getByRole('menuitem',{name:'Đóng tab',exact:true}));
    checks.push('Menu phiên con và menu tab sau tích hợp main');
    for(const action of ['Cho phép','Từ chối','Dừng']) {
      await reset();await page.goto(origin+'/chat/'+chat);
      await button(page,'Cho phép').waitFor();assert(await button(page,'Từ chối').isEnabled()&&await button(page,'Dừng').isEnabled());
      assert(await button(page,'Mở bằng Terminal').isEnabled());
      if(action==='Cho phép') await snap('Hộp thoại chờ quyền');
      await invoke(button(page,action));
      await page.waitForFunction(async()=> (await (await fetch('/fixture/state')).json()).writes.length>0);
      const write=(await fixture()).writes[0];
      if(action==='Dừng')assert(write.path.endsWith('/interrupt'));
      else assert.deepEqual(write.body,{reqId:'sample',allow:action==='Cho phép'});
    }
    await page.reload();await button(page,'Gửi').waitFor();assert.equal(await button(page,'Dừng').count(),0);
    await snap('Hộp thoại xong lượt');await invoke(button(page,'Mở bằng Terminal'));
    await page.getByTestId('linear-terminal-full').waitFor();assert.equal(new URL(page.url()).pathname,'/session/'+child);
    checks.push('Hộp thoại giữ Cho phép/Từ chối/Dừng, Mở bằng Terminal cả lúc chờ và khi xong');
    assert.deepEqual(errors,[]);return {theme,checks,shots,errors};
  } finally {await ctx.close();}
}
(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||chromium.executablePath()});
  try {
    const results=[];for(const theme of ['light','dark']) results.push(await run(browser,theme));
    fs.writeFileSync(path.join(output,'browser.json'),JSON.stringify(results,null,2)+'\n');console.log(results.map(x=>[x.theme,x.checks.length,x.shots.length]));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
