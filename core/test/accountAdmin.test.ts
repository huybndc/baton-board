import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";

// Everything lives in a temp folder, HOME included: no real login folder or policy file is touched.
const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), "baton-account-admin-")));
process.env.HOME = tmp;
process.env.BATON_HOME = path.join(tmp, "baton");
process.env.BATON_TMUX_SOCKET = `baton-account-admin-test-${process.pid}`;
process.env.BATON_KERNEL_RELEASE = "6.6.0-microsoft-standard-WSL2";
process.env.BATON_LOGIN_CHECKS = "off";
process.env.LOGOUTS = path.join(tmp, "logouts.txt");
for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE"]) delete process.env[name];

const { createServer } = await import("../src/server.ts");
const { policyFile } = await import("../src/paths.ts");
const { loadPolicy, pickLogin } = await import("../src/policy.ts");
const { accountsRoot, idFromLabel, loginUrlOn, removable } = await import("../src/accountAdmin.ts");
const { forgetAllChecks, parseCheck, rememberCheck } = await import("../src/identity.ts");
const tmux = await import("../src/tmux.ts");

const baton = process.env.BATON_HOME;
const manual = path.join(tmp, ".claude-manual");
const defaultClaude = path.join(tmp, ".claude");

/** What Huy's file looks like: an account with its own threshold, other agents' rules. */
const HUY_LIKE = {
  agents: { codex: { threshold: 80, standby: false }, "claude:manual": { threshold: 65, standby: false } },
  accounts: [{ agent: "claude", id: "manual", label: "Manual", home: "~/.claude-manual", quotaLimited: true }, { agent: "claude" }],
  somethingElse: { kept: true },
};

const writePolicy = (body: object = HUY_LIKE): void => {
  mkdirSync(baton, { recursive: true });
  writeFileSync(policyFile(), JSON.stringify(body));
};
const readPolicy = (): Record<string, any> => JSON.parse(readFileSync(policyFile(), "utf8"));
const login = (home: string, email: string): void => writeFileSync(path.join(home, "fake-login"), email);

let server: ReturnType<typeof createServer>;
let base = "";
const savedPath = process.env.PATH ?? "";

before(async () => {
  const bin = path.join(tmp, "bin");
  mkdirSync(bin);
  writeFileSync(
    path.join(bin, "claude"),
    `#!/bin/sh
d="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
if [ "$1" = auth ] && [ "$2" = status ]; then
  if [ -f "$d/fake-login" ]; then printf '{"loggedIn":true,"authMethod":"claude.ai","email":"%s","subscriptionType":"pro"}\\n' "$(cat "$d/fake-login")"; exit 0; fi
  printf '{"loggedIn":false}\\n'; exit 1
fi
if [ "$1" = auth ] && [ "$2" = logout ]; then [ -f "$d/refuse-logout" ] && exit 2; echo "claude $d" >> "$LOGOUTS"; exit 0; fi
echo "env HOME=$HOME CLAUDE_CONFIG_DIR=\${CLAUDE_CONFIG_DIR-unset} BROWSER=\${BROWSER-unset}"
echo "Browser didn't open? Use the url below to sign in:"
echo "https://claude.com/cai/oauth/authorize?code=true&state=abc"
exec cat
`,
    { mode: 0o755 },
  );
  writeFileSync(
    path.join(bin, "codex"),
    `#!/bin/sh
d="\${CODEX_HOME:-$HOME/.codex}"
if [ "$1" = app-server ]; then exit 1; fi
if [ "$1" = login ] && [ "$2" = status ]; then
  if [ -f "$d/fake-login" ]; then echo "Logged in using ChatGPT"; exit 0; fi
  echo "Not logged in"; exit 1
fi
if [ "$1" = logout ]; then echo "codex $d" >> "$LOGOUTS"; exit 0; fi
echo "codex $* in $d"; echo "https://auth.openai.com/oauth/authorize?x=1"; exec cat
`,
    { mode: 0o755 },
  );
  writeFileSync(path.join(bin, "agy"), `#!/bin/sh
case "$*" in
  *logout) echo "agy \${AGY_CLI_FORCE_FILE_TOKEN_STORAGE-unset} $*" >> "$LOGOUTS"; exit 0;;
  *--status) exit 1;;
esac
exec cat
`, { mode: 0o755 });
  writeFileSync(path.join(bin, "copilot"), '#!/bin/sh\n[ "$1" = login ] && [ ! -f "$HOME/refuse-copilot" ]\n', { mode: 0o755 });
  process.env.PATH = `${bin}:${savedPath}`;
  execFileSync("tmux", ["-L", process.env.BATON_TMUX_SOCKET!, "-f", "/dev/null", "new-session", "-d", "-s", "anchor", "sleep 600"]);
  server = createServer().listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

beforeEach(() => {
  for (const s of tmux.loginPanes()) tmux.killSession(s.id);
  for (const s of tmux.listSessions()) tmux.killSession(s.id);
  tmux.clearCache();
  forgetAllChecks();
  rmSync(baton, { recursive: true, force: true });
  rmSync(manual, { recursive: true, force: true });
  rmSync(defaultClaude, { recursive: true, force: true });
  rmSync(process.env.LOGOUTS!, { force: true });
  mkdirSync(manual, { recursive: true });
  mkdirSync(defaultClaude, { recursive: true });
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

async function waitFor<T>(fn: () => Promise<T | null | undefined> | T | null | undefined, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
}

test("ids from labels; sign-in links; status parsing keeps only yes/no, email, plan", () => {
  assert.equal(idFromLabel("Acc C"), "acc-c");
  assert.equal(idFromLabel("Capped 2"), "capped-2");
  assert.equal(idFromLabel("Đặng"), "dang");
  assert.equal(idFromLabel("!!!"), "acc");
  assert.equal(idFromLabel("default"), "acc");
  assert.equal(loginUrlOn("x\nhttp://localhost:1455/cb\nopen https://auth.openai.com/a?b=1.\n"), "https://auth.openai.com/a?b=1");
  assert.equal(loginUrlOn("nothing here"), null);
  assert.deepEqual(parseCheck("claude", 0, '{"loggedIn":true,"email":"a@b.c","subscriptionType":"max","accessToken":"secret"}'), { loggedIn: true, email: "a@b.c", plan: "max" });
  assert.deepEqual(parseCheck("claude", 1, '{"loggedIn":false}'), { loggedIn: false });
  assert.deepEqual(parseCheck("claude", null, ""), { loggedIn: null });
  assert.deepEqual(parseCheck("codex", 0, "Logged in using ChatGPT\n"), { loggedIn: true, plan: "ChatGPT" });
  assert.deepEqual(parseCheck("codex", 1, "Not logged in\n"), { loggedIn: false });
  assert.deepEqual(parseCheck("codex", 0, "something else\n"), { loggedIn: null });
  assert.deepEqual(parseCheck("antigravity", 1, "please log in"), { loggedIn: false });
});

test("add: own folder (0700, marked), pending only, every other entry of the file kept", async () => {
  const r = await api("POST", "/api/accounts", { agent: "claude", label: "Acc C", quotaLimited: true });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.accountId, "acc-c");
  assert.equal(r.json.home, path.join(accountsRoot(), "claude-acc-c"));
  assert.equal(statSync(r.json.home).mode & 0o777, 0o700);
  assert.ok(existsSync(path.join(r.json.home, ".baton-account")));
  const file = readPolicy();
  assert.deepEqual(file.agents, HUY_LIKE.agents);
  assert.deepEqual(file.accounts, HUY_LIKE.accounts);
  assert.deepEqual(file.somethingElse, { kept: true });
  assert.deepEqual(file.pendingAccounts, [{ agent: "claude", id: "acc-c", label: "Acc C", home: r.json.home, quotaLimited: true }]);
  // not a login any session can get
  assert.deepEqual(loadPolicy().logins.claude.map((l) => l.key), ["claude:manual", "claude"]);
  const status = await api("GET", "/api/baton/status");
  assert.deepEqual(status.json.pendingAccounts.map((p: any) => [p.key, p.loginState]), [["claude:acc-c", "pending"]]);

  const again = await api("POST", "/api/accounts", { agent: "claude", label: "Acc C" });
  assert.equal(again.json.accountId, "acc-c-2");
  const codex = await api("POST", "/api/accounts", { agent: "codex", label: "Phụ", threshold: 95, quotaLimited: false });
  assert.equal(codex.json.accountId, "phu");
  assert.equal(readPolicy().agents["codex:phu"].threshold, 80);
  assert.equal((await api("POST", "/api/accounts", { agent: "copilot", label: "X" })).status, 400);
  assert.equal((await api("POST", "/api/accounts", { agent: "claude", label: "" })).status, 400);
  assert.equal((await api("POST", "/api/accounts", { agent: "claude", label: "x".repeat(25) })).status, 400);
});

test("add: a broken policy file is never overwritten", async () => {
  writeFileSync(policyFile(), "{ not json");
  const r = await api("POST", "/api/accounts", { agent: "claude", label: "Acc C" });
  assert.equal(r.status, 409);
  assert.equal(readFileSync(policyFile(), "utf8"), "{ not json");
});

test("login pane: the account's folder, hidden from session lists, reused, link found, then checked into the list", async () => {
  const { json: acc } = await api("POST", "/api/accounts", { agent: "claude", label: "Acc C" });
  const open = await api("POST", "/api/accounts/claude/acc-c/login", {});
  assert.equal(open.status, 200, JSON.stringify(open.json));
  assert.equal(open.json.reused, false);
  assert.match(open.json.command, /CLAUDE_CONFIG_DIR=.*claude-acc-c claude$/);
  const id = open.json.sessionId as string;
  const screen = await waitFor(async () => {
    const s = (await api("GET", `/api/terminal/${id}/screen`)).json.screen as string | undefined;
    return s?.includes("oauth") ? s : null;
  });
  assert.match(screen, new RegExp(`CLAUDE_CONFIG_DIR=${acc.home} BROWSER=false`));
  assert.deepEqual((await api("GET", "/api/sessions/active")).json.sessions, []);
  assert.deepEqual((await api("GET", "/api/tmux/sessions")).json.sessions, []);
  assert.equal((await api("POST", "/api/accounts/claude/acc-c/login", {})).json.sessionId, id);

  const waiting = await api("POST", "/api/accounts/claude/acc-c/check");
  assert.equal(waiting.json.state, "waiting");
  assert.equal(waiting.json.loginUrl, "https://claude.com/cai/oauth/authorize?code=true&state=abc");
  assert.equal(waiting.json.listed, false);
  // a second check within 5 seconds runs nothing and answers the same
  login(acc.home, "new@example.com");
  assert.equal((await api("POST", "/api/accounts/claude/acc-c/check")).json.state, "waiting");

  await new Promise((r) => setTimeout(r, 5100));
  const ok = await api("POST", "/api/accounts/claude/acc-c/check");
  assert.equal(ok.json.state, "ok", JSON.stringify(ok.json));
  assert.deepEqual(ok.json.identity, { email: "new@example.com", plan: "pro" });
  assert.equal(JSON.stringify(ok.json).includes("secret"), false);
  const file = readPolicy();
  assert.equal(file.pendingAccounts, undefined);
  assert.deepEqual(file.accounts.at(-1), { agent: "claude", id: "acc-c", label: "Acc C", home: acc.home, quotaLimited: true });
  assert.deepEqual(loadPolicy().logins.claude.map((l) => l.key), ["claude:manual", "claude", "claude:acc-c"]);
  const row = (await api("GET", "/api/baton/status")).json.agents.find((a: any) => a.key === "claude:acc-c");
  assert.equal(row.loginState, "ok");
  assert.deepEqual(row.identity, { email: "new@example.com", plan: "pro" });
  assert.equal(row.quotaLimited, true);
  assert.equal(row.threshold, 50);
  assert.equal(row.loginPane, id);
  assert.equal((await api("DELETE", `/api/sessions/${id}`)).json.closed, true);
});

test("check: the same email as another login is a duplicate and is not listed; a dead pane is failed", async () => {
  login(defaultClaude, "me@example.com");
  const { json: acc } = await api("POST", "/api/accounts", { agent: "claude", label: "Acc D" });
  const failed = await api("POST", "/api/accounts/claude/acc-d/check");
  assert.equal(failed.json.state, "failed");
  login(acc.home, "ME@example.com");
  await new Promise((r) => setTimeout(r, 5100));
  const dup = await api("POST", "/api/accounts/claude/acc-d/check");
  assert.equal(dup.json.state, "duplicate");
  assert.equal(dup.json.duplicateOf.key, "claude");
  assert.equal(readPolicy().pendingAccounts.length, 1);
});

test("codex: login runs `codex login`, a device code on request", async () => {
  await api("POST", "/api/accounts", { agent: "codex", label: "Phụ" });
  const open = await api("POST", "/api/accounts/codex/phu/login", { deviceAuth: true });
  assert.match(open.json.command, /CODEX_HOME=.*codex-phu codex login --device-auth$/);
  const screen = await waitFor(async () => {
    const s = (await api("GET", `/api/terminal/${open.json.sessionId}/screen`)).json.screen as string | undefined;
    return s?.includes("login --device-auth in") ? s : null;
  });
  assert.match(screen, /codex-phu/);
});

test("order: only a permutation; the own login gets its entry; other agents and fields kept", async () => {
  writePolicy({
    ...HUY_LIKE,
    accounts: [
      { agent: "codex", id: "x", home: "~/.codex-x", quotaLimited: false, note: "keep" },
      { agent: "claude", id: "manual", label: "Manual", home: "~/.claude-manual", quotaLimited: true },
      { agent: "claude", id: "bad id", home: "/x" },
    ],
  });
  assert.equal((await api("PUT", "/api/accounts/order", { agent: "claude", order: ["manual"] })).status, 400);
  assert.equal((await api("PUT", "/api/accounts/order", { agent: "claude", order: ["manual", "manual"] })).status, 400);
  const r = await api("PUT", "/api/accounts/order", { agent: "claude", order: ["default", "manual"] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(readPolicy().accounts, [
    { agent: "codex", id: "x", home: "~/.codex-x", quotaLimited: false, note: "keep" },
    { agent: "claude" },
    { agent: "claude", id: "manual", label: "Manual", home: "~/.claude-manual", quotaLimited: true },
    { agent: "claude", id: "bad id", home: "/x" },
  ]);
  assert.deepEqual(loadPolicy().logins.claude.map((l) => l.key), ["claude", "claude:manual"]);
  assert.deepEqual(readPolicy().agents, HUY_LIKE.agents);
});

test("patch: label and quotaLimited, the own login too (shown only, its threshold unchanged)", async () => {
  assert.equal((await api("PATCH", "/api/accounts/claude/manual", { label: "Bạn" })).status, 200);
  assert.equal((await api("PATCH", "/api/accounts/claude/default", { quotaLimited: true })).status, 200);
  const file = readPolicy();
  assert.deepEqual(file.accounts, [{ agent: "claude", id: "manual", label: "Bạn", home: "~/.claude-manual", quotaLimited: true }, { agent: "claude", quotaLimited: true }]);
  const rows = (await api("GET", "/api/baton/status")).json.agents.filter((a: any) => a.agent === "claude");
  assert.deepEqual(rows.map((a: any) => [a.key, a.quotaLimited, a.threshold]), [["claude:manual", true, 65], ["claude", true, 90]]);
  assert.equal((await api("PATCH", "/api/accounts/claude/manual", {})).status, 400);
  assert.equal((await api("PATCH", "/api/accounts/claude/nope", { label: "x" })).status, 404);
});

test("remove: never the own login; refused while a session runs; a hand-named folder needs its path repeated", async () => {
  assert.equal((await api("DELETE", "/api/accounts/claude/default")).status, 400);
  const started = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "claude", cwd: tmp, account: "manual" });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  const busy = await api("DELETE", "/api/accounts/claude/manual", { confirmHome: manual });
  assert.equal(busy.status, 409);
  assert.equal(busy.json.code, "busy");
  assert.deepEqual(busy.json.sessions.map((s: any) => s.id), [started.json.sessionId]);
  assert.equal((await api("GET", "/api/accounts/claude/manual/busy")).json.sessions.length, 1);
  assert.equal((await api("GET", "/api/baton/status")).json.agents.find((a: any) => a.key === "claude:manual").activeSessions, 1);
  await api("DELETE", `/api/sessions/${started.json.sessionId}`);

  const unconfirmed = await api("DELETE", "/api/accounts/claude/manual");
  assert.equal(unconfirmed.status, 409);
  assert.equal(unconfirmed.json.code, "confirm-home");
  assert.equal(unconfirmed.json.home, manual);
  assert.ok(existsSync(manual));
  assert.equal((await api("DELETE", "/api/accounts/claude/manual", { confirmHome: "/elsewhere" })).status, 409);

  const done = await api("DELETE", "/api/accounts/claude/manual", { confirmHome: manual });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(existsSync(manual), false);
  assert.ok(existsSync(defaultClaude));
  assert.match(readFileSync(process.env.LOGOUTS!, "utf8"), new RegExp(`claude ${manual}`));
  const file = readPolicy();
  assert.deepEqual(file.accounts, [{ agent: "claude" }]);
  assert.deepEqual(file.agents, { codex: { threshold: 80, standby: false } });
  assert.deepEqual(file.somethingElse, { kept: true });
});

test("remove: a folder Baton made goes without confirmation; a pending one too", async () => {
  const { json: acc } = await api("POST", "/api/accounts", { agent: "claude", label: "Acc E" });
  await api("POST", "/api/accounts/claude/acc-e/login", {});
  const r = await api("DELETE", "/api/accounts/claude/acc-e");
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(existsSync(acc.home), false);
  assert.equal(tmux.loginPanes().length, 0);
  assert.equal(readPolicy().pendingAccounts, undefined);
  assert.ok(existsSync(accountsRoot()));
});

test("remove: HOME, a CLI's own folder, their parents and symbolic links are never deleted", async () => {
  for (const dir of [tmp, defaultClaude, path.join(defaultClaude, "sub"), baton, path.dirname(tmp), "/"]) {
    const r = removable(dir);
    assert.equal(r.ok, false, dir);
  }
  const link = path.join(tmp, ".claude-link");
  symlinkSync(manual, link);
  assert.equal(removable(link).ok, false);
  writePolicy({ accounts: [{ agent: "claude", id: "home", home: tmp }, { agent: "claude", id: "link", home: link }] });
  assert.equal((await api("DELETE", "/api/accounts/claude/home", { confirmHome: tmp })).json.code, "protected");
  assert.equal((await api("DELETE", "/api/accounts/claude/link", { confirmHome: link })).json.code, "protected");
  assert.ok(existsSync(tmp) && existsSync(manual) && existsSync(link));
});

test("sessions: a refusal names each login's block with a code, window and reset time", async () => {
  const resetsAt_sec = Math.floor(Date.now() / 1000) + 3600;
  const { writeReading } = await import("../src/quota.ts");
  const { quotaFile } = await import("../src/accounts.ts");
  const manualLogin = loadPolicy().logins.claude.find((l) => l.accountId === "manual")!;
  writeReading("claude", { fiveHour: { usedPercentage: 70, resetsAt_sec }, sevenDay: { usedPercentage: 10, resetsAt_sec: null } }, Date.now(), quotaFile(manualLogin));
  writeFileSync(policyFile(), JSON.stringify({ ...HUY_LIKE, agents: { ...HUY_LIKE.agents, claude: { standby: true } } }));
  const r = await api("POST", "/api/sessions", { kind: "terminal", openedBy: { agent: "test" }, agent: "claude", cwd: tmp });
  assert.equal(r.status, 409);
  assert.deepEqual(
    r.json.blocked.map((b: any) => [b.key, b.code, b.window ?? null, b.percent ?? null, b.threshold ?? null, b.resetsAt_sec ?? null]),
    [
      ["claude:manual", "over-threshold", "fiveHour", 70, 65, resetsAt_sec],
      ["claude", "standby", null, null, null, null],
    ],
  );
  const row = (await api("GET", "/api/baton/status")).json.agents.find((a: any) => a.key === "claude:manual");
  assert.equal(row.blockCode, "over-threshold");
  assert.equal(row.fiveHourResetsAt_sec, resetsAt_sec);
});

test("pick: a logged-out account is passed over; the own login never is", () => {
  const policy = loadPolicy();
  const manualLogin = policy.logins.claude.find((l) => l.accountId === "manual")!;
  rememberCheck(manualLogin, { loggedIn: false });
  const r = pickLogin("claude", null, policy);
  assert.ok(r.ok);
  assert.equal(r.login.key, "claude");
  assert.deepEqual(r.skips.map((s) => s.code), ["logged-out"]);
  rememberCheck(policy.logins.claude.find((l) => l.accountId === null)!, { loggedIn: false });
  assert.equal(pickLogin("claude", "default", policy).ok, true);
  rememberCheck(manualLogin, { loggedIn: null });
});

test("relogin at the default HOME for all four agents, without account overrides", async () => {
  const commands = { claude: "claude auth login", codex: "codex login", antigravity: "agy login --no-browser", copilot: "copilot login --device-code" };
  for (const [agent, command] of Object.entries(commands)) {
    const r = await api("POST", `/api/accounts/${agent}/default/login`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.command, command);
    if (agent === "claude") {
      const pane = await waitFor(() => tmux.capture(r.json.sessionId)?.includes("BROWSER=false") && tmux.capture(r.json.sessionId));
      assert.match(String(pane), /CLAUDE_CONFIG_DIR=unset/);
      assert.equal(tmux.loginPanes().find(p => p.id === r.json.sessionId)?.cwd, tmp);
    }
  }
  await waitFor(async () => (await api("POST", "/api/accounts/copilot/default/check")).json.state === "ok");
  writeFileSync(path.join(tmp, "refuse-copilot"), "");
  const retry = await api("POST", "/api/accounts/copilot/default/login");
  assert.equal(retry.status, 200);
  await waitFor(async () => (await api("POST", "/api/accounts/copilot/default/check")).json.state === "failed");
  assert.deepEqual(readPolicy(), HUY_LIKE);
});

test("logout targets one login, retains policy and files, rejects unsupported or unknown accounts", async () => {
  const policy = { ...HUY_LIKE, agents: { ...HUY_LIKE.agents, antigravity: { manualPercent: 37, standby: true } }, accounts: [...HUY_LIKE.accounts, { agent: "antigravity", id: "extra", home: manual }] };
  writePolicy(policy);
  for (const [agent, id, command] of [
    ["claude", "default", `claude ${defaultClaude}`], ["claude", "manual", `claude ${manual}`],
    ["codex", "default", `codex ${tmp}/.codex`], ["antigravity", "extra", `agy 1 --gemini_dir=${manual} logout`],
    ["antigravity", "default", "agy unset logout"],
  ]) {
    assert.equal((await api("POST", `/api/accounts/${agent}/${id}/logout`)).status, 200);
    assert.equal(readFileSync(process.env.LOGOUTS!, "utf8").trim().split("\n").at(-1), command);
    const key = id === "default" ? agent : `${agent}:${id}`;
    const row = (await api("GET", "/api/baton/status")).json.agents.find((a: any) => a.key === key);
    assert.equal(row.loginState, "expired");
    assert.deepEqual(readPolicy(), policy);
    assert.ok(existsSync(manual) && existsSync(defaultClaude));
  }
  writeFileSync(path.join(manual, "refuse-logout"), "");
  const account = loadPolicy().logins.claude.find(l => l.accountId === "manual")!;
  rememberCheck(account, { loggedIn: true });
  assert.equal((await api("POST", "/api/accounts/claude/manual/logout")).status, 502);
  const rows = (await api("GET", "/api/baton/status")).json.agents;
  assert.equal(rows.find((a: any) => a.key === account.key).loginState, "ok");
  assert.equal(rows.find((a: any) => a.key === "copilot").canLogout, false);
  assert.deepEqual(readPolicy(), policy);
  assert.equal((await api("POST", "/api/accounts/copilot/default/logout")).status, 400);
  assert.equal((await api("POST", "/api/accounts/codex/missing/logout")).status, 404);
});

test("reopening login after promotion replaces the add-account terminal", async () => {
  const { json: added } = await api("POST", "/api/accounts", { agent: "claude", label: "New" });
  const route = "/api/accounts/claude/new";
  const original = await api("POST", route + "/login");
  login(added.home, "new@example.test");
  assert.equal((await api("POST", route + "/check")).json.state, "ok");
  const reopened = await api("POST", route + "/login");
  assert.equal(reopened.json.reused, false);
  assert.notEqual(reopened.json.sessionId, original.json.sessionId);
  assert.match(reopened.json.command, /claude auth login$/);
  assert.equal(tmux.hasSession(original.json.sessionId), false);
});

test("logout warning counts an active chat only for its own account", async () => {
  // A filter alone still needs readings. Explicit Claude + account is allowed without them.
  const request = { openedBy: { agent: "test" }, account: "manual", cwd: tmp, prompt: "test" };
  assert.equal((await api("POST", "/api/chat/sessions", request)).status, 409, "no reading for the quotaLimited account");
  const named = await api("POST", "/api/chat/sessions", { ...request, agent: "claude" });
  assert.equal(named.status, 200, JSON.stringify(named.json));
  await api("DELETE", `/api/chat/sessions/${named.json.sessionId}`);
  const { writeReading } = await import("../src/quota.ts");
  const { quotaFile } = await import("../src/accounts.ts");
  const window = {usedPercentage: 20, resetsAt_sec: Date.now()/1000 + 3600};
  writeReading("claude", { fiveHour: window, sevenDay: window }, Date.now(), quotaFile(loadPolicy().logins.claude[0]));
  const chat = await api("POST", "/api/chat/sessions", request);
  assert.equal(chat.status, 200, JSON.stringify(chat.json));
  try {
    const rows = (await api("GET", "/api/baton/status")).json.agents;
    assert.equal(rows.find((a: any) => a.key === "claude:manual").activeSessions, 1);
    assert.equal(rows.find((a: any) => a.key === "claude").activeSessions, 0);
  } finally {
    await api("DELETE", `/api/chat/sessions/${chat.json.sessionId}`);
  }
});

test("default login uses the core HOME even when the tmux server has stale account overrides", async () => {
  const staleHome = path.join(tmp, "old-home");
  mkdirSync(staleHome, { recursive: true });
  tmux.tmux(["set-environment", "-g", "HOME", staleHome]);
  tmux.tmux(["set-environment", "-g", "CLAUDE_CONFIG_DIR", staleHome]);
  try {
    const r = await api("POST", "/api/accounts/claude/default/login");
    assert.equal(r.status, 200);
    const s = await waitFor(() => {
      const screen = tmux.capture(r.json.sessionId);
      return screen?.includes("BROWSER=") ? screen : null;
    });
    assert.ok(s.includes(`HOME=${tmp} CLAUDE_CONFIG_DIR=unset BROWSER=false`), s);
  } finally {
    tmux.tmux(["set-environment", "-g", "HOME", tmp]);
    tmux.tmux(["set-environment", "-g", "-u", "CLAUDE_CONFIG_DIR"]);
  }
});

test("closing a login pane never archives its OAuth screen", async () => {
  const r = await api("POST", "/api/accounts/claude/default/login");
  assert.equal(r.status, 200);
  await waitFor(() => tmux.capture(r.json.sessionId)?.includes("oauth"));
  assert.equal((await api("DELETE", `/api/sessions/${r.json.sessionId}`)).json.closed, true);
  for (const ext of ["ansi", "screen", "json"]) {
    assert.equal(existsSync(path.join(tmux.endedDir(), `${r.json.sessionId}.${ext}`)), false);
  }
});

test("a deferred pane is reused only while the core sees the same account location", async () => {
  const route = "/api/accounts/claude/default";
  const first = await api("POST", route + "/login");
  assert.equal((await api("POST", route + "/login")).json.sessionId, first.json.sessionId);
  const folder = path.join(tmp, "different-default");
  mkdirSync(folder);
  process.env.CLAUDE_CONFIG_DIR = folder;
  try {
    assert.equal((await api("POST", route + "/check")).json.state, "failed");
    const reopened = await api("POST", route + "/login");
    assert.equal(reopened.json.reused, false);
    assert.notEqual(reopened.json.sessionId, first.json.sessionId);
    assert.equal(tmux.hasSession(first.json.sessionId), false);
    const screen = await waitFor(() => {
      const s = tmux.capture(reopened.json.sessionId);
      return s?.includes("BROWSER=") ? s : null;
    });
    assert.ok(screen.includes(`CLAUDE_CONFIG_DIR=${folder}`));
  } finally {
    delete process.env.CLAUDE_CONFIG_DIR;
  }
});
