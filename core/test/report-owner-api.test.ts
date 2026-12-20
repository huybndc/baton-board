import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {test} from 'node:test';
const dir=mkdtempSync(path.join(os.tmpdir(),'report-owner-api-'));
process.env.BATON_HOME=dir;
process.env.BATON_TMUX_SOCKET=`report-owner-api-${process.pid}`;
const {createServer,newConductor}=await import('../src/server.ts');
test('conductor GET projects retained closed metadata and transfer chain without changing source data',async()=>{
 const old='11111111-1111-4111-8111-111111111111',middle='22222222-2222-4222-8222-222222222222',current='33333333-3333-4333-8333-333333333333',child='44444444-4444-4444-8444-444444444444';
 const file=path.join(dir,'baton-core-sessions.json');
 const meta={[old]:{agent:'claude',cwd:dir,prompt:'',createdAt_ms:1,openedBy:{agent:'Claude',sessionId:middle},ended:{cause:'closed',at_ms:2}},[current]:{role:'head',agent:'claude',cwd:dir,prompt:'',createdAt_ms:1}};
 writeFileSync(file,JSON.stringify(meta));writeFileSync(path.join(dir,'head-transfers.json'),JSON.stringify({[middle]:{to:current,at:3}}));
 const conductor=newConductor();conductor.watch(old,{sessionId:child,title:'Report',cwd:dir,agent:'claude',taskId:null,accept:{doneWhen:['Done'],check:[],evidence:['result.md'],review:false},commands:{}});
 const original=readFileSync(file,'utf8');const server=createServer({conductor}).listen(0,'127.0.0.1');
 try{
  await new Promise<void>(resolve=>server.on('listening',resolve));
  const addr=server.address() as {port:number};const response=await fetch(`http://127.0.0.1:${addr.port}/api/conductor`);assert.equal(response.status,200);
  const {boards}=await response.json() as {boards:{head:string;ownerHead:string}[]};assert.equal(boards[0].ownerHead,current);assert.equal(boards[0].head,old);assert.equal(readFileSync(file,'utf8'),original);
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(dir,{recursive:true,force:true})}
});
