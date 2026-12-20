import { createHash } from "node:crypto";
import { sessionChanges, sessionFileDiff, type FileChange, type SessionChanges } from "./changes.ts";

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_MODEL = process.env.BATON_GROQ_MODEL || "openai/gpt-oss-120b";
const TIMEOUT_MS = 12_000;
const MAX_CACHE_ENTRIES = 64;
const MAX_PROMPT_DIFF_CHARS = 10_000;

export type GroqProvider = "groq" | "groq-backup";

export interface SafetyReport {
  ok: boolean;
  note: string;
  flags: string[];
}

export interface ChangesSummaryResult {
  sessionId: string;
  cwd: string;
  branch: string | null;
  source: "groq" | "fallback" | "clean";
  provider: GroqProvider | null;
  model: string | null;
  cached: boolean;
  durationMs: number;
  hash: string;
  headline: string;
  bullets: string[];
  safety: SafetyReport;
  stats: { files: number; additions: number; deletions: number };
}

export interface SummaryOptions {
  refresh?: boolean;
  fetchImpl?: typeof fetch;
  keys?: { key: string; provider: GroqProvider }[];
  model?: string;
}

interface CacheEntry {
  source: "groq" | "fallback";
  provider: GroqProvider | null;
  model: string | null;
  headline: string;
  bullets: string[];
}

const summaryCache = new Map<string, CacheEntry>();
const latestByCwd = new Map<string, { filesKey: string; headline: string; bullets: string[]; provider: GroqProvider | null; model: string | null }>();

export function clearSummaryCache(): void {
  summaryCache.clear();
  latestByCwd.clear();
}

export function buildFilesFingerprint(
  branch: string | null,
  files: { status: string; path: string; additions: number; deletions: number; binary: boolean }[],
  diffChunks: string[] = [],
): string {
  const h = createHash("sha256");
  h.update(`${branch ?? ""}\n`);
  for (const f of files.slice(0, 50)) {
    h.update(`${f.status}:${f.path}:${f.additions}:${f.deletions}:${f.binary ? 1 : 0}\n`);
  }
  for (const c of diffChunks) h.update(c);
  return h.digest("hex").slice(0, 16);
}

/** Zero-cost lookup for timeline capture: reuses Groq summary if already computed for the same repo state. */
export function peekCachedGroqSummary(
  cwd: string,
  filesKey: string,
): { headline: string; bullets: string[]; provider: GroqProvider | null; model: string | null } | null {
  const hit = latestByCwd.get(cwd);
  if (!hit || hit.filesKey !== filesKey) return null;
  return { headline: hit.headline, bullets: hit.bullets, provider: hit.provider, model: hit.model };
}

/** Calls Groq on an arbitrary pre-built diff digest (used for on-demand timeline point summary). */
export async function summarizeSnapshotDigest(
  digest: string,
  opts: SummaryOptions = {},
): Promise<{ headline: string; bullets: string[]; provider: GroqProvider; model: string } | null> {
  const keys = configuredKeys(opts.keys);
  if (keys.length === 0) return null;
  const model = opts.model || DEFAULT_MODEL;
  const fetchImpl = opts.fetchImpl ?? fetch;
  return callGroqSummary(digest.slice(0, MAX_PROMPT_DIFF_CHARS), keys, model, fetchImpl);
}

function setCache(key: string, val: CacheEntry): void {
  if (summaryCache.size >= MAX_CACHE_ENTRIES) {
    const first = summaryCache.keys().next().value;
    if (first !== undefined) summaryCache.delete(first);
  }
  summaryCache.set(key, val);
}

const SENSITIVE_RULES: { re: RegExp; label: string }[] = [
  { re: /(^|\/)\.env(\.|$)/i, label: "Chạm file môi trường (.env)" },
  { re: /(^|\/)(auth|login|token|secret|credential)/i, label: "Chạm phần đăng nhập / xác thực" },
  { re: /(^|\/)policy\.(ts|js|json)$/i, label: "Chạm file chính sách quota (policy)" },
  { re: /(^|\/)package(-lock)?\.json$/i, label: "Đổi thư viện / cấu hình gói (package.json)" },
  { re: /(^|\/)\.githooks?\//i, label: "Chạm git hook bảo vệ" },
  { re: /(^|\/)migrations?\//i, label: "Chạm migration cơ sở dữ liệu" },
];

/** Deterministic 0-token safety audit so safety warnings never depend on LLM output. */
export function auditSafety(files: FileChange[]): SafetyReport {
  const flags = new Set<string>();
  for (const f of files) {
    for (const r of SENSITIVE_RULES) {
      if (r.re.test(f.path)) flags.add(r.label);
    }
    if (f.status === "deleted" && /(^|\/)(test|tests|__tests__)\/|\.test\.|\.spec\./i.test(f.path)) {
      flags.add("Có file test bị xoá");
    }
  }
  const list = [...flags];
  if (list.length === 0) {
    return {
      ok: true,
      note: "An toàn — không chạm file mật khẩu (.env), xác thực, policy hay cấu hình gói.",
      flags: [],
    };
  }
  return {
    ok: false,
    note: `Cần xem kỹ: ${list.join("; ")}.`,
    flags: list,
  };
}

function groupLabel(p: string): string {
  const lower = p.toLowerCase();
  if (/(^|\/)(test|tests|__tests__)\/|\.test\.|\.spec\./.test(lower)) return "Kiểm thử";
  if (/(^|\/)(web|src\/components|src\/pages|src\/app|ui)\//.test(lower) || /\.(css|scss|html|tsx|jsx|vue)$/.test(lower)) return "Giao diện";
  if (/(^|\/)(core|server|api|worker)\//.test(lower)) return "Máy chủ";
  if (/\.(md|txt|json|yml|yaml|toml)$/.test(lower)) return "Tài liệu / Cấu hình";
  return "Mã nguồn";
}

function buildFallbackSummary(ch: SessionChanges): { headline: string; bullets: string[] } {
  const groups = new Map<string, FileChange[]>();
  for (const f of ch.files) {
    const g = groupLabel(f.path);
    const arr = groups.get(g) ?? [];
    arr.push(f);
    groups.set(g, arr);
  }
  const added = ch.files.filter((f) => f.status === "added" || f.status === "untracked").length;
  const modified = ch.files.filter((f) => f.status === "modified" || f.status === "renamed" || f.status === "copied").length;
  const deleted = ch.files.filter((f) => f.status === "deleted").length;
  const parts = [
    added ? `thêm ${added} file` : null,
    modified ? `sửa ${modified} file` : null,
    deleted ? `xoá ${deleted} file` : null,
  ].filter(Boolean);
  const headline = `Phiên đang có ${ch.summary.files} file thay đổi (${parts.join(", ") || "đã cập nhật"}, +${ch.summary.additions} -${ch.summary.deletions}).`;
  const bullets = [...groups.entries()].slice(0, 4).map(([g, list]) => {
    const names = list.slice(0, 3).map((f) => f.path.split("/").pop() ?? f.path).join(", ");
    const more = list.length > 3 ? ` và ${list.length - 3} file khác` : "";
    return `${g} (${list.length} file): ${names}${more}.`;
  });
  return { headline, bullets };
}

function configuredKeys(override?: { key: string; provider: GroqProvider }[]): { key: string; provider: GroqProvider }[] {
  if (override) return override.filter((k) => Boolean(k.key));
  const list: { key: string | undefined; provider: GroqProvider }[] = [
    { key: process.env.GROQ_API_KEY, provider: "groq" },
    { key: process.env.GROQ_API_KEY_BACKUP, provider: "groq-backup" },
  ];
  return list.filter((k): k is { key: string; provider: GroqProvider } => Boolean(k.key));
}

export function buildDiffDigest(cwd: string, sessionId: string, ch: SessionChanges): { digest: string; hash: string } {
  const fileLines = ch.files.slice(0, 30).map((f) => `${f.status} ${f.path} (+${f.additions} -${f.deletions}${f.binary ? " binary" : ""})`);
  const chunks: string[] = [`Branch: ${ch.branch ?? "(none)"}`, "Files:", ...fileLines, "", "Diff excerpts:"];
  let budget = MAX_PROMPT_DIFF_CHARS;
  for (const f of ch.files.slice(0, 10)) {
    if (f.binary || budget <= 200) continue;
    try {
      const d = sessionFileDiff(cwd, sessionId, f.path);
      if (!d.diff) continue;
      const snippet = d.diff.slice(0, Math.min(1800, budget));
      chunks.push(`--- ${f.path} ---\n${snippet}`);
      budget -= snippet.length;
    } catch {
      // skip unreadable/symlink files
    }
  }
  const digest = chunks.join("\n");
  const hash = createHash("sha256").update(digest).digest("hex").slice(0, 16);
  return { digest, hash };
}

function parseGroqJson(raw: string): { headline: string; bullets: string[] } | null {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(trimmed.slice(start, end + 1)) as { headline?: unknown; bullets?: unknown };
    const headline = typeof obj.headline === "string" ? obj.headline.trim() : "";
    const bullets = Array.isArray(obj.bullets)
      ? obj.bullets.filter((b): b is string => typeof b === "string" && b.trim().length > 0).map((b) => b.trim()).slice(0, 4)
      : [];
    if (!headline || bullets.length === 0) return null;
    return { headline, bullets };
  } catch {
    return null;
  }
}

function isRetryable(status: number): boolean {
  return status === 400 || status === 401 || status === 403 || status === 429 || status >= 500;
}

async function callGroqSummary(
  digest: string,
  keys: { key: string; provider: GroqProvider }[],
  model: string,
  fetchImpl: typeof fetch,
): Promise<{ headline: string; bullets: string[]; provider: GroqProvider; model: string } | null> {
  const system = [
    "Bạn giúp người dùng KHÔNG viết code đọc nhanh thay đổi của một phiên lập trình.",
    "Trả về DUY NHẤT JSON hợp lệ theo dạng: {\"headline\":\"...\",\"bullets\":[\"...\",\"...\"]}.",
    "Quy tắc bắt buộc:",
    "- Tiếng Việt tự nhiên, ngắn gọn, tập trung vào mục tiêu và hành vi nhìn thấy được.",
    "- Hạn chế tối đa tên hàm, tên biến hay thuật ngữ code; nếu cần nhắc file thì nói vai trò của nó.",
    "- headline: đúng 1 câu ngắn (≤ 25 từ) nêu phiên này vừa làm gì.",
    "- bullets: 2 đến 3 gạch đầu dòng ngắn gọn, mỗi dòng ≤ 22 từ, nêu điểm thay đổi chính.",
  ].join("\n");

  for (const { key, provider } of keys) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
    try {
      const res = await fetchImpl(GROQ_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: system },
            { role: "user", content: digest },
          ],
        }),
        signal: ac.signal,
      });
      if (!res.ok) {
        if (isRetryable(res.status)) continue;
        return null;
      }
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const content = data.choices?.[0]?.message?.content ?? "";
      const parsed = parseGroqJson(content);
      if (parsed) return { ...parsed, provider, model };
    } catch {
      // try backup key
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

export async function summarizeSessionChanges(
  cwd: string,
  sessionId: string,
  opts: SummaryOptions = {},
): Promise<ChangesSummaryResult> {
  const t0 = Date.now();
  const ch = sessionChanges(cwd, sessionId);
  const safety = auditSafety(ch.files);

  if (!ch.isRepo || ch.clean) {
    return {
      sessionId,
      cwd,
      branch: ch.branch,
      source: "clean",
      provider: null,
      model: null,
      cached: false,
      durationMs: Date.now() - t0,
      hash: "clean",
      headline: ch.isRepo ? "Chưa có thay đổi nào chưa commit trong phiên này." : "Thư mục phiên không phải kho git.",
      bullets: [],
      safety,
      stats: ch.summary,
    };
  }

  const { digest, hash } = buildDiffDigest(cwd, sessionId, ch);
  const cacheKey = `${cwd}:${hash}`;
  if (!opts.refresh) {
    const hit = summaryCache.get(cacheKey);
    if (hit) {
      return {
        sessionId,
        cwd,
        branch: ch.branch,
        source: hit.source,
        provider: hit.provider,
        model: hit.model,
        cached: true,
        durationMs: Date.now() - t0,
        hash,
        headline: hit.headline,
        bullets: hit.bullets,
        safety,
        stats: ch.summary,
      };
    }
  }

  const keys = configuredKeys(opts.keys);
  const model = opts.model || DEFAULT_MODEL;
  const fetchImpl = opts.fetchImpl ?? fetch;

  if (keys.length > 0) {
    const groq = await callGroqSummary(digest, keys, model, fetchImpl);
    if (groq) {
      setCache(cacheKey, {
        source: "groq",
        provider: groq.provider,
        model: groq.model,
        headline: groq.headline,
        bullets: groq.bullets,
      });
      latestByCwd.set(cwd, {
        filesKey: buildFilesFingerprint(ch.branch, ch.files, [digest]),
        headline: groq.headline,
        bullets: groq.bullets,
        provider: groq.provider,
        model: groq.model,
      });
      return {
        sessionId,
        cwd,
        branch: ch.branch,
        source: "groq",
        provider: groq.provider,
        model: groq.model,
        cached: false,
        durationMs: Date.now() - t0,
        hash,
        headline: groq.headline,
        bullets: groq.bullets,
        safety,
        stats: ch.summary,
      };
    }
  }

  const fb = buildFallbackSummary(ch);
  return {
    sessionId,
    cwd,
    branch: ch.branch,
    source: "fallback",
    provider: null,
    model: null,
    cached: false,
    durationMs: Date.now() - t0,
    hash,
    headline: fb.headline,
    bullets: fb.bullets,
    safety,
    stats: ch.summary,
  };
}
