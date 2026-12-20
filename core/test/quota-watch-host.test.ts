import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, test } from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
const dir=mkdtempSync(path.join(tmpdir(),"quota-host-"));
process.env.BATON_HOME=dir;
process.env.BATON_TMUX_SOCKET="quota-host-"+process.pid;
const tmux=await import("../src/tmux.ts");
const {Mailbox}=await import("../src/mailbox.ts");
const {newConductor}=await import("../src/server.ts");
const {observeIncident,readIncidents}=await import("../src/quotaWatch.ts");
const {watchQuota}=await import("../src/quotaWatchHost.ts");
const {readMeta,writeMeta}=await import("../src/sessions.ts");
const {writeReading}=await import("../src/quota.ts");
const mailbox=new Mailbox();
const conductor=newConductor();
after(()=>{
  tmux.tmux(["kill-server"]);
  mailbox.close();
  rmSync(dir,{recursive:true,force:true});
});

test("host uses weekly measurement and forwards one notice after mailbox handoff",()=>{
  const id="aa100000-0000-4000-8000-000000000001";
  const now=Date.now(),at=now-120000,reset=now-60000;
  assert.ok(tmux.spawnSession({id,cwd:dir,argv:["sleep","60"],env:{MULMOTERMINAL_SESSION_AGENT:"claude"}}));
  writeMeta({[id]:{agent:"claude",cwd:dir,prompt:"việc ".repeat(90),title:"Học",createdAt_ms:at,openedBy:{agent:"Codex",sessionId:"old"},
    quotaWatch:{at_ms:at,accountKey:"claude",reset,replies:0}}});
  observeIncident(id,"claude","claude",at,reset,"Quota exceeded\n❯");
  writeReading("claude",{fiveHour:{usedPercentage:1,resetsAt_sec:now/1000+999},sevenDay:{usedPercentage:100,resetsAt_sec:now/1000+999}});
  mailbox.handoff("old","next");
  watchQuota(mailbox,conductor); watchQuota(mailbox,conductor);
  assert.equal(readIncidents()[0].reason,"Chính sách tài khoản chặn");
  const messages=mailbox.messages("next");
  assert.equal(messages.length,1);
  assert.match(String(messages[0].text),/Học.*aa100000/);
});

test("reserved handoff recovers before spawn and reuses its target on another scan",()=>{
  mkdirSync(path.join(dir,"bin"),{recursive:true});
  writeFileSync(path.join(dir,"bin","copilot"),"#!/bin/sh\nexec cat\n",{mode:0o700});
  process.env.PATH=path.join(dir,"bin")+":"+process.env.PATH;
  writeFileSync(path.join(dir,"baton-policy.json"),JSON.stringify({agents:{copilot:{manualPercent:1}},roleOrder:{head:["copilot"]}}));
  const id="aa100000-0000-4000-8000-000000000002",at=Date.now();
  assert.ok(tmux.spawnSession({id,cwd:dir,argv:["sleep","60"],env:{MULMOTERMINAL_SESSION_AGENT:"claude"}}));
  writeMeta({...readMeta(),[id]:{agent:"claude",role:"head",cwd:dir,prompt:"",createdAt_ms:at,quotaWatch:{at_ms:at,accountKey:"claude",reset:null,replies:0}}});
  observeIncident(id,"claude","claude",at,null,"Quota exceeded");
  const rows=readIncidents(), incident=rows.find(i=>i.sessionId===id)!;
  incident.transferAt=at;
  writeFileSync(path.join(dir,"quota-incidents.json"),JSON.stringify(rows));
  watchQuota(mailbox,conductor); watchQuota(mailbox,conductor);
  assert.equal(mailbox.transferredTo(id),incident.incidentId);
  assert.equal(readMeta()[id].handedOffTo,incident.incidentId);
  assert.equal(readIncidents().find(i=>i.sessionId===id)?.state,"handedOff");
  assert.equal(Object.values(readMeta()).filter(m=>m.openedBy?.sessionId===id).length,1);
  assert.equal(mailbox.messages(incident.incidentId).length,1,"brief persists even with no CLI input prompt");
});

test("tmux may move the SGR reset below the Codex placeholder",async()=>{
  const {classifyScreen}=await import("../src/screen.ts");
  const {safePrompt}=await import("../src/quotaWatch.ts");
  const id="aa100000-0000-4000-8000-000000000003";
  const screen="› Kiểm tra báo cáo\n■ You've hit your usage limit.\n\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m\n────\nGPT-6.2-Astra medium - ~/project\n← for agents - ? for shortcuts\n";
  assert.ok(tmux.spawnSession({id,cwd:dir,argv:["sh","-c",'printf "%s" "$1"; exec sleep 60',"fixture",screen],env:{}}));
  const captured=tmux.captureMany([id],{ansi:true}).get(id)!;
  assert.equal(classifyScreen(captured).attention,"quota",JSON.stringify(captured.trimEnd()));
  assert.ok(safePrompt(captured));
});

test("automatic handoff to a dialog sends the brief once without creating a terminal record",async t=>{
  const {readChatMeta,closeAllChats}=await import("../src/chatRoutes.ts");
  const {readChatLog}=await import("../src/chat.ts");
  const {checkpoints}=await import("../src/checkpoints.ts");
  const cwd=path.join(dir,"project");
  execFileSync("git",["init","-q","-b","main",cwd]);
  t.after(closeAllChats);
  const bin=path.join(dir,"bin");
  mkdirSync(bin,{recursive:true});
  writeFileSync(path.join(bin,"agy"),'#!/bin/sh\nif [ "$1" = --help ]; then echo "--input-format --output-format stream-json" >&2; exit 0; fi\nexec cat\n',{mode:0o700});
  process.env.PATH=bin+":"+process.env.PATH;
  writeFileSync(path.join(dir,"baton-policy.json"),JSON.stringify({agents:{antigravity:{manualPercent:1}},roleOrder:{head:["antigravity"]}}));
  const id="aa100000-0000-4000-8000-000000000004",at=Date.now();
  assert.ok(tmux.spawnSession({id,cwd,argv:["sleep","60"],env:{MULMOTERMINAL_SESSION_AGENT:"claude"}}));
  writeMeta({...readMeta(),[id]:{agent:"claude",role:"head",cwd,prompt:"",createdAt_ms:at,quotaWatch:{at_ms:at,accountKey:"claude",reset:null,replies:0}}});
  observeIncident(id,"claude","claude",at,null,"Quota exceeded");
  for (let i=0;i<3;i++) watchQuota(mailbox,conductor);
  const dest=readIncidents().find(i=>i.sessionId===id)!.incidentId;
  assert.equal(mailbox.transferredTo(id),dest);
  assert.equal(readMeta()[dest],undefined);
  assert.equal(readChatMeta(dest)?.role,"head");
  const prompts=readChatLog(dest).filter(e=>e.t==="user");
  assert.equal(prompts.length,1);
  assert.equal(checkpoints(cwd,dest).length,1,"the brief starts just one turn");
  assert.match(prompts[0].text,new RegExp(dest+".md"));
});
