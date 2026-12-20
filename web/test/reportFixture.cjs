// API fixtures are only for isolated browser tests; never used for UI Lab screenshots.
const ids={head:'11111111-1111-4111-8111-111111111111',child:'22222222-2222-4222-8222-222222222222',old:'33333333-3333-4333-8333-333333333333',middle:'44444444-4444-4444-8444-444444444444',other:'55555555-5555-4555-8555-555555555555'};
const uuid=n=>`${String(n).padStart(8,'0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
exports.ids=ids;
exports.installFixture=async(context)=>{
 const writes=[],unexpected=[];let failDecision=false;
 const now=Date.now();
 const row=(id,title,extra={})=>({id,title,agent:'claude',accountId:null,cwd:'/fixture/Baton',state:'idle',live:true,attention:null,tail:['Fixture terminal'],idleSeconds:10,createdAt_ms:now-100000,activityAt_ms:now-1000,openedBy:{agent:'Claude',sessionId:ids.head,name:'Nhạc trưởng kiểm thử'},...extra});
 const sessions=[row(ids.head,'Nhạc trưởng kiểm thử',{role:'head',openedBy:{agent:'Claude',sessionId:ids.old}}),row(ids.child,'Phiên con kiểm thử'),...Array.from({length:10},(_,i)=>row(uuid(100+i),'Việc kiểm thử '+(i+1)))];
 sessions.push(row(ids.other,'Nhạc trưởng độc lập',{role:'head'}));
 const item=(id,good=true,missing=false)=>({sessionId:id,title:good?'Kết quả đạt':'Cần bổ sung bằng chứng',taskId:null,status:good?'passed':'needs_huy',round:1,note:'',accept:{doneWhen:['Đúng yêu cầu']},checks:[],evidence:[{file:'docs/proof.md',ok:!missing}],verdict:{pass:true,criteria:[],notVerified:[]},dirty:[]});
 const boards=Array.from({length:7},(_,i)=>({head:i===0?ids.old:uuid(200+i),ownerHead:ids.head,state:i<4?'ready':'accepted',updatedAt_ms:now-50000+i*1000,items:{[uuid(300+i)]:item(uuid(300+i),i!==1,i===1)}}));
 boards.push({head:uuid(250),ownerHead:ids.other,state:'ready',updatedAt_ms:now,items:{[uuid(350)]:item(uuid(350))}});
 const otherMessages=[];
 const messages=Array.from({length:16},(_,i)=>({id:i+1,author:i%2?'head':'huy',text:'Tin kiểm thử '+(i+1),at:now-30000+i*500,deliveredAt:now}));
 const box=id=>({presence:[ids.head,ids.other].includes(id)?'listen':'offline',preview:id===ids.head?'Tin kiểm thử': '',pending:0,mascot:id===ids.head?'claude':null,name:id===ids.head?'Nhạc trưởng kiểm thử':id===ids.other?'Nhạc trưởng độc lập':null,retired:id===ids.old||id===ids.middle,handedOffTo:id===ids.old?ids.middle:id===ids.middle?ids.head:null,...(id===ids.head?{messages}:{messages:id===ids.other?otherMessages:[]})});
 const quota={agent:'claude',key:'claude',accountId:null,label:'Claude',loginState:'ok',usedPercent:30,fiveHour:20,sevenDay:30,source:'measured',verdict:{ok:true},threshold:100,standby:false,resetAt:new Date(now+4*86400000).toISOString(),resetSource:'measured',fiveHourResetsAt_sec:Math.floor(now/1000)+3600,sevenDayResetsAt_sec:Math.floor(now/1000)+86400};
 await context.route('**/api/**',async route=>{
  const req=route.request(),u=new URL(req.url()),p=u.pathname;
  const ok=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(req.method()!=='GET'){
   const body=req.postDataJSON();writes.push({path:p,body});
   if(p.match(/^\/api\/conductor\/[^/]+\/decision$/)){
    if(failDecision){failDecision=false;return ok({error:'Báo cáo vừa đổi. Thử lại.'},409)}
    const b=boards.find(b=>b.head===p.split('/')[3]);if(!b||b.state!=='ready')return ok({error:'Không còn báo cáo chờ'},409);
    if(!body.accept&&!body.note?.trim())return ok({error:'Thiếu lý do'},400);
    b.state=body.accept?'accepted':'returned';b.updatedAt_ms=Date.now();return ok({ok:true});
   }
   if([`/api/mailbox/${ids.head}/send`,`/api/mailbox/${ids.other}/send`].includes(p)){(p.includes(ids.head)?messages:otherMessages).push({id:messages.length+1,author:'huy',text:body.text,at:Date.now(),deliveredAt:Date.now()});return ok({ok:true})}
   unexpected.push(req.method()+' '+p);return ok({error:'Unexpected fixture write'},500);
  }
  if(p==='/api/auth/status')return ok({needsLogin:false,passwordSet:false});
  if(p==='/api/rate-limits')return ok({});
  if(p==='/api/tmux/sessions')return ok({sessions:sessions.map(s=>({key:s.id,cwd:s.cwd,agent:s.agent,idleSeconds:10}))});
  if(p==='/api/sessions/active')return ok({sessions:u.searchParams.has('archived')?[row(ids.old,'Trưởng việc đã lưu trữ')]:sessions,archivedCount:0});
  if(p==='/api/chat/sessions')return ok({sessions:[]});
  if(p.match(/^\/api\/session\/[^/]+$/))return ok({lastPrompt:sessions.find(s=>s.id===p.split('/')[3])?.title??'Fixture'});
  if(p==='/api/sessions/order')return ok({order:[]});
  if(p==='/api/sessions/unplaced')return ok({sessions:[]});
  if(p==='/api/grid-layout')return ok({layout:{cells:[]}});
  if(p==='/api/baton/status')return ok({agents:[quota],autoArchiveIdleMinutes:30});
  if(p==='/api/plans')return ok({plans:[]});
  if(p==='/api/conductor')return ok({boards});
  if(p.match(/^\/api\/mailbox\/[^/]+$/))return ok(box(p.split('/')[3]));
  if(p==='/api/activity')return ok({});
  if(p==='/api/transcript/view')return ok({view:{status:'none'},older:null});
  if(p.match(/^\/api\/terminal\/[^/]+\/screen$/))return ok({screen:'Fixture terminal'});
  if(p.match(/^\/api\/session\/[^/]+\/usage$/))return ok({sessionId:p.split('/')[3],input:0,output:0,total:0,calls:0});
  if(p==='/api/build-info')return ok({});
  unexpected.push('GET '+p);return ok({error:'Unexpected fixture read'},500);
 });
 return {ids,boards,messages,writes,unexpected,failNextDecision(){failDecision=true}};
};
