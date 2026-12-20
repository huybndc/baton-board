import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewApi, actionForKey, shortName, fileLabel, matchesQuery, replyDelay, sendAfterDelay, variants } from "../src/lib/mockups.ts";

test("S5 recognizes the exact two variants even with a hidden file or reordered list", () => {
  const a = {name:"_Selected-phone-03-Bản 1.html"}, b = {name:"phone-04-Bản 2.png"};
  assert.deepEqual(variants([b,a]), [a,b]);
  assert.deepEqual(variants([a]), []);
  assert.deepEqual(variants([a,a,b]), []);
  assert.deepEqual(variants([{name:"phone-03-Bản 10.png"},b]), []);
  assert.equal(fileLabel(a.name),"Bản 1");
  assert.equal(fileLabel("laptop-01-So sánh - Gửi phản hồi.png"),"So sánh");
  assert.equal(shortName("Duyệt trong Baton 3 - Duyệt trên iPhone (14-12)"),"Duyệt trên iPhone");
  assert(matchesQuery("Đổi phiên (14-12)", "doi phien"));
  assert(!matchesQuery("Đổi phiên", "khac"));
});

test("approval does not change labels without a device prefix", () => {
  assert.equal(fileLabel("_Selected-home.png"), "home");
  assert.equal(fileLabel("_Selected-Tổng quan.gif".normalize("NFD")), "Tổng quan");
  assert.equal(fileLabel("home_Selected-detail.html"), "home_Selected-detail");
});

test("Enter, IME, text selection and Ctrl+S must never approve or send", () => {
  for (const key of ["Enter","Dead","Tab"]) assert.equal(actionForKey({ key }),null);
  for (const modifier of ["ctrlKey","metaKey","altKey","isComposing","editing","repeat"]) {
    assert.equal(actionForKey({key:"d",[modifier]:true}),null);
  }
  assert.equal(actionForKey({ key:"D" }),"d");
  assert.equal(actionForKey({ key:"ArrowRight" }),"arrowright");
});

test("there is no delivery before 5000 ms, undo cancels, the next message is sent once", t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  assert.equal(replyDelay,5000);
  let sends=0;
  const undo=sendAfterDelay(()=>sends++);
  t.mock.timers.tick(4999);
  assert.equal(sends,0);
  undo();
  t.mock.timers.tick(6000);
  assert.equal(sends,0);
  const cancel=sendAfterDelay(()=>sends++);
  t.mock.timers.tick(5000);
  cancel();
  t.mock.timers.tick(5000);
  assert.equal(sends,1);
});

test("offline Prompting points to setup while permission errors keep their reason", async t => {
  const fetch = t.mock.method(globalThis, "fetch");
  for (const response of [
    Response.json({ code: "prompting_unavailable", error: "Không kết nối được với Prompting để xử lý mockup." }, { status: 503 }),
    new Response(null, { status: 502 }),
  ]) {
    fetch.mock.mockImplementationOnce(async () => response);
    await assert.rejects(reviewApi("?scope=open"), /Duyệt mockup \(tuỳ chọn\).*README/);
  }
  fetch.mock.mockImplementationOnce(async () => Response.json({ error: "Chỉ được xem." }, { status: 403 }));
  await assert.rejects(reviewApi("?scope=open"), { message: "Chỉ được xem." });
});
