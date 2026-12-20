import assert from "node:assert/strict";
import { beforeEach, afterEach, test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { autoPick, loadPolicy } from "../src/policy.ts";
import { quotaFile } from "../src/accounts.ts";
import { writeReading } from "../src/quota.ts";
import { policyFile } from "../src/paths.ts";
import { observeIncident, processIncidents, readIncidents, safePrompt } from "../src/quotaWatch.ts";

beforeEach(() => { process.env.BATON_HOME = mkdtempSync(path.join(tmpdir(),"quota-watch-")); });
afterEach(() => rmSync(process.env.BATON_HOME!, {recursive:true,force:true}));
const start = 1000, due = 61000;
const observe = (id="session", at=start, reset:number|null=due) => observeIncident(id, "claude", "claude", at, reset, "quota reached");
function harness(head=false) {
  const events:string[]=[];
  const deps = {
    head: () => head, current: () => true, allowed: () => true, ready: () => true,
    resume: () => { events.push("resume"); return true; },
    notify: () => { events.push("notify"); }, destination: () => null as string|null,
    transfer: () => { events.push("transfer"); },
  };
  return {events,deps,tick:(now=due)=>processIncidents(deps,45,now)};
}
test("unchanged guessed notice survives restart and sends one notification",()=>{
  const h=harness(); observe("s",start,null); h.tick(); observe("s",start,null); h.tick(due*2);
  assert.deepEqual(h.events,["notify"]); assert.equal(readIncidents().length,1);
});
test("explicit reset waits until due then resumes once",()=>{
  const h=harness(); observe(); h.tick(start); assert.deepEqual(h.events,[]); h.tick(); h.tick();
  assert.deepEqual(h.events,["resume"]);
});
test("approval, picker, bare shell and draft never accept resume",()=>{
  for(const screen of ["Do you want to proceed?\n❯","Select a model\n❯","❯\nuser@host:~$","❯ draft"])
    assert.equal(safePrompt(screen),false);
  assert.equal(safePrompt("Usage limit reached\n❯\n? for shortcuts"),true);
  const h=harness(); h.deps.ready=()=>false; observe(); h.tick(); assert.deepEqual(h.events,["notify"]);
});
test("weekly quota at threshold prevents resume",()=>{
  const h=harness(); h.deps.allowed=()=>false; observe(); h.tick(); assert.deepEqual(h.events,["notify"]);
});
test("three resumes per session per rolling day",()=>{
  const h=harness(); for(let i=0;i<4;i++){observe("s",start+i,due+i); h.tick(due+i);}
  assert.deepEqual(h.events,["resume","resume","resume","notify"]);
});
test("handoff survives restart and global limit covers different heads",()=>{
  const h=harness(true);
  for(let i=0;i<4;i++){observe("s"+i,start,null); h.tick(); h.tick();}
  assert.equal(h.events.filter(e=>e==="transfer").length,3); assert.equal(readIncidents()[3].state,"gaveUp");
});
test("failed handoff records reason and rechecks explicit reset",()=>{
  const h=harness(true); h.deps.transfer=()=>{throw Error("409 busy")}; observe("s",start,due*100);
  h.tick(); assert.equal(readIncidents()[0].state,"gaveUp"); assert.match(readIncidents()[0].reason,/409/);
  h.tick(due*100); assert.equal(readIncidents()[0].state,"resumed");
});
test("earlier reset breaks a same-agent tie only with two fresh windows",()=>{
  const now=Date.now();
  writeFileSync(policyFile(),JSON.stringify({accounts:[{agent:"claude",id:"two",home:process.env.BATON_HOME}],roleOrder:{worker:["copilot","claude"]},agents:{copilot:{manualPercent:10}}}));
  const policy=loadPolicy();
  const pick=(agents:("claude"|"copilot")[])=>{ const r=autoPick("worker",{policy,agents,now:new Date(now)}); assert.ok(r.ok); return r; };
  const measure=(index:number, minutes:number, weekly:number|null, age=0)=>writeReading("claude",{fiveHour:{usedPercentage:3,resetsAt_sec:now/1000+minutes*60},sevenDay:weekly===null?null:{usedPercentage:weekly,resetsAt_sec:now/1000+86400}},now-age,quotaFile(policy.logins.claude[index]));
  measure(0,60,4); measure(1,30,4); assert.equal(pick(["claude"]).key,"claude:two"); assert.match(pick(["claude"]).reason,/5 giờ/);
  assert.equal(pick(["claude","copilot"]).key,"copilot");
  measure(1,80,4); assert.match(pick(["claude"]).reason,/5 giờ/);
  for(const [week,age] of [[50,0],[null,0],[4,7200000]] as const){ measure(1,30,week,age); assert.equal(pick(["claude"]).key,"claude"); }
});

test("a fast second quota response after the submitted resume opens a new episode",async()=>{
  const { quotaReplies }=await import("../src/quotaWatch.ts");
  const screen="Individual quota reached\n❯ tiếp tục\nIndividual quota reached. Resets in 1m.\n❯";
  assert.equal(quotaReplies(screen),1);
  assert.equal(quotaReplies("Individual quota reached\n❯ tiếp tục\n❯"),0);
});

test("a quoted quota notice and footer words in a draft are inert",async()=>{
  const {classifyScreen}=await import("../src/screen.ts");
  assert.equal(classifyScreen("Tài liệu liệt kê lỗi Usage limit reached. Resets in 5m.\n❯").attention,null);
  assert.equal(safePrompt("❯\n❯ bản nháp ghi shift+tab to cycle"),false);
});
test("a crash during resume notifies without repeating keys or transferring ownership",()=>{
  const h=harness(true); observe(); h.deps.resume=()=>{ throw Error("simulated crash"); };
  assert.throws(()=>h.tick(),/crash/);
  h.tick(); h.tick(); assert.deepEqual(h.events,["notify"]); assert.equal(readIncidents()[0].state,"gaveUp");
});

test("Codex waits with a dim placeholder, the same text typed as a draft is not empty",()=>{
  const screen="\x1b[1m\x1b[39m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m\n────\nGPT-6.2-Astra medium - ~/project\n← for agents - ? for shortcuts";
  assert.ok(safePrompt(screen));
  assert.equal(safePrompt(screen.replace("\x1b[2m","")),false);
  assert.equal(safePrompt(screen+"\n› my draft"),false);
});
test("only the CLI notice supplies its reset, including a zoned clock",async()=>{
  const {classifyScreen}=await import("../src/screen.ts");
  const t=Date.UTC(2026,11,12,15,35);
  const status=(line:string)=>classifyScreen("❯ Explain what Resets in 5m means\n"+line+"\n❯",t);
  assert.equal(status("● Usage limit reached là thông báo bạn có thể gặp.").attention,null);
  assert.equal(status("Usage limit reached.").quotaResetsAt_sec,null);
  assert.equal(status("Usage limit reached. Resets in 3h.").quotaResetsAt_sec,t/1000+10800);
  assert.equal(status("You've hit your limit - resets 1am (Asia/Seoul)").quotaResetsAt_sec,t/1000+1500);
});
test("an empty-looking continuation line does not submit a multiline draft",()=>{
  assert.equal(safePrompt("❯ việc đang soạn\n>"),false);
  assert.equal(safePrompt("────\n❯ my draft\nmore text\n>\n────\n? for shortcuts"),false);
});
test("crash during a brief wake-up leaves the mailbox copy and never sends keys twice",()=>{
  observe("s",start,null);
  const h=harness(true);
  h.tick();
  const dest=readIncidents()[0].incidentId;
  let calls=0;
  const deps={...h.deps,destination:()=>dest,briefReady:()=>true,brief:()=>{calls++;throw Error("crash after send");}};
  assert.throws(()=>processIncidents(deps,45,due),/crash/);
  processIncidents(deps,45,due);
  assert.equal(calls,1);
});
test("rate limit retry notice is recorded, a notice inside a continuation draft is inert",async()=>{
  const {classifyScreen}=await import("../src/screen.ts");
  assert.equal(classifyScreen("Rate limit. Please try again later.\n❯").attention,"quota");
  const draft="❯ Đây là lỗi tôi đang mô tả:\nUsage limit reached. Resets in 5m.\n>";
  assert.equal(classifyScreen(draft).attention,null);
  assert.equal(safePrompt(draft),false);
});
test("already delivered brief in an older journal is never replayed",()=>{
  observe("s",start,null);
  const rows=readIncidents(), id=rows[0].incidentId;
  Object.assign(rows[0],{state:"handedOff",transferAt:due,briefDelivered:true});
  writeFileSync(path.join(process.env.BATON_HOME!,"quota-incidents.json"),JSON.stringify(rows));
  let calls=0;
  const deps={...harness(true).deps,destination:()=>id,briefReady:()=>true,brief:()=>{calls++;return true;}};
  processIncidents(deps,45,due);
  assert.equal(calls,0);
});
test("a submitted turn followed by a notice and a fresh input is ready on Claude and Codex",async()=>{
  const {classifyScreen}=await import("../src/screen.ts");
  const codex="› Kiểm tra báo cáo\n■ You've hit your usage limit.\n\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m\n────\nGPT-6.2-Astra medium - ~/project\n← for agents - ? for shortcuts";
  for(const screen of [codex,"❯ Kiểm tra báo cáo\nUsage limit reached. Resets in 5m.\n❯"]){
    assert.equal(classifyScreen(screen).attention,"quota");
    assert.equal(safePrompt(screen),true);
  }
});
