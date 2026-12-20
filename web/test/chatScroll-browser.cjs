// Tin mới không được kéo người đang đọc phía trên xuống cuối. Chạy: BATON_WEB=http://127.0.0.1:<port> node test/chatScroll-browser.cjs
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '/home/dev/projects/Prompting/node_modules/playwright-core');
const { installFixture, ids } = require('./reportFixture.cjs');
const base = process.env.BATON_WEB || 'http://127.0.0.1:53470';
const chat = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const long = (n) => `Tin ${n}\n\n` + 'Một dòng nội dung đủ dài để chiếm chỗ.\n\n'.repeat(4);

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/home/dev/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell' });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await installFixture(context);

  // Hộp thoại: mỗi lần EventSource nối lại thì nhận các tin đang chờ.
  const events = Array.from({ length: 12 }, (_, i) => ({ seq: i + 1, at: 1700000000000 + i, t: 'text', text: long(i + 1) }));
  let queued = [];
  await context.route('**/api/chat/sessions/' + chat + '**', (r) => {
    if (r.request().url().includes('/events')) {
      const body = 'retry: 100\n\n' + queued.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
      return r.fulfill({ contentType: 'text/event-stream', body });
    }
    return r.fulfill({ json: { id: chat, title: 'Hộp thoại kiểm cuộn', agent: 'claude', cwd: '/fixture', state: 'idle', mode: 'auto', createdAt: 1, updatedAt: 2, events } });
  });

  // Chi tiết phiên: transcript được hỏi lại 3 giây một lần.
  const turns = Array.from({ length: 12 }, (_, i) => ({ at: null, rows: [{ kind: 'assistant', text: long(i + 1) }] }));
  turns.push({ at: null, rows: Array.from({ length: 8 }, (_, i) => ({ kind: 'tool', call: true, text: 'diff dòng ' + i + '\n'.repeat(6) })) });
  await context.route('**/api/transcript/view**', (r) => r.fulfill({ json: { view: { status: 'ok', turns, truncated: false }, older: null } }));

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const gap = (box) => box.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  const top = (box) => box.evaluate((el) => el.scrollTop);
  const failures = [];
  const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) failures.push(name); };

  await page.goto(base + '/chat/' + chat);
  const box = page.locator('.ch-scroll');
  await page.getByText(/Tin 12\b/).waitFor();
  check('hộp thoại: mở ra đứng ở cuối', await gap(box) < 2);
  const arrive = async (n) => {
    queued = [...queued, { seq: n, at: 1700000000000 + n, t: 'text', text: long(n) }];
    await page.getByText(new RegExp('Tin ' + n + '\\b')).waitFor({ state: 'attached' });
    await page.waitForTimeout(200);
  };
  await arrive(13);
  check('hộp thoại: đang ở cuối thì đi theo tin mới', await gap(box) < 2);
  await box.evaluate((el) => { el.scrollTop = 200; });
  await page.waitForTimeout(200);
  await arrive(14);
  check('hộp thoại: đang đọc phía trên thì giữ nguyên chỗ', await top(box) === 200);

  await page.goto(base + '/session/' + ids.child);
  const log = page.locator('.cp-left > div.overflow-y-auto').first();
  await page.getByText(/Tin 12\b/).waitFor();
  check('chi tiết phiên: mở ra đứng ở cuối', await gap(log) < 2);
  await log.locator('details > summary').last().click();
  await page.waitForTimeout(200);
  const reading = await top(log);
  turns.push({ at: null, rows: [{ kind: 'assistant', text: long(15) }] });
  await page.getByText(/Tin 15\b/).waitFor({ state: 'attached', timeout: 8000 });
  await page.waitForTimeout(200);
  check('chi tiết phiên: vừa mở khối diff ở cuối thì giữ nguyên chỗ', await top(log) === reading);

  assert.deepEqual(errors, []);
  await browser.close();
  assert.deepEqual(failures, []);
})().catch((e) => { console.error(e.message); process.exit(1); });
