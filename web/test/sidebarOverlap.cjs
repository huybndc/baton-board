// After building web, run via e2e-queue with BATON_UI_TEST_URL set to an isolated Baton.
const assert = require("node:assert/strict");
const { chromium } = require("/home/dev/projects/Prompting/node_modules/playwright-core");

const session = {
  id:"11111111-1111-4111-8111-111111111111", cwd:"/fixture/Baton", agent:"claude",
  model:"claude-opus-5-5", mode:"auto", state:"idle", background:1, account:null,
  title:"Báo cáo phiên về một công việc có tên rất dài và còn lệnh đang chạy ngầm",
  createdAt:Date.now(), updatedAt:Date.now(),
};

// A Range includes the hidden tail past the ellipsis. Intersect it with the title's clip.
function measure(row) {
  const title = row.querySelector(".orca-task > span");
  const time = row.querySelector(".orca-time");
  function textBox(node) {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
  }
  const a = textBox(title), b = textBox(time);
  const right = Math.min(a.right, title.getBoundingClientRect().right);
  return {
    label:time.textContent, clipped:a.right > right, titleWidth:right-a.left,
    titleRight:right, labelLeft:b.left, gap:b.left-right,
    sameLine:a.top < b.bottom && b.top < a.bottom,
    inside:b.right <= row.getBoundingClientRect().right,
  };
}

async function main() {
  const url = new URL(process.env.BATON_UI_TEST_URL);
  assert.equal(url.hostname, "127.0.0.1");
  assert.ok(url.port && url.port !== "6856");
  const browser = await chromium.launch({executablePath:"/usr/bin/google-chrome"});
  try {
    const results = [];
    for (const [width,height] of [[1280,720],[393,852]]) {
      const page = await browser.newPage({viewport:{width,height}, colorScheme:"light"});
      await page.route("**/api/chat/sessions", route => route.fulfill({json:{sessions:[session]}}));
      await page.goto(new URL("/?tree",url).href);
      const row = page.locator(".orca-row").filter({hasText:session.title});
      await row.waitFor({timeout:5000});
      await page.evaluate(() => document.fonts.ready);
      const boxes = await row.evaluate(measure);
      results.push({width,...boxes});
      if (process.env.SHOT_DIR) await page.screenshot({path:process.env.SHOT_DIR+"/"+width+".png"});
      await row.hover();
      assert.equal(await row.locator(".orca-tools").isVisible(), true);
      assert.deepEqual(await row.evaluate(measure),boxes);
      await page.close();
    }
    console.table(results);
    for (const r of results) {
      assert.equal(r.label, "còn 1 lệnh nền");
      assert.ok(r.clipped && r.titleWidth > 0 && r.sameLine && r.inside);
      assert.ok(r.gap > 0, `${r.width}px: title overlaps background label by ${-r.gap}px`);
    }
  } finally { await browser.close(); }
}
module.exports = {session,measure};
if (require.main === module) main().catch(error => { console.error(error); process.exitCode=1; });
