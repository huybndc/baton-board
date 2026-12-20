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
      label, verdict: { ok: true }, fiveHour: 11, sevenDay: 30 + i, threshold: 80,
      resetAt: new Date(Date.now() + 3.5 * 86400000).toISOString(),
    }));
    await context.route('**/api/baton/status*', r => r.fulfill({ json: { agents } }));
    const page = await context.newPage();
    await page.goto(process.env.BATON_WEB);
    const buttons = page.locator('.orca-readings button');
    await buttons.nth(2).waitFor({ state: 'attached' });
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await buttons.count(), agents.length);
    for (const width of [402, 320, 390]) {
      await page.setViewportSize({ width, height: 800 });
      for (const button of await buttons.all()) {
        await button.evaluate(el => el.scrollIntoView({ inline: 'start', block: 'nearest' }));
        const metrics = await button.evaluate(async el => {
          await new Promise(requestAnimationFrame);
          const area = el.parentElement.getBoundingClientRect();
          const box = el.getBoundingClientRect();
          const tab = document.querySelector('.ln-mob-tabbar').getBoundingClientRect();
          return { width: box.width, available: area.width,
            fits: box.left >= area.left - 1 && box.right <= area.right + 1 &&
              el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight &&
              box.bottom <= tab.top + 1 && document.documentElement.scrollWidth <= innerWidth };
        });
        assert.ok(metrics.fits, width + 'px - ' + JSON.stringify(metrics));
        await button.tap();
        await page.locator('#quota-info:popover-open').waitFor();
        await page.keyboard.press('Escape');
      }
      console.log(width, 'all three accounts visible and tappable');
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
