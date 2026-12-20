import { EventEmitter } from "node:events";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const dir = mkdtempSync(path.join(tmpdir(), "baton-stall-"));
const bin = path.join(dir, "bin");
const other = path.join(dir, "other");
for (const folder of [bin, other]) mkdirSync(folder);
process.env.BATON_HOME = dir;
process.env.BATON_TMUX_SOCKET = "stall-" + process.pid;
process.env.PATH = bin + ":" + process.env.PATH;
const tmux = await import("../src/tmux.ts");
const { chatRoute, chatStream, closeAllChats, chatScreen, dialogRows, readChatMeta } = await import("../src/chatRoutes.ts");
const { activeQuotaHit } = await import("../src/quotaHits.ts");
const { activeRows, startSession } = await import("../src/sessions.ts");
const { policyFile } = await import("../src/paths.ts");
const { quotaFile } = await import("../src/accounts.ts");
const { loadPolicy, QUOTA_LIMITED_CLAUDE_CAP } = await import("../src/policy.ts");
const { writeReading } = await import("../src/quota.ts");

import type { ChatEvent, ChatState, Stamped } from "../src/chat.ts";
import type { Driver } from "../src/drivers.ts";
const { DRIVERS } = await import("../src/drivers.ts");
let fake: (Driver & {emit(e:ChatEvent):void}) | undefined;
DRIVERS.copilot = ({id,cwd}) => {
  let listener: (e:Stamped)=>void;
  let state: ChatState = "idle";
  return fake = {id,cwd,get state(){return state},backlog:()=>[],subscribe(fn){listener=fn;return ()=>{}},
    notice(){},send(){},answer:()=>false,interrupt:()=>false,close(){},
    emit(e){if(e.t==="state")state=e.state;listener({...e,seq:1,at:Date.now()});}};
};

after(() => {
  closeAllChats();
  tmux.tmux(["kill-server"]);
  rmSync(dir, {recursive: true, force: true});
});

const policy = (agent: string, quotaLimited = false) => writeFileSync(policyFile(), JSON.stringify({
  stallMinutes: 1, accounts: [{agent, id: "other", home: other, quotaLimited}],
  agents: { [agent + ":other"]: {threshold: 99} },
}));

async function until(fn: () => boolean) {
  const end = performance.now() + 4000;
  while (!fn() && performance.now() < end) await delay(20);
  assert.ok(fn());
}

function installClaude() {
  writeFileSync(path.join(bin,"claude"), `#!/usr/bin/env node
const out = x => console.log(JSON.stringify(x));
out({type:"system", subtype:"init", session_id:"42"});
require("node:readline").createInterface({input:process.stdin}).on("line", async line => {
  const switched = process.env.CLAUDE_CONFIG_DIR === ${JSON.stringify(other)};
  if (switched && line.includes("hold-for-reconnect")) {
    while (!require("node:fs").existsSync(${JSON.stringify(path.join(dir, "release"))})) await new Promise(r=>setTimeout(r,10));
  }
  out({type:"result",subtype:"success",is_error:!switched,result:switched ? (process.argv.includes("--resume") ? "wrong" : "fresh") : "You're out of usage credits. /model to switch models."});
});`, { mode: 0o755 });
}

function observeQueue(id: string) {
  let ended = false;
  const frames: {queued:string[];queuedCount:number}[] = [];
  const req = new EventEmitter();
  const res = Object.assign(new EventEmitter(), {
    writeHead() {},
    write(chunk:string) {
      if (chunk.startsWith("event: status")) frames.push(JSON.parse(chunk.split("data: ")[1]));
      return true;
    },
    end() { ended = true; req.emit("close"); },
  });
  chatStream(req as never,res as never,id,0);
  return {last:()=>frames.at(-1), ended:()=>ended, close:()=>req.emit("close")};
}

test("chat - only a failed result blocks a login, queued turns survive one switch and SSE reconnect to a fresh native session", async t => {
  policy("claude");
  installClaude();
  const base = "/api/chat/sessions";
  const {sessionId} = chatRoute("POST", base, {cwd:dir, prompt:"first"}) as {sessionId:string};
  const url = base + "/" + sessionId;
  const read = () => chatRoute("GET", url, {}) as {state:string;account:string;queued:string[];events:{t:string;result?:string;text?:string}[]};
  const before = observeQueue(sessionId);
  t.after(before.close);
  chatRoute("POST", url + "/messages", {text:"hold-for-reconnect"});
  chatRoute("POST", url + "/messages", {text:"last"});
  assert.deepEqual(before.last()?.queued,["hold-for-reconnect","last"]);
  await until(before.ended);
  const afterSwitch = observeQueue(sessionId);
  t.after(afterSwitch.close);
  assert.deepEqual(read().queued,["last"]);
  assert.equal(afterSwitch.last()?.queuedCount,1);
  assert.deepEqual(afterSwitch.last()?.queued,["last"]);
  writeFileSync(path.join(dir,"release"),"");
  await until(() => read().events.filter(e => e.t === "turn_end").length === 3);
  assert.equal(afterSwitch.last()?.queuedCount,0);
  assert.deepEqual(afterSwitch.last()?.queued,[]);
  assert.ok(activeQuotaHit("claude"));
  assert.equal(activeQuotaHit("claude:other"), null);
  assert.equal(read().account, "other");
  assert.equal(read().events.findLast(e => e.t === "turn_end")?.result, "fresh");
  const turns = read().events.filter(e => e.t === "user");
  assert.equal(turns.length,3);
  assert.match(turns[1].text!,/hold-for-reconnect$/);
  assert.equal(turns[2].text,"last");
});

test("chat - transient deltas reset silence, a stalled turn still holds its execution lock", t => {
  policy("copilot");
  t.mock.timers.enable({apis:["Date"], now:Date.now()});
  const base = "/api/chat/sessions";
  const {sessionId} = chatRoute("POST", base, {agent:"copilot",cwd:dir}) as {sessionId:string};
  const url = base + "/" + sessionId;
  const read = () => chatRoute("GET", url, {}) as {status:string};
  const driver = fake!;
  driver.emit({t:"state",state:"working"});
  t.mock.timers.tick(59999);
  driver.emit({t:"text_delta", text:"progress"});
  t.mock.timers.tick(59999);
  assert.equal(read().status, "working");
  t.mock.timers.tick(1);
  assert.equal(read().status, "co-the-treo");
  const row = () => dialogRows().find(r => r.id === sessionId)!;
  assert.equal(row().status, "co-the-treo");
  assert.equal(row().state, "working");
  assert.equal(chatScreen(sessionId), "esc to interrupt");
  driver.emit({t:"state",state:"waiting"});
  assert.equal(read().status, "waiting");
  driver.emit({t:"turn_end",ok:true,result:"You've reached your weekly rate limit.",costUsd:null});
  assert.equal(activeQuotaHit("copilot"), null);
  driver.emit({t:"error",message:"You've reached your weekly rate limit."});
  assert.ok(activeQuotaHit("copilot"));
  driver.emit({t:"state",state:"idle"});
  assert.equal(row().attention,"quota");
});

test("tmux - unchanged running screen is a warning only, real output clears it", async () => {
  policy("antigravity");
  writeFileSync(path.join(bin,"agy"), '#!/bin/sh\necho "esc to interrupt"\nexec cat\n', {mode:0o755});
  const session = startSession({agent:"antigravity",cwd:dir,prompt:"",run:false,worktree:null});
  assert.ok(session.ok);
  const id = session.sessionId;
  await until(() => !!tmux.capture(id,{maxAgeMs:0})?.includes("interrupt"));
  const at = Date.now();
  const row = (now:number) => activeRows(now).find(r=>r.id===id)!;
  assert.equal(row(at).status,"working");
  assert.equal(row(at+60000).status,"co-the-treo");
  assert.equal(row(at+60001).idleSeconds,null);
  tmux.sendLiteral(id,"step 2\r");
  await until(() => !!tmux.capture(id,{maxAgeMs:0})?.includes("step 2"));
  assert.equal(row(at+60002).status,"working");
});

test("tmux - turn switches in place only when a safe account exists; preserves id and launch restrictions", async () => {
  policy("antigravity");
  // tmux must see a foreground CLI named agy, not the sh script that prepares its screen.
  copyFileSync("/bin/cat",path.join(dir,"agy"));
  writeFileSync(path.join(bin,"agy"), `#!/bin/sh
case "$*" in
  *--gemini_dir=*) echo "switched $@" ;;
  *) printf 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h39m23s.\\n❯\\n' ;;
esac
exec "${dir}/agy"
`, {mode:0o755});
  const started = startSession({agent:"antigravity",cwd:dir,prompt:"",run:false,worktree:null,model:"test-model"});
  assert.ok(started.ok);
  const id = started.sessionId;
  await until(() => !!tmux.capture(id,{maxAgeMs:0})?.includes("Resets"));
  const row = () => activeRows().find(r=>r.id===id)!;
  assert.equal(row().attention, "quota");
  const { createServer } = await import("../src/server.ts");
  const server = createServer().listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port + "/api/terminal/" + id + "/reply";
  const reply = () => fetch(url,{method:"POST",body:JSON.stringify({text:"continue;"})});
  try {
    policy("antigravity",true);
    assert.equal((await reply()).status, 409);
    assert.equal(row().accountId,null);
    policy("antigravity");
    const response = await reply();
    assert.equal(response.status,200,await response.text());
    await until(()=>!!tmux.capture(id,{maxAgeMs:0})?.includes("switched"));
    assert.match(tmux.capture(id)!,/test-model.*continue;/s);
    assert.equal(row().accountId,"other");
    assert.equal(row().attention,null);
  } finally { server.close(); }
});

test("recovery follows policy order, skips standby and stale or over-limit quotaLimited windows", async () => {
  const { replacement } = await import("../src/recovery.ts");
  const config = {order:["claude:other","antigravity:other"],accounts:[
    {agent:"claude",id:"other",home:other,quotaLimited:true},
    {agent:"antigravity",id:"other",home:other,quotaLimited:false}],
    agents:{"claude:other":{threshold:99},"antigravity:other":{standby:true}}};
  writeFileSync(policyFile(), JSON.stringify(config));
  const file = quotaFile(loadPolicy().logins.claude[1]);
  const now = Date.now();
  const measure = (usedPercentage:number, age = 0) => {
    const resetsAt_sec = now/1000 + 3600;
    writeReading("claude",{fiveHour:{usedPercentage:2,resetsAt_sec},sevenDay:{usedPercentage,resetsAt_sec}},now-age,file);
  };
  const pick = () => replacement("codex",null,false,new Date(now));
  assert.equal(pick(),null);
  measure(QUOTA_LIMITED_CLAUDE_CAP);
  assert.equal(pick(),null);
  measure(5, 3600001);
  assert.equal(pick(),null);
  measure(QUOTA_LIMITED_CLAUDE_CAP - 1);
  assert.equal(pick()?.key,"claude:other");
  assert.equal(replacement("codex",null,true,new Date(now)),null);
});

test("C1 board invalidates silent sessions and chats on stall and recovery without new messages", async t => {
  const { EventEmitter } = await import("node:events");
  const { boardStream } = await import("../src/events.ts");
  const { createServer } = await import("../src/server.ts");
  // Exercise the existing 10s watcher and 40ms event batch on a deterministic clock.
  writeFileSync(policyFile(), JSON.stringify({stallMinutes:0.1}));
  const {sessionId} = chatRoute("POST", "/api/chat/sessions", {agent:"copilot",cwd:dir,account:"default"}) as {sessionId:string};
  const id = "00222222-2222-4222-8222-222222222222";
  assert.ok(tmux.spawnSession({id,cwd:dir,argv:["sh","-c","echo 'esc to interrupt'; exec cat"],env:{}}));
  await until(() => !!tmux.capture(id,{maxAgeMs:0})?.includes("interrupt"));
  t.mock.timers.enable({apis:["Date","setInterval","setTimeout"],now:Date.now()});
  const server = createServer();
  const frames:string[] = [];
  const stream = Object.assign(new EventEmitter(),{writeHead(){},write(frame:string){frames.push(frame);return true}});
  try {
    fake!.emit({t:"state",state:"working"});
    activeRows();
    boardStream(stream as unknown as import("node:http").ServerResponse,()=>null);
    const check = (expected:string) => {
      t.mock.timers.tick(10000);
      t.mock.timers.tick(41);
      const topics = frames.filter(x=>x.startsWith("data: ")).flatMap(x=>JSON.parse(x.slice(6)).topics);
      assert.ok(topics.includes("sessions") && topics.includes("chats"), JSON.stringify(frames));
      assert.equal(activeRows().find(r=>r.id===id)?.status,expected);
      assert.equal((chatRoute("GET","/api/chat/sessions/"+sessionId,{}) as {status:string}).status,expected);
      frames.length=0;
    };
    check("co-the-treo");
    fake!.emit({t:"text_delta",text:"more"});
    tmux.sendLiteral(id,"next\r");
    await until(()=>!!tmux.capture(id,{maxAgeMs:0})?.includes("next"));
    activeRows();
    t.mock.timers.tick(41);
    assert.equal((chatRoute("GET","/api/chat/sessions/"+sessionId,{}) as {status:string}).status,"working");
    assert.equal(activeRows().find(r=>r.id===id)?.status,"working");
    assert.ok(frames.some(frame=>frame.includes('"chats"')));
    assert.ok(frames.some(frame=>frame.includes('"sessions"')));
  } finally {
    stream.emit("close");
    server.emit("close");
  }
});

test("C2 - a stopped quotaLimited dialog may move to an eligible login, never send to the blocked one", async () => {
  installClaude();
  const source = path.join(dir, "source");
  mkdirSync(source);
  writeFileSync(policyFile(), JSON.stringify({order:["claude:other"], accounts:[
    {agent:"claude",id:"source",home:source,quotaLimited:true},
    {agent:"claude",id:"other",home:other,quotaLimited:false}]}));
  const window = {usedPercentage:1, resetsAt_sec:Date.now()/1000+600};
  const login = loadPolicy().logins.claude.find(l => l.accountId === "source")!;
  writeReading("claude",{fiveHour:window,sevenDay:window},Date.now(),quotaFile(login));
  const base = "/api/chat/sessions";
  const {sessionId} = chatRoute("POST",base,{cwd:dir,account:"source",prompt:"first"}) as {sessionId:string};
  const url = base + "/" + sessionId;
  await until(() => !!activeQuotaHit("claude:source"));
  assert.equal(dialogRows().find(r=>r.id===sessionId)?.attention,"quota");
  chatRoute("POST",url+"/messages",{text:"next"});
  await until(() => readChatMeta(sessionId)?.account === "other");
  assert.equal(readChatMeta(sessionId)?.guarded, false);
});
