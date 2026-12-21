import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  acpDriverFor,
  findAcpAgent,
  listAcpAgentsWithStatus,
  removeAcpAgent,
  upsertAcpAgent,
  validateAcpAgent,
} from "../src/acpAgents.ts";

test("validateAcpAgent rejects reserved ids and accepts OpenCode with DeepSeek model", () => {
  assert.equal(validateAcpAgent({ id: "claude", name: "Claude", bin: "claude", argv: [] }).ok, false);
  assert.equal(validateAcpAgent({ name: "Bad Bin", bin: "opencode acp", argv: [] }).ok, false);
  const ok = validateAcpAgent({
    name: "OpenCode",
    bin: "opencode",
    argv: ["acp"],
    model: "deepseek/deepseek-chat",
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.entry.id, "opencode");
    assert.equal(ok.entry.model, "deepseek/deepseek-chat");
    assert.deepEqual(ok.entry.argv, ["acp"]);
  }
});

test("upsertAcpAgent, findAcpAgent, removeAcpAgent and acpDriverFor persist cleanly", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "baton-pub-acp-"));
  const file = path.join(tmp, "acp-agents.json");

  const saved = upsertAcpAgent(
    { name: "OpenCode", bin: "node", argv: ["-v"], model: "deepseek/deepseek-reasoner" },
    file,
  );
  assert.equal(saved.ok, true);
  if (saved.ok) {
    assert.equal(saved.entry.installed, true);
    assert.ok(saved.entry.binPath);
  }

  assert.equal(listAcpAgentsWithStatus(file).length, 1);
  assert.equal(findAcpAgent("opencode", file)?.model, "deepseek/deepseek-reasoner");
  assert.ok(acpDriverFor("opencode", file));

  assert.equal(removeAcpAgent("opencode", file), true);
  assert.equal(findAcpAgent("opencode", file), null);
  assert.equal(acpDriverFor("opencode", file), null);

  fs.rmSync(tmp, { recursive: true, force: true });
});
