import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import { after, test } from "node:test";
import { tmpdir } from "node:os";

const home = mkdtempSync(path.join(tmpdir(), "baton-beside-"));
process.env.BATON_HOME = process.env.HOME = process.env.CLAUDE_CONFIG_DIR = process.env.CODEX_HOME = home;
process.env.BATON_TMUX_SOCKET = "beside-" + process.pid;
process.env.PATH = home + ":" + process.env.PATH;
mkdirSync(path.join(home, "chat"));
for (const cli of ["claude", "codex", "copilot", "agy"]) {
  writeFileSync(path.join(home, cli), '#!/bin/sh\nprintf "%s " "$@"\nexec cat -u\n', {mode:0o755});
}
const { claudeProjectDir } = await import("../src/paths.ts");
const { createServer } = await import("../src/server.ts");
const { closeAllChats } = await import("../src/chatRoutes.ts");
const { waitHistory, configureHistory } = await import("../src/historyRoutes.ts");
const tmux = await import("../src/tmux.ts");
const { writeReading } = await import("../src/quota.ts");
writeReading("codex", {fiveHour:{usedPercentage:0, resetsAt_sec:null},sevenDay:null});
const server = createServer().listen(0, "127.0.0.1");
await once(server,"listening");
const base = "http://127.0.0.1:" + (server.address() as {port:number}).port + "/api/";
after(() => {
  server.closeAllConnections();
  server.close();
  closeAllChats();
  configureHistory(null);
  tmux.tmux(["kill-server"]);
  rmSync(home,{recursive:true,force:true});
});
async function api(route:string, method="GET", body?:unknown, expected=200) {
  const r = await fetch(base+route,{method,body:JSON.stringify(body),headers:{"content-type":"application/json"}});
  const data = await r.json() as any;
  assert.equal(r.status,expected,JSON.stringify(data));
  return data;
}
const jsonl = (...entries:unknown[]) => entries.map(e=>JSON.stringify(e)+"\n").join("");
const claudeTurn = (sessionId:string,text:string) => jsonl(
  {type:"user",sessionId,cwd:home,message:{content:text}},
  {type:"assistant",sessionId,cwd:home,message:{content:[{type:"text",text:"reply "+text}],stop_reason:"end_turn"}});
for (const agent of ["claude","codex","copilot","antigravity"]) {
  test(agent+" transfers only new turns, survives a driver reload and never imports twice",async()=>{
    const native = randomUUID(), id = randomUUID(), route = "chat/sessions/"+id;
    const file = {
      claude:path.join(claudeProjectDir(home),native+".jsonl"),
      codex:path.join(home,"sessions/2026/12/14/rollout-test-"+native+".jsonl"),
      copilot:path.join(home,".copilot/session-state",native,"events.jsonl"),
      antigravity:path.join(home,".gemini/antigravity-cli/brain",native,".system_generated/logs/transcript.jsonl"),
    }[agent]!;
    const turn = (text:string) => ({
      claude:claudeTurn(native,text),
      codex:jsonl(...["user","assistant"].map(role=>({type:"response_item",payload:{type:"message",role,content:[{text:role==="user"?text:"reply "+text}]}})),{type:"event_msg",payload:{type:"task_complete"}}),
      copilot:jsonl({type:"user.message",data:{content:text}},{type:"assistant.message",data:{content:"reply "+text}},{type:"assistant.turn_end"}),
      antigravity:jsonl({type:"USER_INPUT",content:text},{type:"PLANNER_RESPONSE",content:"reply "+text}),
    })[agent]!;
    mkdirSync(path.dirname(file),{recursive:true});
    writeFileSync(file,turn("old"));
    writeFileSync(path.join(home,"chat",id+".meta.json"),JSON.stringify({id,agent,cwd:home,home:null,account:null,mode:"auto",createdAt:Date.now()}));
    writeFileSync(path.join(home,"chat",id+".jsonl"),jsonl({t:"init",sessionId:native,seq:1,at:1}));
    await api(route);
    const {sessionId} = await api(route+"/terminal","POST");
    appendFileSync(file,turn("new")+turn("next"));
    closeAllChats();
    await api(route+"/messages","POST",{text:"race"},409);
    const blocked = await api("session/"+id+"/undo","POST",{},409);
    assert.match(blocked.error,/Terminal/);
    assert.equal((await api(route)).terminalId,sessionId);
    const active = await api("sessions/active?detail=1");
    const row = active.sessions.find((s:{id:string}) => s.id === id);
    assert.equal(row.turnComplete,false);
    assert.equal(row.terminalId,sessionId);
    await api(route,"DELETE",undefined,409);
    if (agent === "codex") assert.ok(tmux.killSession(sessionId)); // CLI gone, no HTTP close
    else await api("sessions/"+sessionId,"DELETE");
    for(let i=0;i<2;i++){
      const {events,terminalId} = await api(route);
      assert.equal(terminalId,null);
      assert.deepEqual(events.filter((e:any)=>e.text).map((e:any)=>e.text),["new","reply new","next","reply next"]);
      assert.ok(events.every((e:any,i:number)=>!i||events[i-1].seq<e.seq));
      assert.equal((await api("session/"+id+"/final")).final,"reply next");
    }
  });
}
test("history key resolves original account, folder and CLI id, rejects a duplicate",async()=>{
  const native=randomUUID(), file=path.join(claudeProjectDir(home),native+".jsonl");
  mkdirSync(path.dirname(file),{recursive:true});
  writeFileSync(file,claudeTurn(native,"history"));
  await waitHistory();
  const historyKey="claude:"+native;
  assert.equal((await api("history/"+historyKey)).resumable,true);
  const body={kind:"terminal",historyKey,openedBy:{agent:"test"}};
  await api("sessions","POST",{historyKey,openedBy:body.openedBy},400);
  await api("sessions","POST",{...body,cwd:home},400);
  await api("sessions","POST",{...body,kind:"dialog"},400);
  const made=await api("sessions","POST",body);
  assert.equal(made.kind,"terminal");
  assert.equal(made.fallbackReason,undefined);
  assert.equal(made.cwd,home);
  assert.match(tmux.capture(made.sessionId,{maxAgeMs:0})!,new RegExp("--resume "+native));
  await api("sessions","POST",body,409);
  await api("sessions/"+made.sessionId,"DELETE");
  rmSync(file);
  await api("sessions","POST",body,409);
});

test("control mode streams the existing SSE shape, preserves size and separates clients", async () => {
  const id = randomUUID();
  assert.ok(tmux.spawnSession({id, cwd:home, argv:["/bin/cat","-u"], env:{}}));
  const size = () => tmux.tmux(["display-message","-p","-t","=mt-"+id+":","#{pane_width}x#{pane_height}"]).out;
  const before = size();
  const ac = new AbortController();
  const reader = async (signal:AbortSignal) => {
    const r = await fetch(base+"terminal/"+id+"/stream?ansi=0&history=5",{signal});
    const frames = r.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buf="";
    return async (needle:string) => {
      for (;;) {
        const pos = buf.indexOf("\n\n");
        if (pos >= 0) {
          const frame = buf.slice(0,pos);
          buf = buf.slice(pos+2);
          if (frame.includes(needle)) return frame;
        } else {
          const chunk = await frames.read();
          assert.ok(!chunk.done);
          buf += chunk.value;
        }
      }
    };
  };
  const a = await reader(ac.signal), b = await reader(AbortSignal.timeout(5000));
  const first = await a("event: screen");
  assert.ok("activity" in JSON.parse(first.split("data: ")[1]));
  await b("event: screen");
  assert.equal(size(),before);
  ac.abort();
  tmux.sendLiteral(id,"%exit thử nghiệm");
  assert.match(await b("thử nghiệm"),/event: screen/);
  tmux.killSession(id);
  await b("event: closed");
});

test("a partial turn cannot make the conductor accept an old result",async()=>{
  const { terminalEvents } = await import("../src/terminalTurns.ts");
  const events = terminalEvents("claude",(claudeTurn("id","first")+jsonl(
    {type:"user",message:{content:"second"}},
    {type:"assistant",message:{content:[{type:"text",text:"working"}],stop_reason:"tool_use"}},
    {type:"assistant",isSidechain:true,message:{content:[{type:"text",text:"ignore"}],stop_reason:"end_turn"}},
  )+"{").split("\n"));
  assert.deepEqual(events.filter(e=>e.t==="turn_end").map(e=>e.ok),[true,false]);
  assert.ok(!JSON.stringify(events).includes("ignore"));
});

test("Codex auto review already sets workspace-write and rejects a second sandbox flag",async()=>{
  const {dialogResumeArgv} = await import("../src/agents.ts");
  const {defaultLogin} = await import("../src/accounts.ts");
  const args=dialogResumeArgv(defaultLogin("codex"),randomUUID(),"auto");
  assert.ok(args.includes("--approve-for-me"));
  assert.ok(!args.includes("--sandbox"));
});

test("Antigravity strips the CLI clock from a terminal prompt",async()=>{
  const {terminalEvents}=await import("../src/terminalTurns.ts");
  assert.deepEqual(terminalEvents("antigravity",[JSON.stringify({type:"USER_INPUT",
    content:"<USER_REQUEST>Xin chào</USER_REQUEST>\n<ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>"})])[0],{t:"user",text:"Xin chào"});
});

test("pasting a message cannot select the Codex update option on resume",async()=>{
  const id = randomUUID();
  assert.ok(tmux.spawnSession({id,cwd:home,argv:["sh","-c","printf 'Update available\\n› 1. Update now (runs npm install -g @openai/codex)\\nenter continue - esc skip\\n'; exec cat"],env:{MULMOTERMINAL_SESSION_AGENT:"codex"}}));
  try {
    assert.match(tmux.capture(id,{maxAgeMs:0})!,/Update now/);
    await api("terminal/"+id+"/reply","POST",{text:"test"},409);
    assert.doesNotMatch(tmux.capture(id,{maxAgeMs:0})!,/test/);
  } finally {tmux.killSession(id);}
});

test("a running dialog and its pending queue prevent opening a terminal", async () => {
  const made = await api("chat/sessions","POST",{cwd:home,agent:"claude",openedBy:{agent:"test"}});
  const route="chat/sessions/"+made.sessionId;
  await api(route+"/messages","POST",{text:"first"});
  assert.equal((await api(route+"/messages","POST",{text:"second"})).queued,true);
  const error=await api(route+"/terminal","POST",{},409);
  assert.match(error.error,/đang chạy/);
  await api(route,"DELETE");
});
