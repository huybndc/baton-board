import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { captureTurn, checkpoints, dropCheckpoints, undo } from "../src/checkpoints.ts";

function repo(t: TestContext, empty = false) {
  const root = mkdtempSync(path.join(tmpdir(), "baton-cp-"));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const cwd = path.join(root,"repo"), id = randomUUID();
  mkdirSync(cwd);
  const git = (...args:string[]) => execFileSync("git",args,{cwd,encoding:"utf8",stdio:"pipe"}).trimEnd();
  const write = (name:string, data:string) => writeFileSync(path.join(cwd,name),data);
  const read = (name:string) => readFileSync(path.join(cwd,name),"utf8");
  git("init","-b","main");
  git("config","user.name","test");
  git("config","user.email","test@example.org");
  write(".gitignore","ignored\n");
  write("file","base");
  write("deleted","old");
  if (!empty) {
    git("add","-A");
    git("commit","-m","base");
  }
  return {cwd,root,id,write,read,git,restore:(to?:number,dry=false)=>undo(cwd,id,to,dry,()=>{})};
}

test("undo and redo preserve stage, untracked, deleted and ignored paths without stash", async t => {
  const {cwd,id,write,read,git,restore} = repo(t);
  write("file","stage"); git("add","file"); write("file","dirty");
  write("new file","pre"); write("ignored","a");
  const before = git("status","--porcelain");
  assert.equal(captureTurn(cwd,id),1);
  assert.equal(git("status","--porcelain"),before);
  assert.equal(git("show",":file"),"stage");
  write("file","after"); write("new file","edited"); write("later","later"); write("ignored","b");
  unlinkSync(path.join(cwd,"deleted"));
  const plan = await restore(1,true);
  assert.deepEqual(plan.files.map(f=>f.status),["A","M","D","M"]);
  assert.equal(checkpoints(cwd,id).length,1);
  assert.equal(read("file"),"after");
  const result = await restore();
  assert.equal(result.backup,2);
  assert.equal(git("status","--porcelain"),before);
  assert.equal(git("show",":file"),"stage");
  assert.deepEqual(["file","new file","ignored","deleted"].map(read),["dirty","pre","b","old"]);
  assert.ok(!existsSync(path.join(cwd,"later")));
  await restore(2);
  assert.deepEqual(["file","new file","later"].map(read),["after","edited","later"]);
  assert.ok(!existsSync(path.join(cwd,"deleted")));
  assert.equal(git("stash","list"),"");
});

test("rewind local commits and redo, including first commit", async t => {
  for (const empty of [true,false]) {
    const {cwd,id,write,read,git,restore} = repo(t,empty);
    assert.equal(captureTurn(cwd,id),1);
    write("file","after"); git("add","-A"); git("commit","-m","local");
    const head = git("rev-parse","HEAD");
    await restore();
    assert.equal(read("file"),"base");
    if (empty) assert.throws(()=>git("rev-parse","--verify","HEAD"));
    else assert.equal(git("log","-1","--format=%s"),"base");
    await restore(2);
    assert.equal(git("rev-parse","HEAD"),head);
    assert.equal(read("file"),"after");
  }
});

test("any published intermediate commit blocks reset even without tracking refs", async t => {
  const {root,cwd,id,write,read,git,restore} = repo(t);
  const remote = path.join(root,"published.git");
  git("init","--bare",remote);
  git("remote","add","other",remote);
  git("push",remote,"HEAD:refs/heads/base");
  captureTurn(cwd,id);
  write("file","shared"); git("commit","-am","shared");
  git("push",remote,"HEAD:refs/heads/elsewhere");
  write("file","private"); git("commit","-am","private");
  write("file","unsaved");
  assert.equal(git("branch","-r"),"");
  await assert.rejects(restore(),/đã lên remote/);
  assert.equal(read("file"),"unsaved");
  assert.equal(git("log","-1","--format=%s"),"private");
  assert.equal(checkpoints(cwd,id).length,1);
  git("push",remote,":refs/heads/elsewhere");
  await restore();
  assert.equal(read("file"),"base");
});

test("scope and retention are per session, cleanup leaves other refs alone", async t => {
  const {cwd,id,write,read,git} = repo(t);
  const other = randomUUID(), sub = path.join(cwd,"sub");
  mkdirSync(sub);
  captureTurn(cwd,other);
  for (let i=1; i<=21; i++) {
    write("sub/a",String(i));
    assert.equal(captureTurn(sub,id),i);
  }
  assert.deepEqual(checkpoints(sub,id).map(p=>p.n),Array.from({length:20},(_,i)=>i+2));
  write("file","outside"); git("add","file");
  await undo(sub,id,2,false,()=>{});
  assert.equal(read("sub/a"),"2");
  assert.equal(git("show",":file"),"outside");
  dropCheckpoints(sub,id);
  assert.equal(checkpoints(sub,id).length,0);
  assert.equal(checkpoints(cwd,other).length,1);
});

test("ignored obstruction and branch change are left intact",async t=>{
  const {cwd,id,write,read,git,restore}=repo(t);
  write("future","saved");
  captureTurn(cwd,id);
  write(".gitignore","future\n");
  write("future","now ignored");
  await assert.rejects(restore());
  assert.equal(read("future"),"now ignored");
  git("switch","-c","other");
  await assert.rejects(restore(),/Nhánh/);
});

test("subfolder can rewind its own commit but cannot rewind siblings", async t => {
  const {cwd,id,write,git,read}=repo(t);
  const sub = path.join(cwd,"folder");
  mkdirSync(sub);
  write("folder/a","first");
  captureTurn(sub,id);
  write("folder/a","second");
  git("add","folder"); git("commit","-m","inside");
  await undo(sub,id,1,false,()=>{});
  assert.equal(read("folder/a"),"first");
  write("file","external"); git("commit","-am","outside");
  await assert.rejects(undo(sub,id,1,false,()=>{}),/ngoài thư mục/);
  assert.equal(read("file"),"external");
});

test("offline remote blocks reset, remote-only descendant of local commit also blocks", async t => {
  const {root,cwd,id,write,git,restore}=repo(t);
  const remote = path.join(root,"remote");
  git("remote","add","extra",remote);
  captureTurn(cwd,id);
  write("file","later"); git("commit","-am","private");
  const head = git("rev-parse","HEAD");
  await assert.rejects(restore(),/Chưa kiểm tra/);
  git("clone",cwd,remote);
  git("-C",remote,"-c","user.name=test","-c","user.email=test@example.org","commit","--allow-empty","-m","remote only");
  git("-C",remote,"remote","remove","origin");
  await assert.rejects(restore(),/đã lên remote/);
  assert.equal(git("rev-parse","HEAD"),head);
  assert.equal(checkpoints(cwd,id).length,1);
});
