import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const run = promisify(execFile);

async function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "baton-scripts-"));
  const repo = join(home, "repo");
  function file(path: string, body: string) {
    const name = join(home, path);
    mkdirSync(dirname(name), { recursive: true });
    writeFileSync(name, body, { mode: 0o700 });
    return name;
  }
  const responses: Record<string, unknown> = {
    "/api/sessions/active": { sessions: [] }, "/api/chat/sessions": { sessions: [] },
    "/api/jobs?limit=200": { jobs: [] }, "/api/health": { ok: true },
  };
  const server = createServer((req, res) => {
    const reply = responses[req.url!];
    res.writeHead(reply ? 200 : 503, { "content-type": "application/json" });
    res.end(JSON.stringify(reply));
  });
  t.after(() => { server.close(); rmSync(home, { recursive: true, force: true }); });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const port = String((server.address() as { port: number }).port);
  const env = { ...process.env, HOME: home, BATON_PORT: port, BATON_API_URL: "http://127.0.0.1:" + port };
  mkdirSync(join(repo, "core/bin"), { recursive: true });
  return { home, repo, env, file, responses };
}

test("night-report reads only Baton shifts, main history, recent evidence and pending work", async t => {
  const { home, repo, env, file, responses } = await fixture(t);
  const script = join(repo, "core/bin/night-report.py");
  copyFileSync(join(root, "core/bin/night-report.py"), script);
  const git = (date: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.org", ...args],
    { cwd: repo, env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, stdio: "pipe" });
  const old = "2025-12-13T21:10:00", recent = "2025-12-14T00:10:00";
  git(old, "init", "-b", "main");
  file("repo/docs/evidence/old.md", "old");
  file("repo/HANDOFF.md", "## 5. Chờ Huy\n- Duyệt mẫu\n## 6. Việc tiếp theo\n- Ngoài mục\n");
  git(old, "add", "."); git(old, "commit", "-m", "old work");
  git(old, "switch", "-c", "feature");
  file("repo/docs/evidence/new.md", "new");
  git(old, "add", "."); git(old, "commit", "-m", "feature work");
  git(old, "switch", "main");
  git(recent, "merge", "--no-ff", "feature", "-m", "merged work");
  git(recent, "switch", "-c", "unmerged");
  git(recent, "commit", "--allow-empty", "-m", "unmerged branch");
  file("agent-notes/logs/shifts/2025-12-13-linux.md", [
    "- 21:59 - claude - Baton - trước mốc - xong", "- 22:00 - codex - Baton - đúng mốc - xong",
    "- 22:10 - claude - Alpha - dự án khác - xong", "- 22:11 - codex - Baton - push - hook ghi trước khi chạy, chưa xác nhận kết quả",
    "- 22:12 - agy - Alpha - Baton - dự án khác chỉ nhắc tên - xong",
  ].join("\n"));
  file("agent-notes/logs/shifts/2025-12-14-mac.md", "- 00:02 - agy - Baton - sau nửa đêm - xong");
  file(".local/state/baton-verify/run/summary.txt", "Build | ĐẠT | http://127.0.0.1:55035\nRecipe thử | ĐẠT");
  responses["/api/sessions/active"] = { sessions: [{ title: "Phiên kiểm", state: "waiting", id: "123", agent: "agy", prompt: "private" }] };
  const args = [script, "--since", "2025-12-13 22:00"];
  file("agent-notes/tools/session-report.py", "import sys,json\nprint(json.dumps(sys.argv[1:],ensure_ascii=False))");
  const runNight = () => run("python3", args, { env, cwd: home });
  const argv: string[] = JSON.parse((await runNight()).stdout);
  assert.deepEqual(argv.slice(0,5), ["write","--source","night","--project","Baton"]);
  for (const section of ["result","waiting","checked","note","cleanup"])
    assert.ok(argv.some(arg => arg.startsWith("--" + section + "=")));
  const report = argv.join("\n");
  for (const item of ["đúng mốc", "sau nửa đêm", "feature work", "merged work", "Duyệt mẫu", "Phiên kiểm", "docs/evidence/new.md"])
    assert.ok(report.includes(item), item);
  assert.doesNotMatch(report, /trước mốc|dự án khác|old work|old.md|unmerged branch|Ngoài mục|private|hook ghi|Recipe thử/);
  assert.equal(existsSync(join(home, "Desktop")), false);
  responses["/api/sessions/active"] = null;
  await assert.rejects(runNight(), {code:1, stdout:/Không đọc được.*Baton/});
});

test("verify refuses busy or unknown state before restart, including approvals and jobs", async t => {
  const { home, repo, env, file, responses } = await fixture(t);
  const script = join(repo, "baton-live.sh");
  copyFileSync(join(root, "baton-live.sh"), script);
  mkdirSync(join(repo, "web/scripts"), { recursive: true });
  file("repo/web/scripts/build-info.ts", "");
  file(".local/bin/e2e-queue", '#!/bin/sh\nexec "$@"');
  file(".local/bin/tmux", `#!/bin/sh
case "$1" in
  display-message) echo "${repo}/core"; echo "PORT=$((BATON_PORT + TEST_MISMATCH)) node src/server.ts" ;;
  respawn-window) touch "$HOME/restarted"; exit 1 ;;
esac`);
  file(".local/bin/systemctl", "#!/bin/sh\nexit 1");
  for (const name of readdirSync(join(root, "core/bin")).filter(f => f.startsWith("verify")))
    copyFileSync(join(root, "core/bin", name), join(repo, "core/bin", name));
  const verify = async () => {
    try { await run("bash", [script, "verify"], { env, timeout: 10000 }); }
    catch (err: any) { assert.match(err.stdout, /LỖI/); return; }
    assert.fail("unexpected success");
  };
  file(".local/bin/npm", "#!/bin/sh\nexit 1");
  await verify();
  assert.ok(!existsSync(join(home, "restarted")));
  file(".local/bin/npm", "#!/bin/sh\nexit 0");
  await assert.rejects(run("bash", [script, "verify"], { env: { ...env, TEST_MISMATCH: "1" } }),
    (err: any) => /LỖI.*cổng/i.test(err.stdout));
  for (const [url, body] of [
    ["/api/sessions/active", { sessions: [{ state: "working", kind: "terminal" }] }],
    ["/api/chat/sessions", { sessions: [{ state: "working" }] }],
    ["/api/chat/sessions", { sessions: [{ state: "waiting" }] }],
    ["/api/chat/sessions", { sessions: [{ state: "idle", background: 1 }] }],
    ["/api/jobs?limit=200", { jobs: [{ status: "running" }] }],
    ["/api/chat/sessions", {}], ["/api/sessions/active", null],
  ] as const) {
    const saved = responses[url];
    responses[url] = body;
    await verify();
    assert.equal(existsSync(join(home, "restarted")), false, JSON.stringify(body));
    responses[url] = saved;
  }
  await verify(); // the fake restart itself fails
  assert.ok(existsSync(join(home, "restarted")));
});

async function screenFixture(t: TestContext) {
  const { repo, env, file } = await fixture(t);
  const script = join(repo, "core/bin/verify.mjs");
  for (const name of readdirSync(join(root, "core/bin")).filter(f => f.startsWith("verify")))
    copyFileSync(join(root, "core/bin", name), join(repo, "core/bin", name));
  const config = file("config.json", JSON.stringify({ repos: { alpha: repo } }));
  file("bin/tmux", `#!/bin/sh
if [ "$1" = display-message ]; then echo "${repo}/core"; echo "PORT=$BATON_PORT node src/server.ts"; fi`);
  file("repo/node_modules/@playwright/test/index.js", `
exports.chromium = { launch: async () => ({
  close() {},
  async newPage({ colorScheme: theme }) {
    return {
      on(type, fn) { if (process.env.BAD_DESKTOP && theme === "dark" && type === "console") fn({ type: () => "error" }); },
      waitForResponse: async () => ({ ok: () => true }), goto() {}, close() {}, screenshot() {},
      locator: () => ({ first: () => ({
        waitFor() {}, evaluate: async () => ({ theme, family: "Geist Variable", loaded: !process.env.BAD_DESKTOP || theme === "dark" })
      }) })
    };
  }
}) };`);
  return { repo, script, file, env: { ...env, RECIPE_CONFIG: config, PATH: env.HOME + "/bin:" + process.env.PATH } };
}

test("verify propagates console, font and Recipe failures and checks both themes", async t => {
  const { repo, script, file, env } = await screenFixture(t);
  file("agent-notes/tools/browser-recipes/recipe", `#!/bin/sh
echo '{"status":"FAIL","results":[{"status":"FAIL"}]}' > "$7"
exit 1`);
  await assert.rejects(run("node", [script, env.BATON_API_URL, repo, "baton-live"], {
    env: { ...env, BAD_DESKTOP: "1", BATON_IOS_SIM: "/bin/false" },
  }), (err: any) => {
    assert.equal(err.code, 1);
    assert.match(err.stdout, /tối .*LỖI.*1 lỗi console/);
    assert.match(err.stdout, /sáng .*LỖI.*chưa tải/);
    assert.match(err.stdout, /Recipe Baton .*LỖI.*0\/1/);
    return true;
  });
});

test("verify checks iPhone PNGs and Safari widths, propagates failures and honors explicit skip", async t => {
  const { repo, file, env } = await screenFixture(t);
  const live = join(repo, "baton-live.sh");
  copyFileSync(join(root, "baton-live.sh"), live);
  file("repo/web/scripts/build-info.ts", "");
  file(".local/bin/npm", "#!/bin/sh\nexit 0");
  file(".local/bin/e2e-queue", '#!/bin/sh\nexec "$@"');
  file(".local/state/browser-recipes/config-main.json", JSON.stringify({ repos: { alpha: repo } }));
  file("agent-notes/tools/browser-recipes/recipe", `#!/bin/sh
echo '{"status":"PASS","results":[{"status":"PASS"}]}' > "$7"`);
  const sim = file("bin/fake-ios", `#!/usr/bin/python3
import json, os, sys
from pathlib import Path
from PIL import Image
action, arg, dest = sys.argv[1:4]
mode = os.environ["CASE"]
url = "https://baton.example.ts.net:8443"
if mode == "forwarded": url = "http://127.0.0.1:" + os.environ["BATON_PORT"] + "/"
if mode == "offline": sys.exit("Mac offline")
if mode == "skip": Path.home().joinpath("called").touch()
image = Image.new("RGB", (402,874) if mode == "size" else (1206,2622), "white")
if mode != "white": image.paste("black",(0,400,600,600))
if action == "shot":
    assert arg == url and "--keep-open" not in sys.argv
    assert sys.argv[4:] == ["--device", "iPhone 16 Pro", "--appearance", "dark"]
    if mode == "invalid": dest = Path(dest); dest.write_bytes(b"invalid"); sys.exit()
    if mode == "cold": image.paste("black",(0,0,1206,2622)) # Safari is still starting at 8 s
    image.save(dest)
    sys.exit()
spec = json.loads(Path(arg).read_text())
assert action == "flow" and spec["url"] == url and spec["device"] == "iPhone 16 Pro"
assert spec["appearance"] == "light" and not spec.get("keepOpen")
if mode == "flow":
    (Path(dest)/"report.json").write_text(json.dumps(dict(ok=False, fatal="Safari failed")))
    print("Flow output saved")
    sys.exit(1)
steps = spec["steps"]
ready = False
for step in steps:
    if step["action"] == "appearance":
        theme = step["value"]
        ready = False
    if step["action"] == "waitFor":
        ready = step["selector"] == f'html[data-theme="{theme}"] footer.orca-quota'

    step["ok"] = True
    if step["action"] == "eval":
        assert ".orca-quota" in step["script"] and "document.body" in step["script"]
        step["result"] = {key: [403 if mode == key else 402,402] for key in ["body","quota"]}
        step["result"]["theme"] = "light" if mode == "stuck" else theme
    if step["action"] == "audit":
        fail = mode == "console" or mode == theme + "-console"
        step["audit"] = dict(errors=["JS error"] if fail else [], zoomInputsCount=0, overflowX=False)
    if step["action"] == "screenshot":
        assert step["name"] == "iphone-" + theme
        if mode == "cold" and not ready: image.paste("black",(0,0,1206,2622))
        if mode == "broken" and theme == "light": image.paste("white",(0,0,1206,2622))
        if mode == "black" and theme == "dark": image.paste("black",(0,0,1206,2622))
        if mode == "invalid" and theme == "dark":
            (Path(dest)/"iphone-dark.png").write_bytes(b"invalid")
            continue
        image.save(Path(dest)/(step["name"]+".png"))
if mode != "missing": (Path(dest)/"report.json").write_text(json.dumps(dict(ok=True, steps=steps)))
`);
  async function verify(mode: string) {
    const flags = mode === "skip" ? ["--skip-iphone"] : [];
    const opts = { env: { ...env, BATON_IOS_SIM: sim, CASE: mode,
      BATON_IOS_FORWARDED: mode === "forwarded" ? "1" : "0" }, timeout: 15000 };
    return run("bash", [live, "verify", ...flags], opts);
  }
  assert.match((await verify("cold")).stdout, /iPhone .*ĐẠT/);
  assert.ok((await verify("forwarded")).stdout.includes(env.BATON_API_URL));
  const { stdout } = await verify("ok");
  assert.match(stdout, /Màn chính sáng [|] ĐẠT [|] light - Geist Variable - đã tải - 0 lỗi console\niPhone .*ĐẠT.*1206.*2622.*\nRecipe Baton .*ĐẠT/);
  const dir = stdout.split("\n")[0].split(" - ")[1];
  for (const file of ["iphone-dark.png", "iphone-light.png", "report.json", "summary.txt"])
    assert.ok(existsSync(join(dir, file)), file);
  assert.match((await verify("skip")).stdout, /iPhone .*BỎ QUA - theo cờ/);
  assert.ok(!existsSync(join(env.HOME, "called")));
  for (const [mode, reason] of Object.entries({
    offline: "Mac offline", size: "402", white: "trắng", broken: "trắng", black: "iphone-dark.png",
    invalid: "iphone-dark.png", flow: "Safari failed", console: "console",
    "light-console": "console", "dark-console": "console", stuck: "giao diện dark",
    body: "thân trang", quota: "hạn mức", missing: "report.json",
  })) {
    await assert.rejects(verify(mode), (err: any) => {
      assert.equal(err.code, 1);
      assert.match(err.stdout, new RegExp("iPhone .*LỖI.*" + reason));
      assert.match(err.stdout, /Recipe Baton .*ĐẠT/);
      return true;
    });
  }
});
