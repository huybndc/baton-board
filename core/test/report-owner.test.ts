import assert from 'node:assert/strict';
import {test} from 'node:test';
import {reportOwnerId} from '../src/reportOwner.ts';
test('closed lead keeps its parent from retained metadata even when absent from active rows',()=>{
 assert.equal(reportOwnerId('closed',{closed:{openedBy:{sessionId:'root'}},root:{role:'head'}},{}),'root');
});
test('handoff chains override original provenance; independent heads remain separate',()=>{
 const graph={old:{role:'head' as const},next:{role:'head' as const,openedBy:{sessionId:'external'}},lead:{openedBy:{sessionId:'old'}}};
 assert.equal(reportOwnerId('lead',graph,{old:{to:'middle'},middle:{to:'next'}}),'next');
 assert.equal(reportOwnerId('next',graph,{}),'next');
 assert.equal(reportOwnerId('unknown',graph,{}),'unknown');
 assert.equal(reportOwnerId('old',graph,{old:{to:'next'},next:{to:'old'}}),'old');
});
