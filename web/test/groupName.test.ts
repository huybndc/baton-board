import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { headName, nameDraft, signatureFor, signIds, HUY_NOTE } from "../src/lib/opener.ts";
import { groupSessions, type PlanRow } from "../src/lib/sessionGroups.ts";
import { groupByHead } from "../src/lib/mindMap.ts";
import { sideTree } from "../src/lib/conductorView.ts";
import type { Session } from "../src/fixtures/data.ts";

const H = "dddddddd-0000-4000-8000-000000000004";
const A = "aaaaaaaa-0000-4000-8000-000000000001";
const s = (uid: string, openedBy: Session["openedBy"]): Session => ({ uid, openedBy, agent: "claude", dir: "web", status: "running", since: "", summary: uid, lines: [] }) as unknown as Session;
const named = [s(A, { agent: "Claude Code", sessionId: H, name: "Điều phối Alpha" })];
const plans: PlanRow[] = [{ id: H, plan: { title: "Kế hoạch cũ", updatedAt: "", note: "", decisions: [], waves: [] } }];

test("the name Huy or the head signed titles its group in every view", () => {
  assert.equal(headName(H, named), "Điều phối Alpha");
  assert.equal(headName("other", named), null);
  for (const p of [[], plans]) {
    assert.equal(groupSessions(named, named, p, false)[0].title, "Điều phối Alpha");
    assert.equal(groupByHead(named, named, p, true).heads[0].title, "Điều phối Alpha");
    assert.equal(sideTree(named, p, [], []).chips[0].title, "Điều phối Alpha");
  }
  const plain = [s(A, { agent: "Codex", name: "Nhóm của Codex" })];
  assert.equal(groupSessions(plain, plain, [], false)[0].title, "Nhóm của Codex");
});

test("what Huy types becomes a signature", () => {
  const fresh = () => "new-id";
  assert.deepEqual(signatureFor({ name: "  Claude   điều phối Alpha ", asHead: true, headId: "" }, null, fresh), { agent: "Claude điều phối Alpha", sessionId: "new-id", name: "Claude điều phối Alpha", note: HUY_NOTE });
  assert.equal(signatureFor({ name: "x", asHead: true, headId: " abc " }, null, fresh).sessionId, "abc");
  assert.equal(signatureFor({ name: "x", asHead: false, headId: "abc" }, null, fresh).sessionId, undefined);
  // renaming keeps who really signed and the head's id
  const real = { agent: "Claude Code", sessionId: H, note: "đợt Alpha" };
  assert.deepEqual(signatureFor({ name: "Tên mới", asHead: true, headId: "" }, real, fresh), { agent: "Claude Code", sessionId: H, name: "Tên mới", note: "đợt Alpha" });
  // a signature Huy wrote earlier follows the new name
  assert.equal(signatureFor({ name: "Tên mới", asHead: true, headId: "" }, { agent: "Tên cũ", sessionId: H, note: HUY_NOTE }, fresh).agent, "Tên mới");
  assert.ok(signatureFor({ name: "n".repeat(90), asHead: true, headId: "" }, null, fresh).agent.length <= 40);
  assert.deepEqual(nameDraft(real, "Kế hoạch cũ"), { name: "Kế hoạch cũ", asHead: true, headId: H });
  assert.deepEqual(nameDraft(null, ""), { name: "", asHead: true, headId: "" });
  assert.deepEqual(signIds([A, `chat:${H}`]), [A, H]);
});

test("the list and the head views offer naming", () => {
  const read = (f: string) => readFileSync(new URL(`../src/linear/${f}`, import.meta.url), "utf8");
  assert.match(read("SessionList.tsx"), /Ghi người mở/);
  assert.match(read("HeadBands.tsx"), /Đổi tên/);
  assert.match(read("LinearSessions.tsx"), /NameGroupModal/);
});
