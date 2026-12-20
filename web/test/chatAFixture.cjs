// Runs only the built web client. All session, upload and report data lives in this process.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const dist = path.resolve(__dirname, '../dist');
const port = 54917;
const id = n => String(n).padStart(8, '0') + '-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const [head, child, chat, old] = [1, 2, 3, 4].map(id);
const now = Date.now();
const session = (id, title, extra) => ({ id, title, agent:'codex', accountId:null, cwd:'/fixture/Baton', state:'idle', live:true, attention:null, tail:['Kiểm gửi ảnh từ hộp thoại.'], idleSeconds:20, createdAt_ms:now-120000, activityAt_ms:now-1000, ...extra });
const sessions = [session(head, 'Điều phối Baton', {role:'head'}),session(child, 'Kiểm gửi ảnh', {openedBy:{agent:'Codex',sessionId:head,name:'Điều phối Baton'}})];
function board(source, ok) {
  const item = {sessionId:child, title:ok?'Gửi ảnh riêng':'Kiểm phím Enter', taskId:null, status:ok?'passed':'needs_huy', round:1, note:'', accept:{doneWhen:['Kiểm kết quả']}, checks:[], evidence:[{file:'ket-qua.png',ok}],verdict:{pass:true,criteria:[],notVerified:[]},dirty:[]};
  return {head:source, ownerHead:head,state:'ready',updatedAt_ms:now,items:{[child]:item}};
}
let state, boards, messages, writes, uploads;
function reset() {
  state='waiting'; boards=[board(head,true),board(old,false)]; writes=[]; uploads=new Map();
  messages=[{id:1,at:now-15000,author:'head',text:'Kiểm gửi ảnh từ hộp thoại.',deliveredAt:now}];
}
reset();
const meta = () => ({id:chat,agent:'codex',cwd:'/fixture/Baton',model:'Codex',account:null,mode:'default',title:'Kiểm hộp thoại',role:'head',state,createdAt:now-100000,updatedAt:now-10000});
const mime = {'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.woff2':'font/woff2','.gif':'image/gif','.html':'text/html'};
const server = http.createServer(async (req,res) => {
  const u=new URL(req.url,'http://127.0.0.1:'+port), k=u.pathname, m=req.method;
  function json(data,status=200) {res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));}
  if(k==='/fixture/reset' && m==='POST') {reset();return json({ok:true});}
  if(k==='/fixture/state') return json({state,boards,messages,writes});
  if(!k.startsWith('/api/')) {
    if(m!=='GET') return json({},405);
    let file=path.resolve(dist,'.'+decodeURIComponent(k));
    if(file!==dist && !file.startsWith(dist+path.sep)) return json({},403);
    if(!path.extname(file)) file=path.join(dist,'index.html');
    if(!fs.existsSync(file)) return json({},404);
    res.setHeader('Content-Type',mime[path.extname(file)]||'application/octet-stream');
    if(file===path.join(dist,'index.html') && ['light','dark'].includes(u.searchParams.get('theme'))) {
      return res.end(fs.readFileSync(file,'utf8').replace('<head>','<head><script>localStorage.setItem("baton.theme",'+JSON.stringify(u.searchParams.get('theme'))+')</script>'));
    }
    return fs.createReadStream(file).pipe(res);
  }
  if(m!=='GET') {
    const parts=[];for await(const c of req) parts.push(c);
    const bytes=Buffer.concat(parts);
    if(k==='/api/uploads') {const name=randomUUID()+'.png';uploads.set(name,bytes);writes.push({path:k,name});return json({name,bytes:bytes.length,path:'/fixture/uploads/'+name});}
    const body=JSON.parse(bytes.toString()||'{}'); writes.push({path:k,body});
    if(k==='/api/conductor/'+old+'/decision' && body.action==='skip') {boards[1].state='skipped'; return json({ok:true});}
    if(k==='/api/conductor/'+head+'/decision' && body.accept===true) {boards[0].state='accepted';return json({ok:true});}
    if(k==='/api/mailbox/'+head+'/send') {
      const suffix=body.images?.length?'\n\nẢnh đính kèm (đọc bằng đường dẫn):\n'+body.images.map(n=>'[ảnh] /fixture/uploads/'+n).join('\n'):'';
      messages.push({id:messages.length+1,at:Date.now(),author:'huy',text:body.text+suffix,deliveredAt:Date.now()});return json({ok:true});
    }
    if(k==='/api/terminal/'+child+'/reply') return json({ok:true});
    if(k==='/api/chat/sessions/'+chat+'/terminal') return json({sessionId:child});
    if(k==='/api/chat/sessions/'+chat+'/permission'||k==='/api/chat/sessions/'+chat+'/interrupt') {state='idle';return json({ok:true});}
    return json({error:'Unexpected fixture write'},400);
  }
  if(k==='/api/auth/status') return json({needsLogin:false,passwordSet:false});
  if(k==='/api/sessions/active') return json({sessions:u.searchParams.has('archived')?[]:sessions,archivedCount:0});
  if(k==='/api/tmux/sessions') return json({sessions:sessions.map(s=>({key:s.id,cwd:s.cwd,agent:s.agent,idleSeconds:20}))});
  if(k==='/api/chat/sessions') return json({sessions:[meta()]});
  if(k==='/api/chat/sessions/'+chat) return json({...meta(),events:[{t:'init',model:'Codex'},{t:'user',text:'Kiểm giúp tôi thao tác gửi ảnh.'},{t:'text',text:'Tôi đang kiểm thao tác đính kèm.'},...(state==='waiting'?[{t:'permission',reqId:'sample',tool:'Read',input:{file_path:'ket-qua.png'},toolUseId:null}]:[])].map((v,i)=>({...v,seq:i+1,at:now-12000+i*1000}))});
  if(k.endsWith('/events')||k.includes('/stream')) {res.writeHead(200,{'Content-Type':'text/event-stream'});return res.end(': fixture\n\n');}
  if(k.startsWith('/api/uploads/')) {const bytes=uploads.get(k.split('/').pop());if(!bytes)return json({},404);res.writeHead(200,{'Content-Type':'image/png'});return res.end(bytes);}
  if(k==='/api/conductor') return json({boards});
  if(k.startsWith('/api/mailbox/')) return json({presence:'listen',name:k.endsWith(head)?'Điều phối Baton':null,preview:'Kiểm gửi ảnh từ hộp thoại.',pending:0,mascot:'codex',messages:k.endsWith(head)?messages:[]});
  if(k==='/api/baton/status') return json({agents:[{agent:'codex',key:'codex',label:'Codex',loginState:'ok',standby:false,threshold:100,usedPercent:30,fiveHour:20,sevenDay:30,verdict:{ok:true},resetAt:new Date(now+86400000).toISOString(),resetSource:'measured'}],autoArchiveIdleMinutes:30});
  if(k==='/api/grid-layout') return json({layout:{cells:[]}});
  if(k==='/api/transcript/view') return json({view:{status:'none'},older:null});
  if(k.endsWith('/screen')) return json({screen:'Kiểm gửi ảnh từ hộp thoại.'});
  if(k==='/api/plans') return json({plans:[]});
  if(k==='/api/sessions/order') return json({order:[]});
  if(k==='/api/sessions/unplaced') return json({sessions:[]});
  return json({});
});
server.listen(port,'127.0.0.1',()=>console.log('Chat A fixture listening on',port));
