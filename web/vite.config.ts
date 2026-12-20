import { defineConfig, type Connect } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
const readOnlyPreview = env?.BATON_PREVIEW_READ_ONLY === "1";
const apiTarget = env?.BATON_API_URL || "http://127.0.0.1:6856";

const proxy = {
  "/api": { target: apiTarget, changeOrigin: false },
  ...(!readOnlyPreview ? { "/ws": { target: apiTarget, ws: true, changeOrigin: false } } : {}),
};

const blockPubProxy: Connect.NextHandleFunction = (req, res, next) => {
  let pathname: string;
  try {
    pathname = new URL((req as { url?: string }).url ?? "/", "http://core.local").pathname;
  } catch {
    res.writeHead(400);
    res.end();
    return;
  }
  if (readOnlyPreview && pathname.startsWith("/api/") && !["GET", "HEAD"].includes((req as { method?: string }).method ?? "")) {
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Bản xem trước chỉ đọc. Chờ Huy duyệt trước khi áp dụng." }));
    return;
  }
  if (pathname === "/api/pub" || pathname.startsWith("/api/pub/")) {
    res.writeHead(404);
    res.end();
    return;
  }
  next();
};

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "block-pub-proxy",
      configureServer: (server) => { server.middlewares.use(blockPubProxy); },
      configurePreviewServer: (server) => { server.middlewares.use(blockPubProxy); },
    },
  ],
  server: {
    host: "127.0.0.1",
    allowedHosts: true,
    proxy,
  },
  preview: {
    host: "127.0.0.1",
    allowedHosts: true,
    proxy,
  },
});
