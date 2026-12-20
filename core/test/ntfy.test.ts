import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readNtfyConfig, publishNtfy } from "../src/ntfy.ts";

test("ntfy reads legacy and standalone policy, validates topic and handles missing/broken files", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "baton-ntfy-"));
  const file = path.join(dir, "policy.json");
  const read = () => readNtfyConfig(() => file);
  try {
    assert.equal(read().ntfyTopic, null);
    writeFileSync(file, "{"); assert.equal(read().ntfyTopic, null);
    writeFileSync(file, JSON.stringify({secretary: {ntfyTopic:" legacy-topic ", publicUrl:"https://example.org/inbox", ntfyBaseUrl:"https://push.example.org/"}}));
    assert.deepEqual(read(), {ntfyTopic:"legacy-topic",publicUrl:"https://example.org/inbox",ntfyBaseUrl:"https://push.example.org"});
    writeFileSync(file, JSON.stringify({secretary:{ntfyTopic:"old"},ntfy:{ntfyTopic:"new",publicUrl:"https://example.org/"}}));
    assert.equal(read().ntfyTopic,"new"); assert.equal(read().publicUrl,"https://example.org/");
    writeFileSync(file, JSON.stringify({ntfy:{ntfyTopic:"test",ntfyBaseUrl:"http://127.0.0.1:0",publishUrl:"https://ntfy.sh/"}}));
    assert.equal(read().ntfyBaseUrl, "https://ntfy.sh");
    writeFileSync(file, JSON.stringify({ntfy:{ntfyTopic:"bad/topic",publicUrl:"javascript:alert(1)",ntfyBaseUrl:"file:///tmp"}}));
    assert.deepEqual(read(), {ntfyTopic:null,publicUrl:"http://127.0.0.1:6856/",ntfyBaseUrl:"https://ntfy.sh"});
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test("ntfy publishes conductor notifications and reports disabled, HTTP and network failures", async () => {
  const cfg = {ntfyTopic:"topic", ntfyBaseUrl:"https://ntfy.sh",publicUrl:"https://example.org/"};
  let calls = 0;
  const fake = (async (url, init) => {
    calls++; assert.equal(url,cfg.ntfyBaseUrl); assert.equal(init?.method,"POST");
    assert.deepEqual(JSON.parse(String(init?.body)), {topic:"topic",title:"Title",message:"Body",priority:3,tags:["inbox_tray"],click:cfg.publicUrl,actions:[{action:"view",label:"Mở Baton",url:cfg.publicUrl}]});
    assert.ok(init?.signal); return new Response("",{status:200});
  }) as typeof fetch;
  assert.deepEqual(await publishNtfy(fake,{...cfg,ntfyTopic:null},"Title","Body"),{ok:false,error:"Chưa cấu hình ntfy.ntfyTopic trong baton-policy.json"});
  assert.equal(calls,0);
  assert.deepEqual(await publishNtfy(fake,cfg,"Title","Body",3),{ok:true});
  assert.equal(calls,1);
  assert.equal((await publishNtfy((async()=>new Response("",{status:503})) as typeof fetch,cfg,"T","B")).error,"ntfy trả về HTTP 503");
  assert.equal((await publishNtfy((async()=>{throw new Error("offline")}) as typeof fetch,cfg,"T","B")).error,"offline");
});

test("approval push opens the target chat in both ntfy actions", async () => {
  const cfg = {ntfyTopic:"test", ntfyBaseUrl:"https://push.invalid", publicUrl:"https://board.invalid/"};
  let body = { click: "", actions: [] as { url: string }[] };
  await publishNtfy(async (_, init) => {
    body = JSON.parse(String(init?.body));
    return new Response();
  }, cfg, "Duyệt", "npm test", 4, "/chat/example");
  assert.equal(body?.click, "https://board.invalid/chat/example");
  assert.equal(body?.actions[0].url, body.click);
});
