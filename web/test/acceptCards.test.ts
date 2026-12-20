import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { transformWithOxc } from "vite";
import { cardOf, reportIssue, summarizeBoardIssues, type Board } from "../src/lib/conductorView.ts";

// Execute the real component with a tiny element/hook harness; no browser or CSS needed.
const source = readFileSync(new URL("../src/linear/AcceptCards.tsx", import.meta.url), "utf8");
const compiled = (await transformWithOxc(source, "AcceptCards.tsx", { jsx: { runtime: "classic" } })).code
  .replace(/^import .*;$/gm, "").replace("export function AcceptCard", "function AcceptCard");
type Element = { type: unknown; props: any; children: any[] };
const React = {
  createElement: (type: unknown, props: any, ...children: any[]): Element => ({ type, props, children }),
};
const component = new Function("React", "useState", "cardOf", "reportIssue", "summarizeBoardIssues", compiled + "\nreturn AcceptCard;");
function renderer() {
  const slots: unknown[] = [];
  let index = 0;
  const AcceptCard = component(React, (initial: unknown) => {
    const i = index++;
    if (i >= slots.length) slots.push(initial);
    return [slots[i], (value: any) => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
  }, cardOf, reportIssue, summarizeBoardIssues);
  return (props: object) => { index = 0; return flatten(AcceptCard(props)); };
}
const flatten = (node: any): any[] => Array.isArray(node) ? node.flatMap(flatten) : node && typeof node === "object" ? [node, ...flatten(node.children)] : [node];

for (const kind of ["unchecked", "missing", "failed"]) test(`Nhận refuses an incomplete report (${kind}) and keeps warning`, async () => {
  const board: Board = { head: "head", state: "ready", items: { child: {
    sessionId: "child", title: "Review đóng sớm", taskId: null, status: "needs_huy", round: 1,
    note: "phiên đã đóng trước khi kiểm xong", accept: { doneWhen: ["Đủ kiểm tra"] },
    checks: kind === "failed" ? [{name:"test",ok:false,seconds:1}] : [],
    evidence: kind === "missing" ? [{file:"proof.md",ok:false}] : [], verdict: null, dirty: [],
  } } };
  const calls: unknown[] = [];
  const render = renderer();
  const props = {board, title:"Báo cáo cũ", headInBaton:false, onDecide:async (...args: unknown[]) => {calls.push(args);}};
  const buttons = (nodes: any[], text: string) => nodes.filter(n => n?.type === "button" && flatten(n.children).includes(text));
  const summary = render(props);
  assert.deepEqual(buttons(summary, "Nhận"), []);
  assert.ok(summary.includes(summarizeBoardIssues(board).reasons[0]));
  buttons(summary, "Xem chi tiết gốc ▾")[0].props.onClick();
  const detail = render(props);
  assert.deepEqual(buttons(detail, "Nhận"), []);
  assert.ok(detail.includes(reportIssue(board.items.child)), "the original warning remains available");
  assert.deepEqual(calls, []);
  const fix = detail.find(n => n?.type === "button" && n.props.className === "ln-choice-btn primary");
  await fix.props.onClick();
  assert.equal((calls[0] as unknown[])[0], false, "requesting a fix must never accept the report");
});
