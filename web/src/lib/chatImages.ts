export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGES = 6;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
/** Same line core appends before the image paths of a message (core/src/chatRoutes.ts). */
export const IMAGE_NOTE = "Ảnh đính kèm (đọc bằng đường dẫn):";

const NAME_IN_PATH = /^\[ảnh\] .*\/uploads\/([0-9a-f-]{36}\.(?:png|jpg|gif|webp))\s*$/;

/** Message text as typed, plus the upload names core appended for the agent. */
export function splitImageNote(text: string): { text: string; images: string[] } {
  const marker = `\n\n${IMAGE_NOTE}\n`;
  const i = text.lastIndexOf(marker);
  if (i < 0) return { text, images: [] };
  const lines = text.slice(i + marker.length).split("\n");
  const images = lines.flatMap(line => NAME_IN_PATH.exec(line)?.[1] ?? []);
  if (images.length !== lines.length || images.length > MAX_IMAGES) return { text, images: [] };
  return { text: text.slice(0, i), images };
}

const mb = (n: number): string => `${(n / 1024 / 1024).toFixed(1).replace(".", ",")}MB`;

/** A Vietnamese reason the file cannot be sent, or null when it is fine. */
export function imageProblem(file: { name: string; type: string; size: number }): string | null {
  if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) return `Không nhận "${file.name}": chỉ nhận PNG, JPEG, WebP, GIF.`;
  if (file.size > MAX_IMAGE_BYTES) return `Không nhận "${file.name}": ảnh nặng ${mb(file.size)}, tối đa 10MB.`;
  if (file.size === 0) return `Không nhận "${file.name}": ảnh rỗng.`;
  return null;
}

export async function uploadImage(file: Blob): Promise<{ name: string; bytes: number; path: string }> {
  const res = await fetch("/api/uploads", { method: "POST", credentials: "same-origin", body: file });
  const body = (await res.json().catch(() => ({}))) as { name?: string; bytes?: number; path?: string; error?: string };
  if (!res.ok || !body.name) throw new Error(body.error ?? `HTTP ${res.status}`);
  return { name: body.name, bytes: body.bytes ?? file.size, path: body.path ?? "" };
}

export const uploadUrl = (name: string): string => `/api/uploads/${encodeURIComponent(name)}`;
