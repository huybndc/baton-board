import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const SCRIPT = path.resolve(import.meta.dirname, "../bin/check_mockup.py");

test("check_mockup.py rejects bare wireframe HTML mockups without Baton tokens or styled inputs", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "baton-mockup-bad-"));
  try {
    const file = path.join(dir, "laptop-01-wireframe.html");
    writeFileSync(file, `<!doctype html><style>body{background:#1f1f1f;color:#e8e8e8}</style><input type="file">`);
    let failed = false;
    let stderr = "";
    try {
      execFileSync("python3", [SCRIPT, file], { encoding: "utf8", stdio: "pipe" });
    } catch (e: unknown) {
      failed = true;
      stderr = String((e as { stderr?: string }).stderr ?? "");
    }
    assert.equal(failed, true);
    assert.match(stderr, /CHẶN mockup sơ sài/);
    assert.match(stderr, /thiếu token thiết kế Baton/);
    assert.match(stderr, /input type="file"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check_mockup.py accepts Baton mockup using --ln-* tokens and theme support", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "baton-mockup-ok-"));
  try {
    const file = path.join(dir, "laptop-01-baton.html");
    writeFileSync(
      file,
      `<!doctype html><html data-theme="light"><style>:root{--ln-bg:#fff;--ln-surface:#f7f7f8;--ln-text:#111;--ln-border:#e2e4e8;--ln-accent:#2563eb}</style><input type="file" hidden><button>Đính kèm</button></html>`,
    );
    const out = execFileSync("python3", [SCRIPT, file], { encoding: "utf8" });
    assert.match(out, /^OK/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
