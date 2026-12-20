import { test } from "node:test";
import assert from "node:assert/strict";
import { requestDialog, startSession, sendTerminalReply } from "../src/lib/batonApi.ts";

test("new project, quick ask and delegation default to dialog, terminal retry stays explicit", async t => {
  const calls: {url:string; body:Record<string, unknown>}[] = [];
  let reject = false;
  t.mock.method(globalThis, "fetch", async (url:string, init:RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({url,body});
    return reject ? Response.json({error:"unavailable"},{status:503})
      : Response.json({kind:body.kind,sessionId:"id"});
  });
  const project = {agent:"claude",cwd:"/project",title:"Test"} as const;
  const quick = {...project,cwd:"/home/dev/projects/_scratch",prompt:"hello"};
  await requestDialog(project);
  await requestDialog(quick);
  assert.deepEqual(calls.map(c=>[c.url,c.body.kind]),Array(2).fill(["/api/chat/sessions","dialog"]));
  reject = true;
  await assert.rejects(requestDialog(quick), /unavailable/);
  reject = false;
  assert.equal((await startSession({...project,account:null,prompt:"task"})).kind,"dialog");
  assert.equal(calls.at(-1)?.url,"/api/sessions");
  assert.equal((await startSession({...quick})).kind,"terminal");
  assert.equal((await startSession(quick)).kind,"dialog");
  assert.equal((await startSession({...project,kind:"terminal"})).kind,"terminal");
  await sendTerminalReply("chat:uuid",{text:"more",submit:true});
  assert.equal(calls.at(-1)?.url,"/api/terminal/uuid/reply");
});
