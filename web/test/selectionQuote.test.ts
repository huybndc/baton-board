import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendQuote, quoteTime } from '../src/lib/selectionQuote.ts';
import { replay } from '../src/lib/chatModel.ts';
test('quotes preserve text, append drafts and leave a blank reply line', () => {
 const one = appendQuote('Nháp', ' dòng 1\n\ndòng 2 ', 'Phiên A', null);
 assert.equal(one, 'Nháp\n\n> Phiên A - không có giờ tin\n>  dòng 1\n> \n> dòng 2 \n\n');
 assert.equal(appendQuote(one, 'Tiếp', 'Phiên B', 1000).startsWith(one + '> Phiên B'), true);
 assert.equal(quoteTime(null), 'không có giờ tin');
 assert.equal(quoteTime('invalid'), 'không có giờ tin');
 assert.equal(quoteTime(1000), new Date(1000).toLocaleTimeString('vi-VN', {hour:'2-digit',minute:'2-digit'}));
});
test('ChatItem retains original event times including updates', () => {
 const v = replay([{seq:1,at:111,t:'user',text:'a'},{seq:2,at:222,t:'text',text:'b'},{seq:3,at:333,t:'tool_use',id:'t',name:'Read',input:{}},{seq:4,at:444,t:'tool_result',id:'t',output:'ok',isError:false}]);
 assert.deepEqual(v.items.map(i=>i.at), [111,222,333]);
});
