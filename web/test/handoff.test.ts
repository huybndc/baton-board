import assert from "node:assert/strict";
import { test } from "node:test";
import { handoffLabel, handoffSource } from "../src/lib/handoff.ts";
import { sideTree } from "../src/lib/conductorView.ts";
import { groupByHead } from "../src/lib/mindMap.ts";
import { statusMeta, orchestratorIds } from "../src/lib/sessionGroups.ts";
import type { Session } from "../src/fixtures/data.ts";
const old = {uid:"old",agent:"claude",accountLabel:"Huy",summary:"Điều phối cũ",status:"running",role:"head",handedOffTo:"new"} as Session;
const next = {uid:"new",agent:"claude",accountLabel:"Capped A",summary:"Điều phối mới",status:"idle",role:"head",openedBy:{agent:"Claude",sessionId:"old"}} as Session;
const child = {uid:"child",agent:"codex",summary:"Việc dở",status:"running",openedBy:{agent:"claude",sessionId:"new"}} as Session;
test("transferred conductor is loose, retains its row and is not counted as a current head", () => {
 const all=[old,next,child];
 const tree=sideTree(all,[],[],[]);
 assert.deepEqual(tree.chips.map(c=>c.id),["new"]);
 assert.deepEqual(tree.chips[0].rows.map(r=>r.session.uid),["child"]);
 assert.equal(tree.chips[0].running,1);
 assert.deepEqual(tree.loose.map(s=>s.uid),["old"]);
 assert.deepEqual(groupByHead(all,all,[],true).heads.map(h=>h.id),["new"]);
 assert.equal(statusMeta(old).text,"Đã bàn giao");
});
test("labels identify target account and source, with safe fallback after target disappears", () => {
 assert.equal(handoffLabel(old,[old,next]),"Đã bàn giao cho Claude Capped A");
 assert.equal(handoffLabel(old,[old]),"Đã bàn giao cho new");
 assert.equal(handoffSource(next,[old,next]),"Claude Huy");
 assert.equal(handoffSource(next,[next],{handedOffTo:"new"}),"Claude");
 assert.equal(handoffSource(next,[next],{handedOffTo:"other"}),null);
 assert.equal(handoffLabel(child,[child]),null);
});
test("chat ids use the same raw transfer id and retain signing history", () => {
 const c={...old,uid:"chat:old-chat",handedOffTo:"new",originalOpenedBy:{agent:"Huy"}} as Session;
 assert.equal(c.handedOffTo,"new");
 assert.equal(c.originalOpenedBy?.agent,"Huy");
 assert.equal(handoffLabel(c,[next]),"Đã bàn giao cho Claude Capped A");
});

test("a stale plan cannot resurrect a transferred conductor", () => {
 const stale={id:"old",plan:{title:"Old plan",updatedAt:"",note:"",decisions:[],waves:[]}};
 assert.deepEqual([...orchestratorIds([old,next,child],[stale])],["new"]);
});
