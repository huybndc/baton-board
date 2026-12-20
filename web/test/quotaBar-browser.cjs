// BATON_WEB points to the running web build. All API data is local to this test.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '/home/dev/projects/Prompting/node_modules/playwright-core');
const { installFixture } = require('./reportFixture.cjs');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/google-chrome' });
  try {
    const context = await browser.newContext({ hasTouch: true, isMobile: true });
    await installFixture(context);
    const agents = ['Claude - Capped A', 'Codex', 'Claude'].map((label, i) => ({
      agent: i === 1 ? 'codex' : 'claude', key: label, accountId: i ? null : 'Capped A',
      label, verdict: { ok: true }, fiveHour: 11, sevenDay: 30 + i * 20, threshold: 80,
      resetAt: new Date(Date.now() + 3.5 * 86400000).toISOString(),
    }));
    await context.route('**/api/baton/status*', r => r.fulfill({ json: { agents } }));
    const page = await context.newPage();
    await page.goto(process.env.BATON_WEB);
    const trigger = page.locator('.orca-quota-trigger');
    await trigger.waitFor({ state: 'visible' });
    await page.evaluate(() => document.fonts.ready);
    for (const width of [402, 320, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const metrics = await trigger.evaluate(async el => {
        await new Promise(requestAnimationFrame);
        const bar = document.querySelector('.orca-quota').getBoundingClientRect();
        const box = el.getBoundingClientRect();
        const tab = document.querySelector('.ln-mob-tabbar').getBoundingClientRect();
        return {
          width: box.width, available: bar.width,
          fits: box.left >= bar.left - 1 && box.right <= bar.right + 1 &&
            el.scrollWidth <= el.clientWidth + 1 &&
            box.bottom <= tab.top + 1 && document.documentElement.scrollWidth <= innerWidth,
        };
      });
      assert.ok(metrics.fits, width + 'px - ' + JSON.stringify(metrics));
      await trigger.tap();
      await page.locator('#quota-info:popover-open').waitFor();
      await page.keyboard.press('Escape');
      console.log(width, 'compact quota bar visible and tappable');
    }
    // With no selected head the overview displays the sort and search controls.
    await page.route('**/api/sessions/active*', r => r.fulfill({ json: { sessions: [], archivedCount: 0 } }));
    await page.reload();
    await page.locator('.ln-overview input[type="search"]').waitFor();
    for (const width of [402, 320, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const filters = page.locator('.ln-overview select.ln-input, .ln-overview input[type="search"]');
      const sizes = await filters.evaluateAll(els => els.map(el => parseFloat(getComputedStyle(el).fontSize)));
      assert.equal(sizes.length, 2);
      assert.ok(sizes.every(size => size >= 16), width + 'px - Safari auto-zoom: ' + sizes);
    }
  } finally { await browser.close(); }
})();
