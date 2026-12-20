// Run against an isolated Vite app; all API data is disposable, no live writes.
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
(async () => {
  const base = process.env.BATON_UI_TEST_URL;
  assert(base && new URL(base).hostname === '127.0.0.1' && !['6856', '34567', ''].includes(new URL(base).port));
  const out = process.env.BATON_TEST_EVIDENCE || '/tmp/baton-back-forward-evidence';
  const browser = await chromium.launch({headless:false});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:720}});
    page.setDefaultTimeout(7000); page.setDefaultNavigationTimeout(7000);
    page.on('framenavigated', f => {if(f === page.mainFrame()) console.log('ROUTE',f.url());});
    const cdp = await page.context().newCDPSession(page);
    const side = async button => {
      await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x:900,y:350,button,buttons:button === 'back' ? 8 : 16,clickCount:1});
      await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:900,y:350,button,buttons:0,clickCount:1});
    };
    // Native X11 key events reach Chromium's browser shortcuts; CDP keyboard
    // events target the page and don't invoke the browser's Alt-arrow action.
    const historyKey = direction => execFileSync('python3',['-c',`
import ctypes
x=ctypes.CDLL('libX11.so.6'); t=ctypes.CDLL('libXtst.so.6')
x.XOpenDisplay.restype=ctypes.c_void_p
x.XKeysymToKeycode.argtypes=[ctypes.c_void_p,ctypes.c_ulong]
x.XFlush.argtypes=[ctypes.c_void_p]
x.XSync.argtypes=[ctypes.c_void_p,ctypes.c_int]
t.XTestFakeKeyEvent.argtypes=[ctypes.c_void_p,ctypes.c_uint,ctypes.c_int,ctypes.c_ulong]
d=x.XOpenDisplay(None)
alt=x.XKeysymToKeycode(d,0xffe9); arrow=x.XKeysymToKeycode(d,${direction === 'back' ? '0xff51' : '0xff53'})
for key,down in [(alt,1),(arrow,1),(arrow,0),(alt,0)]: t.XTestFakeKeyEvent(d,key,down,0)
x.XSync(d,0)
`]);
    const errors = [];
    page.on('pageerror', e => console.error('PAGE',e.message));
    page.on('pageerror', e => errors.push(e.message));
    const sessions = ['terminal','head','worker'].map(id => ({id, agent:'codex', cwd:'/tmp', title:`Navigation ${id}`, state:'idle', live:true, ...(id === 'head' ? {role:'head'} : {}), ...(id === 'worker' ? {openedBy:{agent:'Codex',sessionId:'head'}} : {})}));
    const chat = {id:'dialog',agent:'codex',cwd:'/tmp',title:'Navigation dialog',state:'idle',mode:'auto',createdAt:Date.now(),updatedAt:Date.now(),model:null,account:null};
    await page.route('**/api/**', async route => {
      const p = new URL(route.request().url()).pathname;
      let body = {};
      if(p === '/api/rate-limits') body = {claude:null,codex:null};
      else if(p === '/api/conductor') body = {boards:[]};
      else if(p === '/api/baton/status') body = {agents:[],order:[]};
      else if(p === '/api/sessions/active') body = {sessions};
      else if(p === '/api/chat/sessions') body = {sessions:[chat]};
      else if(p === '/api/chat/sessions/dialog') body = {...chat,events:[]};
      else if(p.endsWith('/screen')) body = {screen:'Navigation fixture'};
      else if(p.endsWith('/stream') || p.endsWith('/events')) return route.fulfill({contentType:'text/event-stream',body:': fixture\n\n'});
      else if(p.includes('/mailbox/')) body = {messages:[],presence:'offline',preview:'',pending:0,mascot:null,name:null,retired:false};
      else if(p.includes('/transcript')) body = {view:{status:'none',turns:[]},older:null};
      else if(p === '/api/tmux/sessions' || p === '/api/sessions/unplaced') body = {sessions:[]};
      else if(p === '/api/plans') body = {plans:[]};
      else if(p === '/api/activity') body = {};
      else return route.fulfill({status:404,json:{error:'Fixture: endpoint unavailable'}});
      await route.fulfill({json:body});
    });
    await page.goto(base);
    await page.getByText('Navigation terminal',{exact:true}).first().waitFor();
    // Real hardware-equivalent side buttons, including mouseup/native browser traversal.
    for (const id of ['terminal','dialog','head','worker']) {
      await page.locator(id === 'head' ? '.ln-hb-tr.top' : id === 'worker' ? '.ln-hb-tr.leaf' : '.ln-row').filter({hasText:`Navigation ${id}`}).first().click();
      await page.waitForURL(id === 'dialog' ? '**/chat/dialog' : `**/session/${id}`);
      const detail = new URL(page.url()).pathname;
      await page.locator(id === 'dialog' ? '.ch' : '[data-testid=linear-zoom]').waitFor();
      await page.screenshot({path:`${out}/${id}-detail.png`});
      await side('back');
      await page.waitForURL(base + '/');
      await side('forward');
      await page.waitForURL(base + detail);
      for(let n=0;n<3;n++) {
        historyKey('back'); await page.waitForURL(base + '/');
        historyKey('forward'); await page.waitForURL(base + detail);
        await side('back'); await page.waitForURL(base + '/');
        await side('forward'); await page.waitForURL(base + detail);
      }
      await page.goBack(); await page.waitForURL(base + '/');
      await page.goForward(); await page.waitForURL(base + detail);
      await page.goBack(); await page.waitForURL(base + '/');
      console.log(`PASS ${id}: mouse Back/Forward, Alt+arrows x3, browser Back/Forward`);
    }
    const chain = ['/'];
    for (const id of ['terminal','dialog','head','worker']) {
      await page.locator(id === 'head' ? '.ln-hb-tr.top' : id === 'worker' ? '.ln-hb-tr.leaf' : '.ln-row').filter({hasText:`Navigation ${id}`}).first().click();
      const path = id === 'dialog' ? '/chat/dialog' : `/session/${id}`;
      await page.waitForURL(base + path); chain.push(path);
      await page.locator('.ln-sidebar a.ln-nav-item[href="/"]').click();
      await page.waitForURL(base + '/'); chain.push('/');
    }
    for(let i=chain.length-2;i>=0;i--) { await side('back'); await page.waitForURL(base + chain[i]); }
    for(let i=1;i<chain.length;i++) { await side('forward'); await page.waitForURL(base + chain[i]); }
    console.log('PASS consecutive mouse Back x8 / Forward x8 across all session types');
    assert.deepEqual(errors,[]);
    await page.screenshot({path:`${out}/overview.png`});
    console.log('PASS no page errors');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode=1; });
