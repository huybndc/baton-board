import assert from 'node:assert/strict';
import {test} from 'node:test';
import {reportGroups, reportIssue, reportOwner} from '../src/lib/conductorView.ts';
import type {Session} from '../src/fixtures/data.ts';
import type {Board, BoardItem} from '../src/lib/conductorView.ts';
const session=(uid:string, parent?:string, over:Partial<Session>={})=>({uid,openedBy:parent?{agent:'Codex',sessionId:parent}:null,...over}) as Session;
const board=(head:string)=>({head,state:'ready',items:{}}) as Board;
test('report groups follow handoff and nested conductors, preserve independent heads',()=>{
 const all=[session('chat:root',undefined,{role:'head'}),session('lead','root'),session('old',undefined,{handedOffTo:'lead'}),session('other','root',{role:'head'})];
 const groups=reportGroups([board('old'),board('lead'),board('other')],all);
 assert.deepEqual(groups.map(g=>[g.head,g.boards.map(b=>b.head)]),[['root',['old','lead']],['other',['other']]]);
});
test('closed owner uses original owner of transferred workers; orphan remains accessible; cycle terminates',()=>{
 const worker=session('w','new');worker.originalOpenedBy={agent:'Codex',sessionId:'closed'};
 assert.equal(reportGroups([board('closed')],[session('new',undefined,{role:'head'}),worker])[0].head,'new');
 assert.equal(reportGroups([board('gone')],[])[0].head,'gone');
 assert.equal(reportGroups([board('a')],[session('a',undefined,{handedOffTo:'b'}),session('b',undefined,{handedOffTo:'a'})]).length,1);
});
test('accepted boards excluded, duplicate report ids counted once',()=>{
 const result=reportGroups([board('a'),board('a'),{...board('b'),state:'accepted'}],[]);
 assert.equal(result.length,1);
 assert.equal(result[0].boards.length,1);
});
test('missing evidence differs from failed content, including both failures',()=>{
 const item={status:'needs_huy',evidence:[{file:'proof.md',ok:false}],checks:[],verdict:null} as unknown as BoardItem;
 assert.equal(reportIssue(item),'Thiếu file bằng chứng');
 assert.equal(reportIssue({...item,evidence:[{file:'proof.md',ok:true}],checks:[{name:'test',ok:false,seconds:1}]}),'Nội dung chưa đạt');
 assert.equal(reportIssue({...item,checks:[{name:'test',ok:false,seconds:1}]}),'Thiếu bằng chứng và nội dung chưa đạt');
});

test('conversation can show real received report history without turning it into pending reports',()=>{
 const accepted={...board('lead'),state:'accepted' as const};
 const all=[session('root',undefined,{role:'head'}),session('lead','root')];
 assert.equal(reportGroups([accepted],all).length,0);
 const history=reportGroups([accepted],all,['ready','accepted','returned']);
 assert.equal(history[0].head,'root');
 assert.equal(history[0].boards[0].state,'accepted');
});

test('authoritative mailbox handoffs move closed or external owners through the full chain',()=>{
 const all=[session('chat:current',undefined,{role:'head'}),session('closed-lead','current',{archived:true})];
 assert.equal(reportOwner('external',all,{external:'closed-lead'}),'current');
 assert.equal(reportOwner('external',all,{external:'middle',middle:'current'}),'current');
 assert.equal(reportGroups([board('external')],all,['ready'],{external:'current'})[0].head,'current');
 assert.equal(reportOwner('external',all,{}),'external','never guess the successor of an unknown head');
 assert.equal(reportOwner('a',all,{a:'b',b:'a'}),'a');
});

test('core owner projection takes precedence over missing client metadata and keeps source for decisions',()=>{
 const source={...board('closed'),ownerHead:'current'};
 const group=reportGroups([source],[])[0];
 assert.equal(group.head,'current');
 assert.equal(group.boards[0].head,'closed');
});
