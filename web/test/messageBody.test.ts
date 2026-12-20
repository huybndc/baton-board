import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("compact and detail replies render the same Markdown, with literal code and safe links", async () => {
  const vite = await createServer({ configFile: false, server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, appType: "custom", oxc: { jsx: { runtime: "automatic" } } });
  try {
    const { MessageBody } = await vite.ssrLoadModule("/src/linear/MessageBody.tsx");
    const text = [
      "**Kết quả**", "- Xem [báo cáo](https://example.org/report).", "- Chạy `git status`.",
      "", "3. Xác nhận", "", "```sh", "echo '**giữ nguyên**'", "```",
      "[Tệp](docs/report.md)", "[Liên kết lỗi](javascript:alert)", "<script>invalid</script>",
    ].join("\n");
    for (const compact of [false, true]) {
      const html = renderToStaticMarkup(createElement(MessageBody, { text, bold: true, compact }));
      assert.match(html, /<strong>Kết quả<\/strong>/);
      assert.match(html, /<ul[^>]*><li>[\s\S]*<\/li><li>/);
      assert.match(html, /<ol[^>]*start="3"[^>]*><li>Xác nhận<\/li>/);
      assert.match(html, /<a[^>]*href="https:\/\/example.org\/report"[^>]*>báo cáo<\/a>/);
      assert.match(html, /href="docs\/report.md"/);
      assert.match(html, /<code[^>]*>git status<\/code>/);
      assert.match(html, /<pre[^>]*>[\s\S]*\*\*giữ nguyên\*\*[\s\S]*<\/pre>/);
      assert.doesNotMatch(html, /href="javascript:|<script>/i);
      assert.equal(html.includes("Chép code"), !compact);
    }
    const unfinished = renderToStaticMarkup(createElement(MessageBody, { text: "```c++\n**code", bold: true, compact: true }));
    assert.match(unfinished, /<pre[^>]*>\*\*code<\/pre>/);
  } finally { await vite.close(); }
});
