import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("session report API lists both folders, marks only opened rows and respects blocked done", async t => {
  const home = mkdtempSync(join(tmpdir(), "reports-"));
  process.env.HOME = process.env.BATON_HOME = home;
  process.env.BATON_TMUX_SOCKET = "reports-" + process.pid;
  const root = process.env.SESSION_REPORTS_DIR = join(home, "reports");
  const tools = join(home, "agent-notes/tools");
  mkdirSync(tools, { recursive:true });
  writeFileSync(join(tools, "session-report.py"), `import sys,json,pathlib
cmd,*args=sys.argv[1:]
seen=pathlib.Path(__file__).with_suffix(".seen")
if cmd=="list":
    assert args in (["--json"],["--json","--archive"])
    print(json.dumps([{"archive":"--archive" in args,"seen":seen.exists()}]))
elif cmd=="seen":
    seen.touch()
elif cmd=="show":
    assert args[0]=="--json"
    print(json.dumps({"seen":seen.exists(),"pendingNotes":2}))
elif cmd=="done":
    sys.exit(2 if args[0].endswith("pending.md") else 0)
else: sys.exit(1)`);
  const { createServer } = await import("../src/server.ts");
  const server = createServer().listen(0,"127.0.0.1");
  t.after(() => { server.close(); rmSync(home,{recursive:true,force:true}); });
  await new Promise(resolve => server.once("listening", resolve));
  const base = "http://127.0.0.1:" + (server.address() as {port:number}).port + "/api/session-reports";
  const post = (action:string,path:string) => fetch(base+"/"+action,{method:"POST",body:JSON.stringify({path})});
  for (const archive of [false,true]) {
    assert.deepEqual(await (await fetch(base+(archive?"?archive=1":""))).json(), [{archive,seen:false}]);
  }
  const path = join(root,"inbox/pending.md");
  assert.equal((await post("open",root+"/inbox/../../other.md")).status,400);
  assert.equal((await post("done",join(root,"archive/a.md"))).status,400);
  assert.deepEqual(await (await post("open",path)).json(),{seen:true,pendingNotes:2});
  const blocked = await post("done",path);
  assert.equal(blocked.status,409);
  assert.deepEqual(await blocked.json(),{error:"Còn 2 ghi chú chưa xử lý",pendingNotes:2});
  assert.equal((await post("done",join(root,"inbox/ok.md"))).status,200);
  assert.equal((await post("open",join(root,"archive/ok.md"))).status,200);
});
