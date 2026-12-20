import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { projectOf, sessionLabel, taskOf } from "../src/lib/sessionLabel.ts";

describe("tên phiên: việc + repo", () => {
  it("đổi tên thư mục sang tên dự án", () => {
    assert.equal(projectOf("/home/dev/projects/baton_old"), "Baton");
    assert.equal(projectOf("/home/dev/projects/gamma_old"), "Gamma");
    assert.equal(projectOf("/home/dev/projects/mini-projects/pc-monitor"), "Mini projects pc monitor");
    assert.equal(projectOf("/tmp/imgtest"), "imgtest");
  });
  it("bỏ phần agent hoặc dự án đã có sẵn ở đầu việc, tránh lặp", () => {
    assert.equal(taskOf("Baton · vá Host", "Copilot", "Baton"), "vá Host");
    assert.equal(taskOf("Copilot - Baton - Cập nhật tên phiên", "Copilot", "Baton"), "Cập nhật tên phiên");
    assert.equal(taskOf("PUB · Báo cáo kiểm thử", "Copilot", "Mini projects"), "PUB · Báo cáo kiểm thử");
  });
  it("việc là dòng chính, repo là chú thích; thiếu việc thì lấy tên repo", () => {
    const l = sessionLabel({ dir: "baton_old", rawCwd: "/home/dev/projects/baton_old", summary: "Cập nhật tên phiên" }, "Copilot");
    assert.deepEqual(l, { project: "Baton", task: "Cập nhật tên phiên" });
    assert.deepEqual(sessionLabel({ dir: "Prompting", summary: "" }, "Claude"), { project: "Prompting", task: "Prompting" });
  });
});

it("thanh bên ghi Hỏi nhanh dưới câu hỏi trong hộp thoại và Terminal", () => {
  const session = { dir: "_scratch", rawCwd: "/home/dev/projects/_scratch", summary: "Cách nén thư mục?" };
  const expected = { project: "Hỏi nhanh", task: session.summary };
  assert.deepEqual(sessionLabel(session, "Claude"), expected);
  assert.deepEqual(sessionLabel({ ...session, summary: "claude - _scratch - " + session.summary }, "Claude"), expected);
  assert.equal(sessionLabel({ ...session, rawCwd: "/tmp/_scratch" }, "Claude").project, "_scratch");
});
