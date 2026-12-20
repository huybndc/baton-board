// Run against a local Vite preview, with disposable Prompting responses.
const assert = require("node:assert/strict");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const url = new URL("/mockups?viec=demo", process.env.BATON_UI_TEST_URL);
assert.equal(url.hostname, "127.0.0.1");
assert(url.port && url.port !== "6856");

(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const files = ["v1", "v2"].map(id => ({
      id, code:`dashboard-home-${id}`, name:`dashboard-home-${id}-Ảnh.png`.normalize("NFD"),
      type:"png", device:"other", approved:false, mtimeMs:1
    }));
    // Prompting keeps the code stable when approval changes the file ID and name.
    const second = files[1];
    const selected = {...second, approved:true, id:"selected", name:"_Selected-"+second.name.normalize("NFC")};
    const task = {id:"demo", project:"Demo", name:"Dashboard", status:"wait", files};
    await page.route(/\/api\/mockups/, route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/reply")) return route.fulfill({json:{recipient:null}});
      if (path.endsWith("/approve")) {
        const request = route.request();
        const approved = request.method() === "POST";
        const current = approved ? second : selected;
        assert.equal(path, `/api/mockups/files/${current.id}/approve`);
        assert.equal(request.postDataJSON().expectedName, current.name);
        const changed = approved ? selected : second;
        return route.fulfill({json:{task:{...task, files:[files[0],changed]}}});
      }
      if (path.includes("/files/")) return route.fulfill({contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>'});
      return route.fulfill({json:{open:[task],done:[],auth:{canWrite:true}}});
    });
    await page.goto(url.href);
    await page.locator(".mr-shot").nth(1).click();
    for (const [action, notice, expected] of [["Duyệt file","Đã duyệt",selected],["Bỏ duyệt","Đã bỏ duyệt",second]]) {
      await page.getByRole("button",{name:"Tuỳ chọn xem và duyệt"}).click();
      await page.getByRole("button",{name:action,exact:true}).click();
      await page.locator(".mr-note").filter({hasText:notice}).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("file"), expected.id);
      assert.equal(await page.locator(".mr-shot[aria-current=true]").getAttribute("title"), expected.name);
      assert.equal(await page.locator(".mr-toolbar b").textContent(), "dashboard-home-v2-Ảnh");
    }
  } finally { await browser.close(); }
})();
