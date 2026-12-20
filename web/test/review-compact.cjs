// Run against the local Vite preview. All mockup responses are disposable.
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const url = new URL("/mockups?viec=demo", process.env.BATON_UI_TEST_URL);
assert.equal(url.hostname, "127.0.0.1");
assert(url.port && url.port !== "6856");

function luminance(rgb) {
  const [r,g,b] = rgb.match(/\d+/g).map(n => Number(n)/255)
    .map(c => c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4);
  return .2126*r + .7152*g + .0722*b;
}

async function checkContrast(button) {
  const colors = await button.evaluate(el => {
    const style = getComputedStyle(el);
    return [style.color, style.backgroundColor];
  });
  const [a,b] = colors.map(luminance);
  const ratio = (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  console.log("Gửi", await button.isDisabled() ? "disabled" : "enabled", ...colors, ratio.toFixed(2));
  assert(ratio >= 4.5);
}

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width:1920,height:1012}, colorScheme:"dark"});
    page.setDefaultTimeout(5000);
    const long = "Bản 1 - " + "Tên rất dài ".repeat(30).trim();
    const files = ["So sánh","App thật",long,"Bản 2","Chi tiết"].map((label,i) => ({
      id:String(i), name:"_Selected-laptop-0"+(i+1)+"-"+label+".png", device:"laptop", type:"png", approved:true
    }));
    const task = {id:"demo",project:"Baton",name:"Thử duyệt",status:"ok",files};
    let recipient = null;
    await page.route(/\/api\/mockups/, route => {
      const path = new URL(route.request().url()).pathname;
      if (path.includes("/files/")) return route.fulfill({contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>'});
      return route.fulfill({json:path.endsWith("/reply") ? {recipient} : {open:[task],done:[],auth:{canWrite:true}}});
    });
    const send = page.locator(".mr-primary");
    const side = page.locator(".ln-sidebar");
    const zoom = page.locator(".mr-enlarge");
    const bar = page.locator(".mr-toolbar");
    const chip = bar.getByText("Bạn đã chọn");
    const width = px => page.waitForFunction(w => document.querySelector(".ln-sidebar")?.offsetWidth === w, px);
    for (const colorScheme of ["light","dark"]) {
      await page.emulateMedia({colorScheme});
      for (recipient of [null, {id:"test",title:"Test"}]) {
        await page.goto(url.href);
        await page.locator(".mr-target b").getByText(recipient ? "Test" : "Chưa có phiên nhận").waitFor();
        assert.equal(await send.isEnabled(), !!recipient);
        await checkContrast(send);
        await send.hover();
        await checkContrast(send);
      }
    }
    await width(56);
    assert.equal((await page.locator(".mr-preview").boundingBox()).width,1392);
    const settings = side.locator('a[href="/settings"]');
    const toggle = side.locator('.orca-base a[href="/settings"] + button');
    async function checkToggle(open) {
      await width(open ? 288 : 56);
      assert.equal(await toggle.count(), 1);
      assert.equal(await toggle.getAttribute("title"), open ? "Thu gọn thanh bên" : "Mở thanh bên");
      assert.equal(await toggle.getAttribute("aria-expanded"), String(open));
      assert.equal(await toggle.textContent(), "");
      const a = await settings.boundingBox(), b = await toggle.boundingBox();
      assert(open ? b.x >= a.x + a.width && b.y === a.y : b.y >= a.y + a.height && b.x === a.x);
    }
    await checkToggle(false);
    await side.getByTitle("Tổng quan", {exact:true}).click();
    await checkToggle(true);
    await page.goBack();
    await checkToggle(false);
    await side.getByTitle("Mở thanh bên", {exact:true}).click();
    await checkToggle(true);
    await page.reload();
    await checkToggle(true);
    await side.locator('a[href="/history"]').click();
    await checkToggle(true);
    await side.getByTitle("Thu gọn thanh bên", {exact:true}).click();
    await checkToggle(false);
    await page.reload();
    await checkToggle(false);
    await page.goBack();
    await checkToggle(false);
    await page.locator(".mr-shot").nth(2).click();
    await zoom.click();
    await bar.getByText("3 / 5").waitFor();
    assert(await chip.isVisible());
    const title = bar.locator("b");
    assert.deepEqual(await title.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.fontWeight,style.fontSize];
    }), ["700","18px"]);
    assert.equal(await title.getAttribute("title"), long);
    assert(await title.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis"));
    await page.keyboard.press("ArrowRight");
    await bar.getByText("4 / 5").waitFor();
    assert.equal(await chip.count(),0);
    await page.keyboard.press("Escape");
    await page.getByRole("radio",{name:"Bản 2"}).click();
    await zoom.click();
    assert(await chip.isVisible());
    await page.setViewportSize({width:390,height:844});
    assert(await side.isHidden());
    assert(await chip.isHidden());
    assert(await bar.locator('[aria-label="Bạn đã chọn"] svg').isVisible());
    await zoom.click();
    await page.getByRole("radio",{name:"Giữ nguyên"}).click();
    await zoom.click();
    assert.equal(await chip.count(),0);
    await page.goto(new URL("/?tree=1", url).href);
    await side.waitFor();
    assert(await toggle.isHidden());
    assert(await side.locator(".orca-tree").isVisible());
    console.log("PASS - contrast, sidebar, navigation, zoom, choice and phone");
  } finally { await browser.close(); }
})();
