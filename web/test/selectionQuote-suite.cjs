const fs=require('node:fs');const {chromium}=require('/home/dev/projects/Prompting/node_modules/playwright-core');const {installFixture,ids}=require('./reportFixture.cjs');
(async()=>{
 const b=await chromium.launch({executablePath:'/home/dev/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell'});
 const {runSuite,GROUPS}=await import('/home/dev/agent-notes/skills/skill-k/interaction/check-interaction.mjs');
 const msg='.ln-mail-msg[data-quote-at]:not(.ln-report-message) > div',input='.ln-mail-panel[aria-label="Nhạc trưởng"] textarea',quote='.ln-selection-quote button:nth-child(2)',copy='.ln-selection-quote button:first-child';
 const reasons={history:'Trích dẫn chỉ sửa nháp, không đổi URL hay điều hướng.',zoom:'Không có ảnh/canvas mới.',pan:'Vùng văn bản, không có camera.',shortcuts:'Esc và chọn bằng phím kiểm riêng trong selectionQuote-browser.cjs.',breadcrumbs:'Không thêm phân cấp.',touch:'Phạm vi desktop theo mockup duyệt.', 'context-menu':'Không thay menu chuột phải gốc.',dedupe:'Không gửi qua thanh; đã đối chiếu zero writes trong browser test.',states:'Không tải/gọi API mới; clipboard error được báo ngay trong thanh.',restore:'Dùng draft có sẵn, giữ nháp và nối quote đã kiểm riêng.',attachments:'Không đổi file/ảnh.', 'input-ime':'IME và không tự gửi đã kiểm riêng với isComposing.', 'touch-advanced':'Không yêu cầu iOS.', 'reduced-motion':'Thanh xuất hiện ngay, không thêm animation.'};
 const groups=Object.fromEntries(GROUPS.map(g=>[g,{na:reasons[g]||'Kiểm cụ thể bên dưới'}]));
 groups.selection={cases:[{name:'Chọn chữ thật và clipboard nguyên văn',steps:[{action:'selection',selector:msg,text:'Tin kiểm thử'}]}]};
 groups.activate={cases:['Enter','Space'].map(key=>({name:key+' chèn vào nháp',setup:[{action:'selection',selector:msg}],steps:[{action:'activate',selector:quote,key,probe:{selector:input,property:'value'}}]}))};
 groups.hover={cases:[{name:'Nút sao chép có hover',setup:[{action:'selection',selector:msg}],steps:[{action:'hover',selector:copy,probe:{selector:copy,css:'background-color'}}]}]};
 groups.focus={cases:[{name:'Composer giữ thứ tự bàn phím',setup:[{action:'fill',selector:input,value:'Nháp'}],steps:[{action:'focus',start:input,order:['.ln-mail-panel[aria-label="Nhạc trưởng"] button[type="submit"]']}]}]};
 groups.scroll={cases:[{name:'Cuộn lịch sử riêng',steps:[{action:'scroll',selector:'.ln-mail-panel[aria-label="Nhạc trưởng"] .ln-mail-log',dy:250}]}]};
 groups.narrow={cases:[{name:'780px giữ khung hội thoại trong viewport',steps:[{action:'narrow',controls:['.ln-mail-thread > header']}]}]};
 const browser={newContext:async opts=>{const c=await b.newContext({...opts,permissions:['clipboard-read','clipboard-write']});await installFixture(c);return c}};
 const report=await runSuite('http://127.0.0.1:53464/?head='+ids.head,{type:'chat',ready:input,settleMs:600,groups},{browser});fs.writeFileSync('docs/mockups/2026-12-06-trich-dan-suite.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));await b.close();if(!report.ok)process.exit(1);
})().catch(e=>{console.error(e);process.exit(1)});
