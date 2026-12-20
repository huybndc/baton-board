// Real core data only; no API fixture, no send.
const fs=require('node:fs'),assert=require('node:assert/strict');
const {chromium}=require('/home/dev/projects/Prompting/node_modules/playwright-core');
const base='http://127.0.0.1:53464',out='/home/dev/Desktop/UI Lab/Baton/Trích dẫn vùng chọn (6-12)';
(async()=>{
 const b=await chromium.launch({executablePath:'/home/dev/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'}),p=await b.newPage({viewport:{width:1280,height:720}}),writes=[],errors=[],shots=[];
 p.on('request',r=>{if(r.url().includes('/api/')&&!['GET','HEAD'].includes(r.method()))writes.push(r.url())});p.on('pageerror',e=>errors.push(e.message));
 const snap=await(await p.request.get(base+'/api/sessions/active?detail=1')).json(),head=snap.sessions.find(s=>s.role==='head'&&/Baton/.test(s.title));assert(head);
 const bar=p.getByRole('toolbar',{name:'Vùng chọn'});
 const select=async loc=>{await loc.scrollIntoViewIfNeeded();await p.waitForTimeout(600);await loc.evaluate(e=>{const s=getSelection(),r=document.createRange();s.removeAllRanges();r.selectNodeContents(e);s.addRange(r)});await bar.locator('button').first().waitFor()};
 const shot=async name=>{const file=out+'/'+name;await p.screenshot({path:file});shots.push(file)};
 await p.goto(base+'/?head='+head.id);await p.locator('.ln-mail-thread').waitFor();
 const mail=p.locator('.ln-mail-msg[data-quote-at] > div').last();await select(mail);await shot('laptop-09-App thật - Trích dẫn nhạc trưởng.png');
 await bar.getByRole('button',{name:'Trích dẫn',exact:true}).click();await select(mail);await bar.getByRole('button',{name:'Trích dẫn',exact:true}).click();await shot('laptop-10-App thật - Nối trích dẫn.png');
 const boards=await(await p.request.get(base+'/api/conductor')).json();const reportHead=boards.boards.find(b=>Object.keys(b.items??{}).length&&snap.sessions.some(s=>s.id===(b.ownerHead??b.head)));if(reportHead){await p.goto(base+'/?head='+(reportHead.ownerHead??reportHead.head));await p.locator('.ln-mail-thread').waitFor();}
 const report=p.locator('.ln-report-message h2').last();if(await report.count()){await select(report);await shot('laptop-11-App thật - Trích dẫn báo cáo.png');await bar.getByRole('button',{name:'Trích dẫn',exact:true}).click();}
 await p.goto(base+'/session/6680d314-baff-4709-ab45-7e3d5b59f132?tab=terminal');await select(p.locator('.term-surface').first());await shot('laptop-12-App thật - Trích dẫn terminal.png');await bar.getByRole('button',{name:'Trích dẫn',exact:true}).click();await shot('laptop-13-App thật - Nháp terminal không có giờ tin.png');
 const chats=await(await p.request.get(base+'/api/chat/sessions')).json();const chat=chats.sessions[0];if(chat){await p.goto(base+'/chat/'+chat.id);await select(p.locator('.ch-body').first());await shot('laptop-14-App thật - Trích dẫn hộp thoại.png');await bar.getByRole('button',{name:'Trích dẫn',exact:true}).click();await shot('laptop-15-App thật - Nháp hộp thoại.png');}
 assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);fs.writeFileSync('docs/mockups/2026-12-06-trich-dan-app.json',JSON.stringify({head:head.id,chat:chat?.id??null,shots,writes,errors,realCoreOnly:true},null,2));console.log(JSON.stringify({shots:shots.length,chat:!!chat,writes,errors}));await b.close();
})().catch(e=>{console.error(e);process.exit(1)});
