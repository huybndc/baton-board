import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const tmp = mkdtempSync(path.join(os.tmpdir(), "baton-usage-"));
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
process.env.BATON_AGY_CONVERSATIONS = path.join(tmp, "agy");
const { protoVarints, agyUsage, findAgyConversation, claudeUsage, sessionUsage } = await import("../src/usage.ts");
const { claudeProjectDir } = await import("../src/paths.ts");

// protobuf helpers: field f, varint v / length-delimited bytes
const vi = (n: number): number[] => { const o: number[] = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 0x80; o.push(b); } while (n); return o; };
const fv = (f: number, v: number): number[] => [...vi(f * 8), ...vi(v)];
const fb = (f: number, b: number[]): number[] => [...vi(f * 8 + 2), ...vi(b.length), ...b];

test("protobuf varints by path", () => {
  const msg = Uint8Array.from(fb(1, fb(4, [...fv(2, 15664), ...fv(3, 300), ...fv(9, 70000)])));
  const f = protoVarints(msg);
  assert.equal(f.get("1.4.2"), 15664);
  assert.equal(f.get("1.4.9"), 70000);
  assert.equal(protoVarints(Uint8Array.from([0x08])).size, 0); // truncated: no throw
});

test("antigravity: sums gen_metadata, finds the conversation by cwd", () => {
  const dir = process.env.BATON_AGY_CONVERSATIONS as string;
  mkdirSync(dir, { recursive: true });
  const mk = (name: string, cwd: string, rows: number[][]) => {
    const db = new DatabaseSync(path.join(dir, `${name}.db`));
    db.exec("create table gen_metadata (idx integer, data blob, size integer); create table steps (idx integer, step_payload blob)");
    for (const r of rows) db.prepare("insert into gen_metadata values (0, ?, 0)").run(Uint8Array.from(fb(1, fb(4, [...fv(2, r[0]), ...fv(3, r[1]), ...fv(9, r[2])]))));
    db.prepare("insert into steps values (0, ?)").run(Buffer.from(`workspace ${cwd} here`));
    db.close();
  };
  mk("conv-a", "/w/one", [[100, 10, 5], [200, 20, 0]]);
  mk("conv-b", "/w/two", [[1, 1, 1]]);
  const f = findAgyConversation("/w/one", 0);
  assert.equal(path.basename(f ?? ""), "conv-a.db");
  const u = agyUsage(f as string);
  assert.deepEqual([u.input, u.output, u.thinking, u.calls, u.total], [300, 30, 5, 2, 335]);
  assert.equal(findAgyConversation("/w/none", 0), null);
  assert.equal(findAgyConversation("/w/one", Date.now() + 3_600_000), null); // older than the session
});

test("claude: transcript usage, each message once", () => {
  const cwd = tmp;
  const d = claudeProjectDir(cwd);
  mkdirSync(d, { recursive: true });
  const id = "11111111-1111-4111-8111-111111111111";
  const line = (mid: string, u: object) => JSON.stringify({ type: "assistant", message: { id: mid, usage: u } });
  writeFileSync(path.join(d, `${id}.jsonl`), [line("m1", { input_tokens: 5, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 }), line("m1", { input_tokens: 5, output_tokens: 50 }), line("m2", { input_tokens: 1, output_tokens: 9 }), "{bad"].join("\n"));
  const u = claudeUsage(id, cwd);
  assert.deepEqual([u.calls, u.input, u.output, u.cache_read, u.cache_write, u.total], [2, 6, 59, 1000, 200, 265]);
  assert.equal(sessionUsage(id, "codex", cwd, 0), null);
  assert.equal(claudeUsage("22222222-2222-4222-8222-222222222222", cwd).calls, 0);
});
