import { test } from "node:test";
import assert from "node:assert/strict";
import { daysLeft, reportGroups, reportText, reportTime, reportSource, type SessionReport } from "../src/linear/sessionReports.ts";

const report: SessionReport = {
  title:"Test", path:"a.md", project:"Baton", agent:"codex", source:"baton",
  created:"2026-12-14T21:30:00", seen:"", done:"", pendingNotes:2,
  sections:{ result:"OK", waiting:"Chọn?\n-> cũ\n<- đã làm\n-> mới", checked:"", note:"-> thêm", cleanup:"" }
};

test("pending takes precedence over unread, opening moves unread to seen", () => {
  const fresh = {...report,pendingNotes:0};
  const seen = {...fresh,seen:report.created};
  assert.deepEqual(reportGroups([seen,fresh,report],false).map(g => g.rows),[[report],[fresh],[seen]]);
  assert.deepEqual(reportGroups([seen],false).map(g => g.label),["Đã xem"]);
  assert.deepEqual(reportGroups([],false),[]);
  assert.equal(reportSource(report),"Codex qua Baton");
  assert.equal(reportTime(report.created,new Date(2026,11,14)),"21:30");
});

test("show unanswered notes once and retain replies in their section", () => {
  const {body,pending} = reportText(report);
  assert.deepEqual(pending,["-> mới","-> thêm"]);
  assert.equal(body.waiting,"Chọn?\n-> cũ\n<- đã làm");
  assert.equal(body.note,"");
});

test("archive uses time of completion for order and retention", () => {
  const a = {...report,done:"2026-12-14T12:00:00Z"};
  const b = {...report,done:"2026-12-09T12:00:00Z"};
  assert.deepEqual(reportGroups([b,a],true)[0].rows,[a,b]);
  assert.equal(daysLeft(a.done,Date.parse(a.done)),7);
  assert.equal(daysLeft(b.done,Date.parse(a.done)),2);
  assert.equal(daysLeft(b.done,Date.parse(a.done)+3*86400000),0);
});
