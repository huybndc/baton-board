import { policyFile } from "./paths.ts";
import { readPolicyRaw } from "./policy.ts";

export interface NtfyConfig { ntfyTopic: string | null; ntfyBaseUrl: string; publicUrl: string }
const record = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
export function readNtfyConfig(policyPath: () => string = policyFile): NtfyConfig {
  let raw: Record<string, unknown> = {};
  try { raw = readPolicyRaw(policyPath()); } catch { /* Missing or broken policy disables push. */ }
  const cfg = { ...record(raw.secretary), ...record(raw.ntfy) };
  const topic = typeof cfg.ntfyTopic === "string" ? cfg.ntfyTopic.trim() : "";
  const url = (v: unknown, fallback: string) => typeof v === "string" && /^https?:\/\//i.test(v.trim()) ? v.trim() : fallback;
  return {
    ntfyTopic: /^[A-Za-z0-9._-]{1,128}$/.test(topic) ? topic : null,
    // The filtered sender can be enabled independently while an older core is
    // still running. Older builds only see ntfyBaseUrl.
    ntfyBaseUrl: url(cfg.publishUrl ?? cfg.ntfyBaseUrl, "https://ntfy.sh").replace(/\/+$/, ""),
    publicUrl: url(cfg.publicUrl, "http://127.0.0.1:6856/"),
  };
}

export async function publishNtfy(
  fetchImpl: typeof fetch,
  cfg: NtfyConfig,
  title: string,
  message: string,
  priority: 3 | 4 = 3,
  sessionPath?: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!cfg.ntfyTopic) return { ok: false, error: "Chưa cấu hình ntfy.ntfyTopic trong baton-policy.json" };
  try {
    const click = sessionPath ? new URL(sessionPath, cfg.publicUrl).href : cfg.publicUrl;
    const res = await fetchImpl(cfg.ntfyBaseUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        topic: cfg.ntfyTopic,
        title,
        message,
        priority,
        tags: ["inbox_tray"],
        click,
        actions: [{ action: "view", label: "Mở Baton", url: click }],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, error: `ntfy trả về HTTP ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

