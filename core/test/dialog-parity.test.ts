import { strict as assert } from "node:assert";
import { after, test } from "node:test";
import { execFileSync, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = mkdtempSync(path.join(tmpdir(), "baton-dialog-"));
const cwd = path.join(root, "repo");
mkdirSync(cwd);
const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
git("init", "-b", "main");
git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "--allow-empty", "-m", "base");
process.env.BATON_HOME = root;
process.env.BATON_TMUX_SOCKET = "dialog-" + process.pid;
process.env.PATH = root + ":" + process.env.PATH;
for (const name of ["agy", "codex", "copilot"]) writeFileSync(path.join(root, name), "#!/bin/sh\necho --input-format --output-format stream-json\nexec cat\n", {mode: 0o755});
writeFileSync(path.join(root, "claude"), `#!/usr/bin/env node
if (process.argv.includes("--help")) { console.log("--input-format --output-format stream-json --include-partial-messages"); process.exit(0); }
if (!process.argv.includes("--input-format")) { process.stdin.resume(); return; }
const send = m => console.log(JSON.stringify(m));
require('readline').createInterface({input:process.stdin}).on('line', line => {
 const msg = JSON.parse(line);
 if (msg.message?.content === "hold") return;
 if (msg.message?.content === "ask") return send({type:"control_request",request_id:"r",request:{subtype:"can_use_tool",tool_name:"Bash",input:{command:"git status"}}});
 if (msg.message?.content === "quota") {
   send({type:"rate_limit_event",rate_limit_info:{unifiedWindows:{five_hour:{utilization:0.12},seven_day:{utilization:0.83}}}});
   return;
 }
 const text = process.env.BATON_SESSION_ID + " OK";
 send({type:"assistant",message:{content:[{type:"text",text}]}});
 send({type:"result",subtype:"success",result:text,usage:{input_tokens:5,output_tokens:3,cache_read_input_tokens:10}});
});`, {mode: 0o755});
const { createServer, newConductor } = await import("../src/server.ts");
const { readMeta } = await import("../src/sessions.ts");
const { readChatMeta, closeAllChats } = await import("../src/chatRoutes.ts");
const { writeReading } = await import("../src/quota.ts");
const { quotaFile } = await import("../src/accounts.ts");
const { loadPolicy, QUOTA_LIMITED_CLAUDE_CAP } = await import("../src/policy.ts");
const { Mailbox } = await import("../src/mailbox.ts");
const conductor = newConductor();
const server = createServer({conductor}).listen(0,"127.0.0.1");
await new Promise(r => server.once("listening", r));
const url = "http://127.0.0.1:" + (server.address() as {port:number}).port;
const policy = (accounts: object[] = [], standby = false) => writeFileSync(path.join(root,"baton-policy.json"),JSON.stringify({
  accounts, roleOrder:{head:["claude"],worker:["claude"],review:["codex","claude","antigravity"]},
  agents:{claude:{manualPercent:20},antigravity:{manualPercent:30},"claude:capped1":{threshold:95,standby}},
}));
policy();
after(() => {
  server.close();
  closeAllChats();
  try { execFileSync("tmux",["-L",process.env.BATON_TMUX_SOCKET!,"kill-server"],{stdio:"ignore"}); } catch {}
  rmSync(root,{recursive:true,force:true});
});
async function api(method:string, endpoint:string, body?:object) {
  const res = await fetch(url+"/api/"+endpoint,{ method,headers:{"content-type":"application/json"},body:body && JSON.stringify(body) });
  return {status:res.status,...await res.json() as any};
}
const open = (fields:object) => api("POST","sessions",{kind:"dialog",cwd,agent:"claude",openedBy:{agent:"test"},...fields});
const get = (p:string) => api("GET",p);
const helper = async (name:string,...args:string[]) => (await promisify(execFile)("python3",["bin/"+name+".py",...args],{
  cwd:path.resolve(import.meta.dirname,".."),env:{...process.env,BATON_API_URL:url,BATON_POLL_SECONDS:"0.01"},timeout:5000,
})).stdout;
async function waitFor(id:string,state:string) {
  for(let i=0;i<100;i++){
    const snap = await get("chat/sessions/"+id);
    if (snap.state === state) return snap;
    await delay(20);
  }
  assert.fail("dialog did not reach "+state);
}
test("the transport uses each CLI's own protocol, including help written to stderr",async()=>{
  const {missingProtocol}=await import("../src/drivers.ts");
  for(const [agent,help] of [
    ["claude","--input-format --output-format stream-json --include-partial-messages"],
    ["antigravity","--input-format --output-format stream-json"],
    ["copilot","  --acp "],
    ["codex","  app-server   Run the app server"],
  ] as const){
    assert.equal(missingProtocol(agent,help),undefined);
    assert.ok(missingProtocol(agent,"legacy CLI"));
  }
  assert.ok(missingProtocol("codex","manage the app-server daemon"));
  assert.ok(missingProtocol("copilot","--acp-old"));
  assert.ok(missingProtocol("claude","--input-format --output-format stream-json"));
});
test("kind selects the driver, dialogs are default, unknown kinds and unsigned requests fail",async()=>{
  assert.equal((await api("POST","sessions",{kind:"dialog",cwd})).status,400);
  assert.equal((await open({kind:"typo"})).status,400);
  const d = await open({run:false,prompt:"draft"});
  assert.deepEqual([d.kind,d.seedRuns,readMeta()[d.sessionId]],["dialog",false,undefined]);
  assert.equal((await get("chat/sessions/"+d.sessionId)).events.length,0);
  const implicit = await open({kind:undefined,agent:"auto",prompt:"hello"});
  assert.equal(implicit.kind,"dialog");
  assert.equal(implicit.fallbackReason,undefined);
  assert.equal(readMeta()[implicit.sessionId],undefined);
  assert.ok((await waitFor(implicit.sessionId,"idle")).events.some((e:{t:string})=>e.t==="turn_end"));
  const t = await open({kind:"terminal"});
  assert.equal(t.kind,"terminal");
  assert.equal(t.fallbackReason,undefined);
  assert.ok(readMeta()[t.sessionId]);
  await api("DELETE","sessions/"+t.sessionId);
});
test("missing CLI protocol falls back once with a persistent reason and preserves the worktree",async()=>{
  const restricted = await open({agent:"copilot",mode:"plan",worktree:"restricted"});
  assert.equal(restricted.status,409);
  assert.ok(!existsSync(cwd+".worktrees/restricted"));
  const r = await open({agent:"copilot",kind:undefined,worktree:"fallback",run:false});
  assert.equal(r.kind,"terminal");
  assert.match(r.fallbackReason,/copilot.*--acp/);
  assert.equal(readChatMeta(r.sessionId),null);
  assert.equal(readMeta()[r.sessionId].fallbackReason,r.fallbackReason);
  assert.equal(readMeta()[r.sessionId].worktree?.branch,"agent/fallback");
  const rows=(await get("sessions/active?detail=1")).sessions.filter((s:{id:string})=>s.id===r.sessionId);
  assert.equal(rows.length,1);
  assert.equal(rows[0].fallbackReason,r.fallbackReason);
  await api("DELETE","sessions/"+r.sessionId);
});
test("missing driver is distinct from quota denial and cannot create a partial dialog",async()=>{
  const {DRIVERS}=await import("../src/drivers.ts");
  const driver=DRIVERS.claude;
  try {
    delete DRIVERS.claude;
    const r=await open({kind:undefined});
    assert.equal(r.kind,"terminal");
    assert.match(r.fallbackReason,/claude.*driver/);
    assert.equal(readChatMeta(r.sessionId),null);
    await api("DELETE","sessions/"+r.sessionId);
  } finally { DRIVERS.claude=driver; }
});
test("a first prompt without kind records one undo point on the actual transport",async()=>{
  for (const [agent,kind] of [["claude","dialog"],["copilot","terminal"]]) {
    const r=await open({agent,kind:undefined,prompt:"first"});
    assert.equal(r.kind,kind);
    const endpoint="session/"+r.sessionId+"/undo";
    try {
      if (kind==="dialog") await waitFor(r.sessionId,"idle");
      assert.equal((await get(endpoint)).checkpoints.length,1,kind);
    } finally {
      await api("DELETE","sessions/"+r.sessionId);
    }
    assert.deepEqual((await get(endpoint)).checkpoints,[]);
  }
});
test("terminal-only CLI uses terminal admission, while quota limits still apply",async()=>{
  const {DRIVERS}=await import("../src/drivers.ts");
  const driver=DRIVERS.claude;
  policy([{agent:"claude",id:"backup",home:root,quotaLimited:true}]);
  try {
    const dialog=await open({kind:undefined,account:"backup"});
    assert.equal(dialog.kind,"dialog");
    await api("DELETE","sessions/"+dialog.sessionId);
    delete DRIVERS.claude;
    const result=await open({kind:undefined,account:"backup"});
    assert.equal(result.kind,"terminal",JSON.stringify(result));
    await api("DELETE","sessions/"+result.sessionId);
    const login=loadPolicy().logins.claude.find(l=>l.accountId==="backup")!;
    const limit={usedPercentage:80,resetsAt_sec:Date.now()/1000+600};
    writeReading("claude",{fiveHour:limit,sevenDay:limit},Date.now(),quotaFile(login));
    assert.equal((await open({kind:undefined,account:"backup"})).status,409);
  } finally { DRIVERS.claude=driver; policy(); }
});
test("handoff helper opens a dialog by default and keeps explicit terminal",async()=>{
  for (const kind of ["dialog","terminal"]) {
    const from = (await open({role:"head"})).sessionId;
    const result = JSON.parse(await helper("handoff","--from",from,"--to","claude","--cwd",cwd,...(kind==="terminal"?["--kind",kind]:[])));
    assert.equal(result.kind,kind);
    assert.equal(result.briefDelivered,true);
    if(kind==="dialog"){
      const snap=await waitFor(result.sessionId,"idle");
      assert.equal(snap.role,"head");
      assert.ok(snap.events.some((e:{t:string,text:string})=>e.t==="user" && e.text.includes(result.briefPath)));
    } else assert.equal(readMeta()[result.sessionId].role,"head");
    await api("DELETE","sessions/"+result.sessionId);
  }
});
test("board chat launches accept a transport and return the actual kind",async()=>{
  for (const [agent,kind] of [["claude","dialog"],["copilot","terminal"]]) {
    const r=await api("POST","chat/sessions",{cwd,kind:"dialog",openedBy:{agent:"test"},agent});
    assert.equal(r.kind,kind,JSON.stringify(r));
    assert.equal(!!r.fallbackReason,kind==="terminal");
    await api("DELETE","sessions/"+r.sessionId);
  }
});
test("signed dialog head, taskId, worktree, independent review and level limit",async()=>{
  const head = await open({role:"head",agent:"auto",openedBy:{agent:"tool",sessionId:"outside"}});
  const id = head.sessionId;
  assert.equal(readChatMeta(id)?.role,"head");
  assert.deepEqual([head.level,head.autoPick.role,readChatMeta(id)?.openedBy?.sessionId],[1,"head","outside"]);
  const openedBy = {agent:"Claude",sessionId:id};
  const accept = {doneWhen:["OK"],evidence:["result.md"],review:false};
  assert.equal((await open({openedBy})).status,409);
  const plan = {title:"C2",updatedAt:new Date().toISOString(),note:"",decisions:[],waves:[{name:"1",tasks:[{id:"t",title:"work",role:"",sessionId:null,waitsFor:[],done:false,accept}]}]};
  assert.equal((await api("PUT","plans/"+id,plan)).status,200);
  const child = await open({openedBy,taskId:"t",worktree:"child",prompt:"ask"});
  assert.equal(child.level,2);
  assert.equal(child.worktree.branch,"agent/child");
  assert.equal(readChatMeta(child.sessionId)?.cwd,child.worktree.path);
  assert.equal((await get("session/"+child.sessionId+"/report")).base,child.worktree.base);
  assert.equal(conductor.list().find(b=>b.head===id)?.items[child.sessionId].taskId,"t");
  const review = {openedBy:{agent:"other",sessionId:child.sessionId},role:"review",accept};
  for(const agent of ["claude","codex"]) assert.equal((await open({...review,agent})).status,409);
  const r=await open({...review,agent:"auto"});
  assert.deepEqual([r.level,r.agent,readChatMeta(r.sessionId)?.role],[3,"antigravity","review"]);
  assert.equal((await open({openedBy:{agent:"test",sessionId:r.sessionId},accept})).status,409);
});
test("approval, watch, usage, listen, verdict and finish operate on the same raw dialog ID",async()=>{
  const parent="external";
  const {sessionId:id,kind}=await open({openedBy:{agent:"test",sessionId:parent},prompt:"ask",accept:{doneWhen:["OK"],evidence:["result.md"],review:false}});
  assert.equal(kind,"dialog");
  const p="chat/sessions/"+id;
  const {approval}=await waitFor(id,"waiting");
  assert.match(approval.detail,/git status/);
  assert.equal(approval.preview,"Bash(git status)");
  const board = await get("sessions/active?detail=1&screens=1");
  assert.equal(board.sessions.filter((s: {id:string}) => s.id === id).length, 1);
  assert.equal(board.screens[id], undefined, "dialog has no tmux pane");
  const pubItem = (await get("pub/snapshot")).items.find((s: {id:string}) => s.id === id);
  assert.equal(pubItem.status, "waiting");
  assert.equal(pubItem.attention, "approval");
  assert.ok(!JSON.stringify(pubItem).includes("git status"));
  const terminals = await get("sessions/active?detail=1&screens=1&kind=terminal");
  assert.ok(!terminals.sessions.some((s: {id:string}) => s.id === id));
  assert.match(await helper("watch",id),/approval[\s\S]*git status/);
  await conductor.tick();
  const answer = {reqId:"r",seq:approval.seq,allow:true};
  assert.equal((await api("POST",p+"/permission",{...answer,seq:-1})).status,409);
  assert.equal((await api("POST",p+"/permission",answer)).status,200);
  await waitFor(id,"idle");
  assert.match(await helper("watch",id),/done[\s\S]* OK/);
  const u=await get("session/"+id+"/usage");
  assert.deepEqual([u.total,u.cache_read,u.calls],[8,10,1]);
  const mail=new Mailbox();
  mail.append(id,"huy","C2 message");
  mail.close();
  assert.match(await helper("listen",id),/C2 message/);
  writeFileSync(path.join(cwd,"result.md"),"OK");
  for(let i=0;i<4;i++) await conductor.tick();
  await conductor.idle();
  const item=conductor.list().find(b=>b.head===parent)!.items[id];
  assert.equal(item.status,"passed",JSON.stringify(item));
  assert.match(item.final,new RegExp(id));
  assert.match(await helper("finish",id,"--close"),/closed/);
  assert.equal(readChatMeta(id)?.closed,true);
  assert.equal((await api("POST",p+"/messages",{text:"again"})).status,409);
});
test("dialog snapshots at dispatch, blocks a running turn and emits a local undo notice",async()=>{
  const file = path.join(cwd,"draft");
  writeFileSync(file,"before");
  const {sessionId:id} = await open({prompt:"ask"});
  const p = "chat/sessions/"+id;
  const endpoint = "session/"+id+"/undo";
  const {approval} = await waitFor(id,"waiting");
  assert.equal((await api("POST",endpoint,{})).status,409);
  assert.equal((await api("POST",p+"/messages",{text:"second"})).queued,true);
  assert.equal((await get(endpoint)).checkpoints.length,1);
  writeFileSync(file,"between");
  await api("POST",p+"/permission",{reqId:"r",seq:approval.seq,allow:true});
  await waitFor(id,"idle");
  assert.match(await helper("undo",id,"--list"),/2 - Đầu lượt/);
  writeFileSync(file,"after");
  assert.equal((await api("POST",endpoint,{to:0})).status,400);
  assert.match(await helper("undo",id,"--dry-run"),/M "draft"/);
  assert.equal(readFileSync(file,"utf8"),"after");
  const usage = await get("session/"+id+"/usage");
  assert.match(await helper("undo",id),/--to 3/);
  assert.equal(readFileSync(file,"utf8"),"between");
  const events = (await get(p)).events;
  assert.equal(events.at(-1).text,"Huy đã quay lại trước lượt 2, file đã về như cũ.");
  assert.equal(events.at(-1).local,true);
  assert.deepEqual(await get("session/"+id+"/usage"),usage);
  await helper("undo",id,"--to","3");
  assert.equal(readFileSync(file,"utf8"),"after");
  await api("POST",p+"/messages",{text:"hold"});
  assert.equal((await get(p)).state,"working");
  assert.equal((await get("pub/snapshot")).items.find((s: {id:string}) => s.id === id).status, "working");
  assert.equal((await api("POST",endpoint,{})).status,409);
  await api("DELETE","sessions/"+id);
  assert.deepEqual((await get(endpoint)).checkpoints,[]);
});

test("terminal snapshots initial and submitted commands, leaves draft and CLI untouched",async()=>{
  const file = path.join(cwd,"command");
  writeFileSync(file,"before");
  writeFileSync(path.join(root,"agy"),"#!/bin/sh\nwhile read line; do echo received; done\n",{mode:0o755});
  const {sessionId:id} = await open({kind:"terminal",agent:"antigravity",prompt:"first"});
  const endpoint = "session/"+id+"/undo";
  assert.equal((await get(endpoint)).checkpoints.length,1);
  writeFileSync(file,"second");
  const reply="terminal/"+id+"/reply";
  assert.equal((await api("POST",reply,{text:"partial",submit:false})).status,200);
  assert.equal((await get(endpoint)).checkpoints.length,1);
  assert.equal((await api("POST",reply,{text:"finish"})).status,200);
  assert.equal((await get(endpoint)).checkpoints.length,2);
  // C4 only wakes on output. An undo must also reach an already connected
  // client while the CLI sits at a quiet prompt, without submitting input.
  const ac = new AbortController();
  const response = await fetch(url+"/api/terminal/"+id+"/stream?ansi=0",
    {signal:AbortSignal.any([ac.signal,AbortSignal.timeout(5000)])});
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  async function untilScreen(needle:string) {
    let buf="";
    while (!buf.includes(needle)) {
      const chunk = await reader.read();
      assert.ok(!chunk.done);
      buf += chunk.value;
    }
    return buf;
  }
  await untilScreen("received");
  writeFileSync(file,"after");
  assert.equal((await api("POST",endpoint,{})).status,200);
  const frame = await untilScreen("Huy đã quay lại trước lượt 2, file đã về như cũ.");
  assert.match(frame,/event: screen/);
  ac.abort();
  assert.equal(readFileSync(file,"utf8"),"second");
  const screen=(await get("terminal/"+id+"/screen")).screen;
  assert.match(screen,/Huy đã quay lại trước lượt 2, file đã về như cũ\./);
  assert.equal((await get(endpoint)).checkpoints.length,3);
  await api("DELETE","sessions/"+id);
  assert.deepEqual((await get(endpoint)).checkpoints,[]);
});

// Quota files are keyed by the login directory, even for different account IDs.
const qaAccounts = [{agent:"claude",id:"capped1",home:mkdtempSync(path.join(root,"capped1-")),quotaLimited:true},{agent:"claude"}];
test("named quotaLimited Claude opens without readings through sessions and both chat routes",async()=>{
  policy(qaAccounts);
  for (const [endpoint,kind] of [["sessions",undefined],["chat/sessions","dialog"],["chat/sessions",undefined]] as const) {
    const result=await api("POST",endpoint,{kind,cwd,agent:"claude",account:"capped1",openedBy:{agent:"test"}});
    assert.equal(result.status,200,JSON.stringify(result));
    assert.equal(result.kind,"dialog");
    assert.equal(readChatMeta(result.sessionId)?.account,"capped1");
    const sent=await api("POST","chat/sessions/"+result.sessionId+"/messages",{text:"hello"});
    assert.equal(sent.status,200,JSON.stringify(sent));
    await waitFor(result.sessionId,"idle");
    policy(qaAccounts,true);
    assert.equal((await api("POST","chat/sessions/"+result.sessionId+"/messages",{text:"again"})).status,409);
    policy(qaAccounts);
    await api("DELETE","sessions/"+result.sessionId);
  }
});
test("named quotaLimited Claude on Standby stays blocked without readings",async()=>{
  policy(qaAccounts,true);
  const result=await open({account:"capped1"});
  assert.equal(result.status,409);
  assert.equal(result.blocked[0].code,"standby");
});
test("automatic dialog selection skips quotaLimited Claude without readings even with an account filter",async()=>{
  policy(qaAccounts);
  for (const fields of [{},{agent:"auto"},{agent:undefined,role:"head"}]) {
    const result=await open(fields);
    assert.equal(result.status,200,JSON.stringify(result));
    assert.equal(result.accountId,null);
    assert.equal((result.autoPick?.considered ?? result.skips).find((s:{key:string})=>s.key==="claude:capped1").code,"no-reading");
    await api("DELETE","sessions/"+result.sessionId);
  }
  assert.equal((await open({agent:"auto",account:"capped1"})).status,409);
  assert.equal((await api("POST","chat/sessions",{cwd,account:"capped1",openedBy:{agent:"test"}})).status,409);
});
test("one reading at the cap blocks named quotaLimited Claude even when the other is absent",async t=>{
  t.mock.timers.enable({apis:["Date"],now:new Date("2026-12-17T19:59:00+09:00")});
  policy(qaAccounts);
  const file=quotaFile(loadPolicy().logins.claude[0]);
  const limit={usedPercentage:QUOTA_LIMITED_CLAUDE_CAP,resetsAt_sec:Date.now()/1000+600};
  writeReading("claude",{fiveHour:{...limit,usedPercentage:QUOTA_LIMITED_CLAUDE_CAP-1},sevenDay:null},Date.now(),file);
  const named=await open({account:"capped1"});
  assert.equal(named.status,200);
  const auto=await open({});
  assert.equal(auto.accountId,null);
  await api("DELETE","sessions/"+auto.sessionId);
  for (const limits of [{fiveHour:limit,sevenDay:null},{fiveHour:null,sevenDay:limit}]) {
    writeReading("claude",limits,Date.now(),file);
    const result=await open({account:"capped1"});
    assert.equal(result.status,409);
    assert.equal(result.blocked[0].code,"over-threshold");
    assert.equal((await api("POST","chat/sessions/"+named.sessionId+"/messages",{text:"again"})).status,409);
  }
  await api("DELETE","sessions/"+named.sessionId);
  writeReading("claude",{fiveHour:null,sevenDay:limit},Date.now()-86400_000,file);
  const stale=await open({account:"capped1"});
  assert.equal(stale.status,409);
  assert.equal(stale.blocked[0].code,"over-threshold-stale");
});

test("quotaLimited Claude cannot bypass 80% via name, order, standing session or weekly window",async t=>{
  t.mock.timers.enable({apis:["Date"],now:new Date("2026-12-17T19:59:00+09:00")});
  policy(qaAccounts);
  const login=loadPolicy().logins.claude[0];
  const window=(usedPercentage:number)=>({usedPercentage,resetsAt_sec:Date.now()/1000+600});
  const meter=(a:number,b:number)=>writeReading("claude",{fiveHour:window(a),sevenDay:window(b)},Date.now(),quotaFile(login));
  writeReading("claude",{fiveHour:null,sevenDay:null},Date.now(),quotaFile(login));
  const active=await open({account:"capped1",prompt:"quota"});
  await waitFor(active.sessionId,"interrupted");
  const {readCache}=await import("../src/quota.ts");
  assert.equal(readCache(quotaFile(login)).claude?.limits.sevenDay?.usedPercentage,83);
  meter(79,79);
  const first=await open({});
  assert.equal(first.accountId,"capped1");
  for(const [a,b] of [[80,1],[2,80],[83,83],[85,85]]){
    meter(a,b);
    assert.equal((await open({account:"capped1",worktree:"blocked"})).status,409);
    assert.ok(!existsSync(cwd+".worktrees/blocked"));
    assert.equal((await open({})).accountId,null);
    assert.equal((await api("POST","chat/sessions/"+first.sessionId+"/messages",{text:"again"})).status,409);
  }
});

test("quota guard interrupts the right login, including pending approvals, at 83% of either window", () => {
  execFileSync("python3", ["-c", `
import runpy
mod=runpy.run_path("../queue/quota_guard.py")
guard=mod["interrupts"]
a=dict(key="claude:capped1",agent="claude",quotaLimited=True,accountId="capped1")
s=dict(kind="dialog",agent="claude",accountId="capped1",id="a",state="working")
for five,week in ((83,1),(1,83),(86,1)):
    rows=[dict(a,fiveHour=five,sevenDay=week)]
    sessions=[s,dict(s,agent="antigravity"),dict(s,accountId=None),dict(s,state="waiting",id="b"),dict(s,state="idle",id="c",background=1),dict(s,state="idle"),dict(s,id="d",kind="terminal")]
    assert [(path,body) for path,body,_ in guard(rows,sessions)] == [
        ("/api/chat/sessions/"+i+"/interrupt",{"quotaGuard":True}) for i in "abc"] + [("/api/terminal/d/reply",{"key":"escape"})]
assert not list(guard([dict(a,fiveHour=82,sevenDay=82)],[s]))
`], {cwd:path.resolve(import.meta.dirname,".."),timeout:3000});
});

test("Codex cumulative counters, ACP cached tokens, Claude and agy turn usage",async()=>{
  const { dialogUsage,dialogTokens }=await import("../src/usage.ts");
  const { translateCodex }=await import("../src/drivers/codex.ts");
  const log=[10,35].flatMap(inputTokens=>translateCodex({method:"thread/tokenUsage/updated",params:{tokenUsage:{total:{inputTokens,cachedInputTokens:5,outputTokens:6,reasoningOutputTokens:2}}}})).map((e,i)=>({...e,at:i,seq:i}));
  const u=dialogUsage({agent:"codex",home:null,cwd,id:"example"},log);
  assert.deepEqual([u?.total,u?.thinking,u?.output,u?.calls],[36,2,4,2]);
  assert.equal(dialogTokens("copilot",{inputTokens:60,cachedReadTokens:20,cachedWriteTokens:10,outputTokens:6,thoughtTokens:2})?.total,46);
  assert.equal(dialogTokens("antigravity",{input_tokens:9,cache_read_tokens:10,output_tokens:17,thinking_tokens:11})?.total,37);
  assert.equal(dialogTokens("claude",{input_tokens:9,cache_read_input_tokens:10,output_tokens:17,cache_creation_input_tokens:11})?.total,37);
});


test("a partial Claude stream event at the stop threshold cannot be ignored",async()=>{
  const { streamLimits }=await import("../src/chat.ts");
  assert.equal(streamLimits({seven_day:{utilization:0.68}})?.sevenDay?.usedPercentage,68);
  assert.equal(streamLimits({five_hour:{utilization:0.29}})?.fiveHour?.usedPercentage,29);
  assert.equal(streamLimits({}),null);
});
