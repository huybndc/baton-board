import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

// Everything lives in a temp folder, HOME included: no real login folder is ever named or opened.
const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "baton-accounts-")));
process.env.HOME = tmp;
process.env.BATON_HOME = path.join(tmp, "baton");
process.env.BATON_TMUX_SOCKET = `baton-accounts-test-${process.pid}`;
process.env.BATON_KERNEL_RELEASE = "6.6.0-microsoft-standard-WSL2";
for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "BATON_AGY_CONVERSATIONS", "BATON_AGY_SETTINGS"]) delete process.env[name];

const { parseAccounts, loginEnv, loginArgs, quotaFile } = await import("../src/accounts.ts");
const { agentStatus, loadPolicy, loadRules, pickLogin, writePatch } = await import("../src/policy.ts");
const { standingPercent, writeReading } = await import("../src/quota.ts");
const { agentArgv } = await import("../src/agents.ts");
const { claudeProjectDir, policyFile, rateLimitFile } = await import("../src/paths.ts");
const { printArgv } = await import("../src/jobs.ts");
const { createServer } = await import("../src/server.ts");

let baton = process.env.BATON_HOME;
const quotaLimited = path.join(tmp, ".claude-limited");
const own = path.join(tmp, ".claude-rieng");
const agy2 = path.join(tmp, ".gemini-acc2");
const codex2 = path.join(tmp, ".codex-acc2");
const seen = path.join(tmp, "seen");

const ACCOUNTS = [
  { agent: "claude", id: "limited", label: "Hạn chế quota", home: "~/.claude-limited" },
  { agent: "claude", id: "rieng", home: own, quotaLimited: false },
  { agent: "antigravity", id: "acc2", label: "Acc 2", home: agy2 },
  { agent: "codex", id: "acc2", home: codex2 },
];

const writePolicy = (body: object = { accounts: ACCOUNTS }): void => {
  mkdirSync(baton, { recursive: true });
  writeFileSync(policyFile(), JSON.stringify(body));
};
const HOUR = 3600_000;
const limits = (five: number, week: number, resetsIn_ms = HOUR) => {
  const resetsAt_sec = Math.floor((Date.now() + resetsIn_ms) / 1000);
  return { fiveHour: { usedPercentage: five, resetsAt_sec }, sevenDay: { usedPercentage: week, resetsAt_sec } };
};
const loginOf = (agent: "claude" | "codex" | "antigravity", id: string | null) => loadPolicy().logins[agent].find((l) => l.accountId === id)!;
const meter = (id: string | null, five: number, week: number, age_ms = 0, resetsIn_ms = HOUR): void =>
  writeReading("claude", limits(five, week, resetsIn_ms), Date.now() - age_ms, quotaFile(loginOf("claude", id)));
const picked = (agent: "claude" | "codex" | "antigravity", account: string | null = null): string => {
  const r = pickLogin(agent, account);
  return r.ok ? r.login.key : `${r.status} ${r.error}`;
};

const savedPath = process.env.PATH ?? "";
let server: ReturnType<typeof createServer>;
let base = "";

before(async () => {
  for (const dir of [quotaLimited, own, agy2, codex2, seen, path.join(tmp, ".codex")]) mkdirSync(dir, { recursive: true });
  const bin = path.join(tmp, "bin");
  mkdirSync(bin);
  // each fake agent leaves what it was started with in seen/<session id>
  const record = `printf '%s\\n' "claude=\${CLAUDE_CONFIG_DIR-unset}" "codex=\${CODEX_HOME-unset}" "home=$HOME" "args=$*" > ${JSON.stringify(seen)}/$BATON_SESSION_ID`;
  writeFileSync(path.join(bin, "claude"), `#!/bin/sh\n${record}\nexec cat\n`, { mode: 0o755 });
  writeFileSync(path.join(bin, "agy"), `#!/bin/sh\n${record}\nexec cat\n`, { mode: 0o755 });
  // `app-server` answers with the percentage written in the login folder it was pointed at
  writeFileSync(
    path.join(bin, "codex"),
    `#!/bin/sh
if [ "$1" = app-server ]; then
  p=$(cat "\${CODEX_HOME:-$HOME/.codex}/fake-percent") || exit 0
  printf '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":%s,"windowDurationMins":300}}}}\\n' "$p"
  exec sleep 5
fi
${record}
exec cat
`,
    { mode: 0o755 },
  );
  process.env.PATH = `${bin}:${savedPath}`;
  // keeps the private tmux server up between sessions
  execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "-f", "/dev/null", "new-session", "-d", "-s", "anchor", "sleep 600"]);
  server = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

beforeEach(() => {
  // Probe throttling is keyed by cache path and survives deleting the file.
  baton = mkdtempSync(path.join(tmp, "baton-state-"));
  process.env.BATON_HOME = baton;
  writePolicy();
});

after(() => {
  server.close();
  process.env.PATH = savedPath;
  try {
    execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "kill-server"], { stdio: "ignore" });
  } catch {
    // already stopped
  }
  rmSync(tmp, { recursive: true, force: true });
});

const api = async (method: string, p: string, body?: unknown) => {
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: (await r.json()) as Record<string, any> };
};

async function startedWith(id: string): Promise<Record<string, string>> {
  const file = path.join(seen, id);
  for (let i = 0; i < 100 && !(existsSync(file) && readFileSync(file, "utf8").includes("args=")); i++) await new Promise((r) => setTimeout(r, 50));
  return Object.fromEntries(readFileSync(file, "utf8").trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
}

test("accounts: list order, the own login's place, bad entries said and left out", () => {
  const first = parseAccounts(ACCOUNTS);
  assert.deepEqual(first.errors, []);
  assert.deepEqual(first.logins.claude.map((l) => [l.key, l.label, l.quotaLimited]), [
    ["claude", "claude", false],
    ["claude:limited", "claude - Hạn chế quota", true],
    ["claude:rieng", "claude - rieng", false],
  ]);
  assert.equal(first.logins.claude[1].home, quotaLimited);
  assert.deepEqual(first.logins.copilot.map((l) => l.key), ["copilot"]);
  const moved = parseAccounts([ACCOUNTS[0], { agent: "claude" }]);
  assert.deepEqual(moved.logins.claude.map((l) => l.key), ["claude:limited", "claude"]);

  const bad = parseAccounts([
    { agent: "claude", id: "default", home: "/x" },
    { agent: "claude", id: "Bad Id", home: "/x" },
    { agent: "claude", id: "rel", home: "relative/dir" },
    { agent: "claude", id: "same", home: "~/.claude" },
    { agent: "claude", id: "a", home: "/y" },
    { agent: "claude", id: "a", home: "/z" },
    { agent: "claude", id: "b", home: "/y/" },
    { agent: "copilot", id: "c", home: "/c" },
    { agent: "gpt", id: "d", home: "/d" },
    { agent: "claude", home: "/e" },
  ]);
  assert.equal(bad.errors.length, 9);
  assert.deepEqual(bad.logins.claude.map((l) => l.key), ["claude", "claude:a"]);
  assert.equal(parseAccounts("nope").errors.length, 1);

  process.env.BATON_KERNEL_RELEASE = "24.1.0-darwin";
  try {
    const mac = parseAccounts(ACCOUNTS);
    assert.deepEqual(mac.logins.antigravity.map((l) => l.key), ["antigravity"]);
    assert.match(mac.errors.join(), /only supported on Linux/);
    process.env.BATON_KERNEL_RELEASE = "7.0.0-44-generic";
    const mint = parseAccounts(ACCOUNTS);
    assert.deepEqual(mint.errors, []);
    assert.ok(mint.logins.antigravity.some((l) => l.accountId === "acc2"));
  } finally {
    process.env.BATON_KERNEL_RELEASE = "6.6.0-microsoft-standard-WSL2";
  }
});

test("accounts: environment and arguments per login; the own login adds nothing", () => {
  const mine = loginOf("claude", null);
  assert.deepEqual([loginEnv(mine), loginArgs(mine), quotaFile(mine)], [{}, [], rateLimitFile()]);
  const limited = loginOf("claude", "limited");
  assert.deepEqual(loginEnv(limited), { CLAUDE_CONFIG_DIR: quotaLimited });
  assert.notEqual(quotaFile(limited), quotaFile(loginOf("claude", "rieng")));
  assert.deepEqual(loginEnv(loginOf("codex", "acc2")), { CODEX_HOME: codex2 });
  const agy = loginOf("antigravity", "acc2");
  assert.deepEqual(loginEnv(agy), { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" });
  assert.deepEqual(loginEnv(loginOf("antigravity", null)), {});
  assert.deepEqual(agentArgv("antigravity", "x", "go", null, agy), ["agy", `--gemini_dir=${agy2}`, "--model", "gemini-4-neon-medium", "--dangerously-skip-permissions", "--prompt-interactive", "go"]);
  assert.deepEqual(printArgv("antigravity", "go", agy)!.slice(0, 4), ["agy", `--gemini_dir=${agy2}`, "-p", "go"]);
  assert.ok(agentArgv("claude", "x", "", null, limited).join(" ").includes(JSON.stringify(quotaFile(limited)).slice(1, -1)));
  assert.ok(!agentArgv("claude", "x", "", null, mine).join(" ").includes("rate-limits"));
});

test("statusline: each login's reading goes to its own cache", () => {
  const script = fileURLToPath(new URL("../bin/statusline.ts", import.meta.url));
  const say = (percent: number, ...args: string[]) =>
    execFileSync(process.execPath, [script, ...args], { input: JSON.stringify({ rate_limits: { five_hour: { used_percentage: percent } } }), env: process.env });
  const limited = loginOf("claude", "limited");
  say(11);
  say(47, quotaFile(limited));
  assert.equal(agentStatus("claude").fiveHour, 11);
  assert.equal(agentStatus("claude", loadRules(), new Date(), limited).fiveHour, 47);
});

test("policy: old per-agent data reads as before and survives writes", () => {
  const old = { order: ["codex"], maxChildren: 2, agents: { claude: { threshold: 70, standby: true, models: { light: "x" } }, codex: { threshold: 99, manualPercent: 12 }, "codex:acc2": { standby: true } } };
  writePolicy(old);
  let p = loadPolicy();
  assert.deepEqual([p.rules.claude.threshold, p.rules.claude.standby, p.rules.codex.threshold, p.rules.codex.manualPercent], [70, true, 80, 12]);
  assert.deepEqual(Object.values(p.logins).map((l) => l.length), [1, 1, 1, 1]);
  writePatch({ claude: { standby: false } });
  const saved = JSON.parse(readFileSync(policyFile(), "utf8"));
  assert.deepEqual(saved, { ...old, agents: { ...old.agents, claude: { ...old.agents.claude, standby: false } } });
  // the account entry the old backend wrote applies once the account is listed
  writePolicy({ ...saved, accounts: ACCOUNTS });
  p = loadPolicy();
  assert.deepEqual([p.rules["codex:acc2"].standby, p.rules["codex:acc2"].threshold, p.rules["codex:acc2"].manualPercent], [true, 80, null]);
});

test("policy: quotaLimited Claude 50%, own account like Claude, codex accounts capped and never blind", () => {
  writePolicy({ accounts: ACCOUNTS, agents: { claude: { threshold: 95, standby: true, manualPercent: 99 } } });
  const r = loadRules();
  assert.deepEqual([r["claude:limited"].threshold, r["claude:limited"].standby, r["claude:limited"].manualPercent], [50, false, null]);
  assert.equal(r["claude:rieng"].threshold, 95);
  assert.equal(r["antigravity:acc2"].threshold, 90);
  assert.deepEqual([r["codex:acc2"].threshold, r["codex:acc2"].allowUnknown], [80, false]);
  writePolicy({ accounts: ACCOUNTS, agents: { "claude:limited": { threshold: 65 }, "codex:acc2": { threshold: 100, allowUnknown: true } } });
  assert.deepEqual([loadRules()["claude:limited"].threshold, loadRules()["codex:acc2"].threshold, loadRules()["codex:acc2"].allowUnknown], [65, 80, false]);
  writeFileSync(policyFile(), "{broken");
  assert.deepEqual(loadPolicy().logins.claude.map((l) => l.key), ["claude"]);
});

test("pick: first login with quota; the next one when a window reaches its threshold", () => {
  assert.equal(picked("claude"), "claude");
  meter(null, 89, 10);
  assert.equal(picked("claude"), "claude");
  meter(null, 90, 10);
  meter("limited", 49, 49);
  assert.equal(picked("claude"), "claude:limited");
  const r = pickLogin("claude");
  assert.ok(r.ok && /claude is at 90%/.test(r.skipped[0]));
  for (const [five, week] of [[50, 1], [1, 50]]) {
    meter("limited", five, week);
    assert.equal(picked("claude"), "claude:rieng", `5h ${five}%, week ${week}%`);
    assert.match(picked("claude", "limited"), /^409 claude:limited is at 50% .*limit 50%/);
  }
  meter("rieng", 5, 92);
  assert.match(picked("claude"), /^409 no claude account can take work: claude is at 90%.*claude:limited is at 50%.*claude:rieng is at 92%/);
  assert.equal(picked("claude", "default").slice(0, 3), "409");
});

test("pick: an old reading still blocks until its window resets", () => {
  meter(null, 95, 10, 2 * HOUR, HOUR);
  const s = agentStatus("claude");
  assert.deepEqual([s.usedPercent, s.source, s.verdict.ok], [null, "none", false]);
  assert.equal(picked("claude"), "claude:limited");
  meter(null, 95, 10, 2 * HOUR, -60_000);
  assert.equal(standingPercent("claude"), null);
  assert.equal(picked("claude"), "claude");
});

test("pick: order, standby per account, a missing folder, an unknown account", () => {
  writePolicy({ accounts: [ACCOUNTS[0], { agent: "claude" }], agents: {} });
  assert.equal(picked("claude"), "claude:limited");
  writePatch({ "claude:limited": { standby: true } });
  assert.equal(picked("claude"), "claude");
  writePolicy({ accounts: [{ agent: "claude", id: "chua", home: path.join(tmp, "not-there") }], agents: { claude: { standby: true } } });
  assert.match(picked("claude"), /^409 .*claude:chua has no login folder yet/);
  assert.equal(existsSync(path.join(tmp, "not-there")), false);
  assert.match(picked("claude", "ghost"), /^400 no claude account "ghost" \(there is: default, chua\)/);
});

test("API status: one row per login, old fields kept, config errors said", async () => {
  writePolicy({ accounts: [...ACCOUNTS, { agent: "claude", id: "x", home: "rel" }] });
  meter("limited", 20, 30);
  const st = (await api("GET", "/api/baton/status")).json;
  assert.deepEqual(st.order, ["claude", "antigravity", "codex", "copilot"]);
  assert.deepEqual(st.agents.map((a: any) => [a.agent, a.accountId, a.key, a.label]), [
    ["claude", null, "claude", "claude"],
    ["claude", "limited", "claude:limited", "claude - Hạn chế quota"],
    ["claude", "rieng", "claude:rieng", "claude - rieng"],
    ["antigravity", null, "antigravity", "antigravity"],
    ["antigravity", "acc2", "antigravity:acc2", "antigravity - Acc 2"],
    ["codex", null, "codex", "codex"],
    ["codex", "acc2", "codex:acc2", "codex - acc2"],
    ["copilot", null, "copilot", "copilot"],
  ]);
  const limited = st.agents[1];
  assert.deepEqual([limited.fiveHour, limited.sevenDay, limited.usedPercent, limited.threshold, limited.source], [20, 30, 30, 50, "measured"]);
  assert.equal(st.agents[0].fiveHour, null);
  assert.match(st.configErrors[0], /home must be an absolute path/);
});

test("API Standby records each measured week and status releases only the login that rolled over", async () => {
  const capped1 = quotaFile(loginOf("claude", "limited"));
  const current = limits(10, 40);
  const next = limits(10, 5, 7 * 24 * HOUR);
  writeReading("claude", current, Date.now(), capped1);
  writeReading("claude", next);
  const result = await api("PUT", "/api/baton/policy", { agent: "claude", account: "limited", standby: true });
  assert.equal(result.json.standby, true);
  const entries = () => JSON.parse(readFileSync(policyFile(), "utf8")).agents;
  assert.equal(entries()["claude:limited"].standbyResetAt_sec, current.sevenDay.resetsAt_sec);
  await api("PUT", "/api/baton/policy", { allStandby: true });
  assert.equal(entries().claude.standbyResetAt_sec, next.sevenDay.resetsAt_sec);
  writeReading("claude", next, Date.now(), capped1);
  const { agents } = (await api("GET", "/api/baton/status")).json;
  assert.equal(agents.find((a: any) => a.key === "claude:limited").standby, false);
  assert.deepEqual(entries()["claude:limited"], { standby: false });
  assert.equal(entries().claude.standby, true);
  await api("PUT", "/api/baton/policy", { allStandby: false });
  assert.deepEqual(entries().claude, { standby: false });
});

test("API settings: `account` picks the login, null is the own one", async () => {
  const set = await api("PUT", "/api/baton/policy", { agent: "claude", account: "limited", standby: true, threshold: 40 });
  assert.deepEqual([set.status, set.json.key, set.json.standby, set.json.threshold], [200, "claude:limited", true, 40]);
  assert.equal(loadRules().claude.standby, false);
  const own_ = await api("PUT", "/api/baton/policy", { agent: "claude", account: null, threshold: 75 });
  assert.deepEqual([own_.json.key, loadRules().claude.threshold, loadRules()["claude:limited"].threshold], ["claude", 75, 40]);
  const manual = await api("PUT", "/api/baton/usage", { agent: "antigravity", account: "acc2", percent: 33 });
  assert.deepEqual([manual.json.key, manual.json.usedPercent, loadRules().antigravity.manualPercent], ["antigravity:acc2", 33, null]);
  assert.equal((await api("PUT", "/api/baton/policy", { agent: "claude", account: "ghost", standby: true })).status, 404);
  assert.equal((await api("PUT", "/api/baton/usage", { agent: "claude", account: "../x", percent: 1 })).status, 400);
  await api("PUT", "/api/baton/policy", { allStandby: true });
  const all = (await api("GET", "/api/baton/status")).json.agents;
  assert.equal(all.length, 8);
  assert.ok(all.every((a: any) => a.standby));
});

test("sessions: the account's folder reaches the agent, meta, report, usage and transcript", async () => {
  meter(null, 99, 1);
  const made = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "claude", cwd: tmp, prompt: "hi" });
  assert.equal(made.status, 200, JSON.stringify(made.json));
  assert.equal(made.json.accountId, "limited");
  assert.match(made.json.skippedAccounts[0], /claude is at 99%/);
  const id = made.json.sessionId as string;
  const env = await startedWith(id);
  assert.deepEqual([env.claude, env.codex, env.home], [quotaLimited, "unset", tmp]);
  assert.ok(env.args.includes(quotaFile(loginOf("claude", "limited"))));
  const meta = JSON.parse(readFileSync(path.join(baton, "baton-core-sessions.json"), "utf8"))[id];
  assert.deepEqual([meta.accountId, meta.home], ["limited", quotaLimited]);

  const dir = claudeProjectDir(tmp, quotaLimited);
  mkdirSync(dir, { recursive: true });
  const lines = [
    { type: "user", message: { content: "hỏi" } },
    { type: "assistant", message: { id: "m1", content: [{ type: "text", text: "Từ Tài khoản hạn chế quota." }], usage: { input_tokens: 4, output_tokens: 5 } } },
  ];
  writeFileSync(path.join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n"));
  // the session is read from its own folder even after the account leaves the config
  writePolicy({});
  const usage = (await api("GET", `/api/session/${id}/usage`)).json;
  assert.deepEqual([usage.accountId, usage.total, usage.source], ["limited", 9, path.join(dir, `${id}.jsonl`)]);
  const report = (await api("GET", `/api/session/${id}/report`)).json;
  assert.deepEqual([report.accountId, report.usage.total, report.final], ["limited", 9, "Từ Tài khoản hạn chế quota."]);
  assert.equal((await api("GET", `/api/transcript/view?session=${id}`)).json.view.status, "ok");
  assert.equal((await api("GET", "/api/sessions/active")).json.sessions.find((s: any) => s.id === id).accountId, "limited");
  await api("DELETE", `/api/sessions/${id}`);
});

test("sessions: the own login gets no variable, even after an account session", async () => {
  const first = (await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "claude", cwd: tmp, account: "rieng" })).json;
  assert.equal((await startedWith(first.sessionId)).claude, own);
  const second = (await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "claude", cwd: tmp })).json;
  assert.equal(second.accountId, null);
  assert.equal("skippedAccounts" in second, false);
  assert.equal((await startedWith(second.sessionId)).claude, "unset");
  const named = (await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "claude", cwd: tmp, account: "default" })).json;
  assert.equal(named.accountId, null);
  for (const s of [first, second, named]) await api("DELETE", `/api/sessions/${s.sessionId}`);
});

test("sessions: refused when no login may work; nothing is created", async () => {
  for (const id of [null, "limited", "rieng"]) meter(id, 99, 99);
  const all = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "claude", cwd: tmp });
  assert.equal(all.status, 409);
  assert.match(all.json.error, /no claude account can take work: .*claude:limited.*claude:rieng/);
  assert.equal((await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "claude", cwd: tmp, account: "limited" })).status, 409);
  assert.equal((await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "claude", cwd: tmp, account: "ghost" })).status, 400);
  assert.equal((await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "claude", cwd: tmp, account: 5 })).status, 400);
  assert.equal((await api("POST", "/api/jobs", { agent: "claude", cwd: tmp, prompt: "x" })).status, 409);
  assert.deepEqual((await api("GET", "/api/sessions/active")).json.sessions, []);
});

test("sessions: antigravity account gets its folder for the flag, trust and usage", async () => {
  writePatch({ antigravity: { standby: true } });
  const cli = path.join(agy2, "antigravity-cli");
  mkdirSync(path.join(cli, "conversations"), { recursive: true });
  writeFileSync(path.join(cli, "settings.json"), "{}");
  const made = (await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "antigravity", cwd: seen, trust: true })).json;
  assert.deepEqual([made.accountId, made.trusted], ["acc2", true]);
  const env = await startedWith(made.sessionId);
  assert.ok(env.args.startsWith(`--gemini_dir=${agy2} `));
  assert.equal(env.home, tmp);
  assert.deepEqual(JSON.parse(readFileSync(path.join(cli, "settings.json"), "utf8")).trustedWorkspaces, [seen]);
  const db = new DatabaseSync(path.join(cli, "conversations", "conv-acc2.db"));
  db.exec("create table gen_metadata (idx integer, data blob); create table steps (idx integer, step_type integer, step_payload blob)");
  db.prepare("insert into gen_metadata values (0, ?)").run(Uint8Array.from([10, 6, 34, 4, 16, 7, 24, 3])); // 1.4: input 7, output 3
  db.prepare("insert into steps values (0, 14, ?)").run(Buffer.from(`file://${seen}\n`));
  db.close();
  const usage = (await api("GET", `/api/session/${made.sessionId}/usage`)).json;
  assert.deepEqual([usage.total, usage.source], [10, "conv-acc2"]);
  await api("DELETE", `/api/sessions/${made.sessionId}`);
});

test("API status: first request measures Codex per login before any session starts", async () => {
  writeFileSync(path.join(tmp, ".codex", "fake-percent"), "12");
  const status = await api("GET", "/api/baton/status");
  const codex = status.json.agents.filter((row: any) => row.agent === "codex");
  assert.deepEqual(codex.map((row: any) => [row.key, row.usedPercent, row.source, row.blockCode, row.verdict.ok]), [
    ["codex", 12, "measured", null, true],
    ["codex:acc2", null, "none", "no-reading", false],
  ]);
});

test("sessions: codex reads each login's windows and moves to the next at 80%", async () => {
  writeFileSync(path.join(tmp, ".codex", "fake-percent"), "81");
  writeFileSync(path.join(codex2, "fake-percent"), "12");
  const made = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "codex", cwd: tmp });
  assert.equal(made.status, 200, JSON.stringify(made.json));
  assert.equal(made.json.accountId, "acc2");
  const env = await startedWith(made.json.sessionId);
  assert.deepEqual([env.codex, env.claude], [codex2, "unset"]);
  const rows = (await api("GET", "/api/baton/status")).json.agents.filter((a: any) => a.agent === "codex");
  assert.deepEqual(rows.map((a: any) => [a.key, a.fiveHour, a.verdict.ok]), [["codex", 81, false], ["codex:acc2", 12, true]]);
  await api("DELETE", `/api/sessions/${made.json.sessionId}`);
});

// Huy 2026-12-17: the own Claude login was signed in to Capped A, and its sessions spent the account owner's quota unguarded.
import { dropOwnLoginOnQuotaLimited as dropOwn, ownClaudeLoginDropped as ownDropped, parseAccounts as parseForOwn, claudeAccountId as accountIdOf } from "../src/accounts.ts";
import { loadPolicy as loadForOwn, pickLogin as pickForOwn } from "../src/policy.ts";

function ownCase(ownUuid: string, accounts: (capped1: string) => unknown[]) {
  const home = mkdtempSync(path.join(os.tmpdir(), "own-"));
  const capped1 = mkdtempSync(path.join(os.tmpdir(), "acc-capped1-"));
  writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: ownUuid, emailAddress: "x@y" } }));
  writeFileSync(path.join(capped1, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "uuid-capped1" } }));
  const parsed = parseForOwn(accounts(capped1));
  const why = dropOwn(parsed.logins, (l) => accountIdOf(l, home));
  return { ...parsed, why, capped1 };
}

test("own Claude login signed in to a quotaLimited account is taken out, with the reason", () => {
  const { logins, why } = ownCase("uuid-capped1", (capped1) => [{ agent: "claude", id: "capped1", label: "Capped A", home: capped1 }]);
  assert.equal(ownDropped(logins), true);
  assert.deepEqual(logins.claude.map((l) => l.key), ["claude:capped1"]);
  assert.match(why ?? "", /Capped A/);
});

test("own Claude login on its own account stays", () => {
  const { logins, why } = ownCase("uuid-huy", (capped1) => [{ agent: "claude", id: "capped1", label: "Capped A", home: capped1 }]);
  assert.equal(ownDropped(logins), false);
  assert.equal(why, null);
});

test("a non-quotaLimited account with the same sign-in keeps the own login", () => {
  const { logins } = ownCase("uuid-capped1", (capped1) => [{ agent: "claude", id: "capped1", home: capped1, quotaLimited: false }]);
  assert.equal(ownDropped(logins), false);
});

test("with the own login out, nothing picks it: the default name is refused and an open pick gets the guarded account", () => {
  const { logins, why, capped1 } = ownCase("uuid-capped1", (dir) => [{ agent: "claude", id: "capped1", label: "Capped A", home: dir }]);
  const dir = mkdtempSync(path.join(os.tmpdir(), "pol-"));
  const file = path.join(dir, "baton-policy.json");
  writeFileSync(file, JSON.stringify({ accounts: [{ agent: "claude", id: "capped1", label: "Capped A", home: capped1 }] }));
  const policy = { ...loadForOwn(file), logins, errors: [why!] };
  const named = pickForOwn("claude", "default", policy);
  assert.equal(named.ok, false);
  const open = pickForOwn("claude", null, policy);
  if (open.ok) assert.equal(open.login.key, "claude:capped1");
});
