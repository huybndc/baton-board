export type DataConnection =
  | { kind: "live"; serverUrl?: string }
  | { kind: "demo"; reason: "explicit" | "offline" | "connecting"; detail?: string };

export function demoBannerText(conn: DataConnection, demoParam: string): string | null {
  if (conn.kind === "live" || conn.reason === "connecting") return null;
  if (conn.reason === "explicit") {
    return `Dữ liệu mẫu (?demo=${demoParam}) — đang xem trạng thái minh họa, không phải phiên thật.`;
  }
  const suffix = conn.detail ? ` (${conn.detail})` : "";
  return `Dữ liệu mẫu — chưa nối máy chủ Baton${suffix}. Phiên, màn hình và hạn mức bên dưới chỉ để xem trước.`;
}

/** Máy chủ chưa trả lần đầu và chưa quá thời gian chờ: giao diện hiện khung xương, không hiện dữ liệu mẫu. */
export function isConnecting(conn: DataConnection): boolean {
  return conn.kind === "demo" && conn.reason === "connecting";
}

export const CONNECT_GRACE_MS = 8000;
