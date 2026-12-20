import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {test} from 'node:test';
const read=(name:string)=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
test('removed inbox page has no menu or component references; old notification URL redirects',()=>{
 assert.equal(existsSync(new URL('../src/linear/LinearInbox.tsx',import.meta.url)),false);
 for(const name of ['src/App.tsx','src/linear/LinearShell.tsx']){
  const s=read(name);assert.doesNotMatch(s,/LinearInbox|to="\/inbox"|navigate\("\/inbox"\)|onOpenInbox/);
 }
 assert.match(read('src/App.tsx'),/path="inbox" element={<Navigate to="\/" replace/);
 assert.match(read('../core/src/server.ts'),/api\\\/mailbox/);
 assert.equal(existsSync(new URL('../../core/bin/listen.py',import.meta.url)),true);
});
