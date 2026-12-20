import assert from "node:assert/strict";
import { test } from "node:test";
import { autoTitle, cleanTitle, projectLabel } from "../src/sessions.ts";

test("project names Huy uses, worktree folders read as words", () => {
  assert.equal(projectLabel("/home/dev/projects/baton_old/web.worktrees/chat-slash"), "Baton web chat slash");
  assert.equal(projectLabel("/home/dev/projects/beta_old"), "Beta");
  assert.equal(projectLabel("/home/dev/projects/work/alpha_app.worktrees/translate-speed"), "Alpha translate speed");
  assert.equal(projectLabel("/home/dev/projects/Prompting.worktrees/duyet-html-ca-thu-muc"), "Prompting duyet html ca thu muc");
  assert.equal(projectLabel("/tmp/khac"), "khac");
});

test("auto title: project plus the prompt's first sentence, cut at a word", () => {
  assert.equal(
    autoTitle("/home/dev/projects/beta_old", "Việc mới (Huy báo lỗi): đổi model của Beta ở trang localhost thì desktop vẫn dùng model cũ. Tìm nguồn."),
    "Beta - đổi model của Beta ở trang localhost thì desktop vẫn dùng…",
  );
  const long = autoTitle("/home/dev/projects/Prompting", "a ".repeat(80));
  assert.ok(long.length <= "Prompting - ".length + 61 && long.endsWith("…"));
  assert.equal(autoTitle("/home/dev/projects/beta_old", ""), "Beta");
  assert.equal(autoTitle("/home/dev/projects/gamma_old", "Sửa bản đồ", "claude"), "claude - Gamma - Sửa bản đồ");
  assert.equal(autoTitle("/home/dev/projects/mini-projects/pub", "", "agy"), "agy - Mini projects pub");
});

test("explicit titles are trimmed, empty means automatic", () => {
  assert.equal(cleanTitle("  Giao diện   mới "), "Giao diện mới");
  assert.equal(cleanTitle(""), null);
  assert.equal(cleanTitle(3), null);
  assert.equal(cleanTitle("Prompting · Thêm mẫu"), "Prompting - Thêm mẫu");
  assert.equal(cleanTitle("Baton · Đầu não · làm tiếp"), "Baton - Đầu não - làm tiếp");
  assert.equal(cleanTitle("Sửa v1.2. Xong"), "Sửa v1.2. Xong");
  assert.equal(cleanTitle("A·B"), "A·B");
});
