/** The public subset of Prompting's UI Lab API. File IDs change on approval. */
export interface ReviewFile {
  id: string;
  name: string;
  code: string;
  device: "laptop" | "ipad" | "phone" | "other";
  type: "png" | "html" | "gif";
  mtimeMs: number;
  approved: boolean;
  changeRequested: boolean;
}
export interface ReviewTask {
  id: string;
  name: string;
  group: string | null;
  project: string;
  status: "wait" | "change" | "ok" | "done";
  done: boolean;
  hidden?: boolean;
  files: ReviewFile[];
  hiddenFiles?: ReviewFile[];
}
export interface ReviewList {
  open: ReviewTask[];
  done: ReviewTask[];
  auth: { canWrite: boolean };
}
export interface Recipient { id: string; title: string }
export const choices = ["Bản 1", "Bản 2", "Giữ nguyên"] as const;
export const devices = ["all", "laptop", "ipad", "phone"] as const;
export const deviceNames = { all: "Tất cả", laptop: "Laptop", ipad: "iPad", phone: "iPhone", other: "Khác" };
export const statusNames = { wait: "Chờ duyệt", change: "Cần sửa", ok: "Đã duyệt", done: "Đã xong" };
export const replyDelay = 5000;

export function sendAfterDelay(send: () => void) {
  const timer = setTimeout(send, replyDelay);
  return () => clearTimeout(timer);
}

export async function reviewApi<T>(path: string, options: { method?: "POST" | "DELETE"; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const response = await fetch("/api/mockups" + path, {
    method: options.method, signal: options.signal, cache: "no-store",
    ...(options.body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(options.body) } : {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const message = data?.error || "Chưa kết nối được với Prompting.";
    if (!data?.error || data.code === "prompting_unavailable") {
      throw new Error(message + " Xem mục “Duyệt mockup (tuỳ chọn)” trong README tiếng Việt của Baton.");
    }
    throw new Error(message);
  }
  return data;
}

export function shortName(name: string) {
  return name.replace(/\s*\(\d+-\d+\)$/, "").replace(/^.+? \d+ - /, "");
}

function plain(value: string) {
  return value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
}
export function matchesQuery(value: string, query: string) {
  return plain(value).includes(plain(query.trim()));
}

export function originalFileName(name: string) {
  return name.replace(/^_Selected-/, "").normalize("NFC");
}

export function fileLabel(name: string) {
  const label = originalFileName(name).replace(/^(laptop|ipad|phone)-\d+[-_ ]*/i, "").replace(/\.(png|gif|html)$/i, "");
  return /^so sánh( |$)/i.test(label) ? "So sánh" : label;
}

export function variants<T extends {name: string}>(files: T[]): T[] {
  const found = [1, 2].map(n => files.filter(f =>
    new RegExp("^(?:_selected-)?(?:laptop|ipad|phone)-0?" + (n+2) + "[-_ ]+ban[ _-]*" + n + "\\b").test(plain(f.name))
  ));
  return found.every(list => list.length === 1) ? found.flat() : [];
}

export function actionForKey(e: {
  key: string; editing?: boolean; metaKey?: boolean; ctrlKey?: boolean;
  altKey?: boolean; isComposing?: boolean; repeat?: boolean;
}) {
  if (e.editing || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.repeat) return null;
  const key = e.key.toLowerCase();
  return ["arrowright","arrowleft","arrowup","arrowdown"," ","d","s","z","0","1","2","3"].includes(key) ? key : null;
}
