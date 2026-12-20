import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = mkdtempSync(path.join(os.tmpdir(), 'handoff-'));
process.env.BATON_HOME = tmp;
process.env.BATON_TMUX_SOCKET = `baton-handoff-test-${process.pid}`;
const { Mailbox } = await import('../src/mailbox.ts');
const { handoffHead, recoverHandoff } = await import('../src/headHandoff.ts');
const { readMeta } = await import('../src/sessions.ts');
const { sessionsFile } = await import('../src/paths.ts');
const { createConductor } = await import('../src/conductor.ts');
const { listPlans, writePlan } = await import('../src/plans.ts');
after(() => rmSync(tmp, {recursive:true,force:true}));
test('handoff preserves provenance, mail leases, plan, ownership and rejects takeover/repeat', () => {
 const old='11111111-1111-4111-8111-111111111111', dest='22222222-2222-4222-8222-222222222222', child='33333333-3333-4333-8333-333333333333';
 const meta={agent:'claude',cwd:tmp,prompt:'',createdAt_ms:1};
 writeFileSync(sessionsFile(),JSON.stringify({[dest]:{...meta,openedBy:{agent:'Claude',sessionId:old}},[child]:{...meta,openedBy:{agent:'Claude',sessionId:old}}}));
 const mailbox=new Mailbox();
 const conductor=createConductor({dir:tmp,now:Date.now,screen:()=>null,send:async()=>{},runCheck:async()=>({ok:true,tail:'',seconds:0}),review:async()=>({error:''}),facts:()=>({commits:[],dirty:[],final:''}),plan:()=>null});
 const accept={doneWhen:['Xong'],check:[],evidence:['result.txt'],review:false};
 conductor.watch(old,{sessionId:child,title:'Việc dở',cwd:tmp,agent:'claude',taskId:null,accept,commands:{}});
 conductor.watch(old,{sessionId:dest,title:'Đích có sẵn',cwd:tmp,agent:'claude',taskId:null,accept,commands:{}});
 conductor.list()[0].items[child].round=2;
 conductor.list()[0].outbox.push('Thông báo chưa gửi');
 mailbox.append(old,'huy','Việc chưa đọc'); const lease=mailbox.receive(old,'hook');
 writePlan(old,{title:'Kế hoạch',updatedAt:'',note:'',decisions:[],waves:[]});
 const call=(signed:string,target=dest)=>handoffHead(old,target,{agent:'Claude',sessionId:signed},false,mailbox,conductor);
 assert.throws(()=>call(dest),/403/);

 const saved = mailbox.handoff;
 mailbox.handoff = () => { throw new Error('injected SQL failure'); };
 assert.throws(()=>call(old),/injected SQL failure/);
 assert.equal(readMeta()[child].openedBy?.sessionId,old,'failed commit restores signatures');
 assert.ok(conductor.list()[0].items[dest],'rollback restores original watcher');
 assert.equal(listPlans().find(p=>p.id===old)?.id,old,'failed commit restores plan');
 mailbox.handoff = saved;
 const result=call(old);
 assert.equal(readMeta()[child].openedBy?.sessionId,dest);
 assert.equal(readMeta()[child].originalOpenedBy?.sessionId,old);
 assert.equal(readMeta()[dest].role,'head');
 assert.equal(conductor.list()[0].head,dest);
 assert.equal(conductor.list()[0].items[child].round,2);
 assert.deepEqual(conductor.list()[0].outbox,['Thông báo chưa gửi']);
 assert.equal(conductor.list()[0].items[dest],undefined);
 assert.match(result.brief,/Việc chưa đọc/);
 assert.equal(listPlans().find(p=>p.id===dest && 'plan' in p)?.id,dest);
 assert.equal(mailbox.summary(old).retired,true);
 assert.equal(mailbox.receive(old,'hook').messages.length,0,'old listener cannot consume new mail');
 mailbox.append(old,'huy','Tin gửi qua ID cũ');
 assert.equal(mailbox.destination(old),dest);
 mailbox.ack(old,lease.receipt!);
 assert.equal(mailbox.summary(dest).pending,2);
 assert.equal(mailbox.receive(dest,'listen').messages.length,2);
 assert.throws(()=>call(old),/409/);
 mailbox.close();
});

test('HTTP: outside Claude hands off in one request, with chat child and account policy failure isolation', async () => {
 const { execFileSync } = await import('node:child_process');
 const { mkdirSync } = await import('node:fs');
 // tmux.ts was loaded above: use its socket only if explicitly isolated by the launching command.
 const tmux = await import('../src/tmux.ts');
 assert.notEqual(tmux.SOCKET,'mulmoterminal','run this test with BATON_TMUX_SOCKET=baton-handoff-test-...');
 const { createServer } = await import('../src/server.ts');
 mkdirSync(path.join(tmp,'bin'),{recursive:true});
 writeFileSync(path.join(tmp,'bin','agy'),'#!/bin/sh\nexec cat\n',{mode:0o755});
 process.env.PATH=`${tmp}/bin:${process.env.PATH}`;
 process.env.BATON_AGY_SETTINGS=path.join(tmp,'agy.json');
 const server=createServer().listen(0,'127.0.0.1');
 await new Promise(r=>server.once('listening',r));
 const base=`http://127.0.0.1:${(server.address() as any).port}`;
 const api=async(method:string,url:string,body?:object,board=false)=>{
  const r=await fetch(base+url,{method,headers:{'content-type':'application/json',...(board?{origin:base}:{})},body:body?JSON.stringify(body):undefined});
  return {status:r.status,json:await r.json() as any};
 };
 const old='44444444-4444-4444-8444-444444444444';
 const signed={agent:'Claude',sessionId:old};
 try {
  const child=await api('POST','/api/sessions',{agent:'antigravity',cwd:tmp,openedBy:signed,accept:{doneWhen:['x'],evidence:['result.txt']}});
  assert.equal(child.status,200,JSON.stringify(child));
  const chat=await api('POST','/api/chat/sessions',{agent:'antigravity',cwd:tmp,openedBy:signed});
  assert.equal(chat.status,200);
  await api('POST',`/api/mailbox/${old}/send`,{text:'Tin cần tiếp tục'},true);
  const failed=await api('POST',`/api/head/${old}/handoff`,{openedBy:signed,agent:'antigravity',account:'missing',cwd:tmp});
  assert.notEqual(failed.status,200);
  assert.equal(readMeta()[child.json.sessionId].openedBy?.sessionId,old);
  assert.equal((await api('POST',`/api/head/${old}/handoff`,{openedBy:{agent:'x',sessionId:'wrong'},agent:'antigravity',cwd:tmp})).status,403);
  const r=await api('POST',`/api/head/${old}/handoff`,{openedBy:signed,agent:'antigravity',cwd:tmp});
  assert.equal(r.status,200,JSON.stringify(r));
  for (const route of ['/api/sessions','/api/chat/sessions']) {
    const rejected=await api('POST',route,{agent:'antigravity',cwd:tmp,openedBy:signed});
    assert.equal(rejected.status,409,'retired head cannot sign a new child');
  }
  assert.equal(r.json.briefDelivered,true,JSON.stringify(r));
  const id=r.json.sessionId;
  assert.equal(readMeta()[id].role,'head');
  assert.equal(readMeta()[child.json.sessionId].openedBy?.sessionId,id);
  assert.equal((await api('GET',`/api/chat/sessions/${chat.json.sessionId}`)).json.openedBy.sessionId,id);
  assert.equal((await api('GET',`/api/mailbox/${id}`)).json.pending,1);
  const boards=(await api('GET','/api/conductor')).json.boards;
  assert.ok(boards.some((b:any)=>b.head===id && b.items[child.json.sessionId]));
  assert.ok(!boards.some((b:any)=>b.head===old));
  assert.equal((await api('POST',`/api/head/${old}/handoff`,{openedBy:signed,sessionId:id})).status,409);
  await api('POST',`/api/mailbox/${old}/send`,{text:'Tin gửi sau bàn giao'},true);
  assert.equal((await api('GET',`/api/mailbox/${id}`)).json.pending,2);
  assert.equal((await api('POST',`/api/mailbox/${old}/receive`,{via:'hook'})).json.messages.length,0);
  // A second group may choose its own existing chat head, but cannot seize another head.
  const second='55555555-5555-4555-8555-555555555555';
  const sig2={agent:'Claude',sessionId:second};
  const nextChild=await api('POST','/api/sessions',{agent:'antigravity',cwd:tmp,openedBy:sig2});
  assert.equal(nextChild.status,200);
  assert.equal((await api('POST',`/api/head/${second}/handoff`,{openedBy:sig2,sessionId:id})).status,403);
  const existing=await api('POST','/api/chat/sessions',{agent:'antigravity',cwd:tmp,openedBy:sig2,accept:{doneWhen:['x'],evidence:['result.txt']}});
  assert.equal(existing.status,200);
  const toChat=await api('POST',`/api/head/${second}/handoff`,{openedBy:sig2,sessionId:existing.json.sessionId});
  assert.equal(toChat.status,200,JSON.stringify(toChat));
  assert.equal((await api('GET',`/api/chat/sessions/${existing.json.sessionId}`)).json.role,'head');
  assert.ok(!(await api('GET','/api/conductor')).json.boards.find((b:any)=>b.head===existing.json.sessionId).items[existing.json.sessionId]);
  assert.equal(readMeta()[nextChild.json.sessionId].openedBy?.sessionId,existing.json.sessionId);
  // Huy's explicit board action can choose a head opened by someone else.
  const third='66666666-6666-4666-8666-666666666666';
  const sig3={agent:'Claude',sessionId:third};
  await api('POST','/api/sessions',{agent:'antigravity',cwd:tmp,openedBy:sig3});
  const foreign=await api('POST','/api/sessions',{role:'head',agent:'antigravity',cwd:tmp,openedBy:{agent:'Other',sessionId:'other'}});
  const boardHandoff=await api('POST',`/api/head/${third}/handoff`,{sessionId:foreign.json.sessionId},true);
  assert.equal(boardHandoff.status,200,JSON.stringify(boardHandoff));
  const empty='77777777-7777-4777-8777-777777777777';
  const emptyTransfer=await api('POST',`/api/head/${empty}/handoff`,{openedBy:{agent:'Claude',sessionId:empty},agent:'antigravity',cwd:tmp,note:'Việc chưa ghi thành kế hoạch'});
  assert.equal(emptyTransfer.status,200,JSON.stringify(emptyTransfer));
  assert.match(emptyTransfer.json.brief,/Việc chưa ghi thành kế hoạch/);
  // A direct send overlaps transfer: delivery to the old terminal must not acknowledge new mail.
  const activeHead=await api('POST','/api/sessions',{role:'head',agent:'antigravity',cwd:tmp,openedBy:{agent:'Agy',sessionId:id}});
  assert.equal(activeHead.status,200);
  const activeId=activeHead.json.sessionId;
  const sending=api('POST',`/api/mailbox/${activeId}/send`,{text:'Tin đến đúng lúc bàn giao',terminal:true},true);
  await new Promise(r=>setTimeout(r,30));
  const concurrentTransfer=await api('POST',`/api/head/${activeId}/handoff`,{openedBy:{agent:'Agy',sessionId:activeId},agent:'antigravity'});
  assert.equal(concurrentTransfer.status,200,JSON.stringify(concurrentTransfer));
  assert.equal((await sending).status,200);
  assert.equal((await api('GET',`/api/mailbox/${concurrentTransfer.json.sessionId}`)).json.pending,1);
 } finally {
  const chats=(await api('GET','/api/chat/sessions')).json.sessions;
  for (const chat of chats) await api('DELETE',`/api/chat/sessions/${chat.id}`);
  await new Promise<void>(r=>server.close(()=>r()));
  try { execFileSync('tmux',['-L',tmux.SOCKET,'kill-server'],{stdio:'ignore'}); } catch {}
 }
});

test('restart rolls back uncommitted journal but retains committed transfer', () => {
 const file=path.join(tmp,'proof.json'), journal=path.join(tmp,'head-handoff.pending.json');
 const mailbox=new Mailbox();
 const from='restart-old',to='restart-new';
 writeFileSync(file,'new');
 writeFileSync(journal,JSON.stringify({from,to,files:[[file,Buffer.from('old').toString('base64')]]}));
 recoverHandoff(mailbox);
 assert.equal(readFileSync(file,'utf8'),'old');
 mailbox.handoff(from,to);
 writeFileSync(file,'committed');
 writeFileSync(journal,JSON.stringify({from,to,files:[[file,Buffer.from('old').toString('base64')]]}));
 recoverHandoff(mailbox);
 assert.equal(readFileSync(file,'utf8'),'committed');
 mailbox.close();
});
