import type { CSSProperties, ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { agents, normalizeAgentId, type DisplayAgentId, type SessionStatus } from "../fixtures/data";
import { mascotCell } from "../lib/mascot";

export function useDemo(): string {
  const [params] = useSearchParams();
  return params.get("demo") ?? "";
}

/** Cỡ chuẩn logo ở header, dùng chung cho mọi giao diện (Huy, 28-11: một cỡ tiêu chuẩn cho cả 3 app). */
export const LOGO_SIZE = 32;

export function Logo({ size = LOGO_SIZE }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="shrink-0 rounded-md ring-1 ring-white/10">
      <defs>
        <linearGradient id="bt-g" gradientUnits="userSpaceOnUse" x1="10" y1="10" x2="54" y2="54">
          <stop offset="0" stopColor="#4daafc" />
          <stop offset="1" stopColor="#a371f7" />
        </linearGradient>
      </defs>
      {/* Huy chốt 28-11 (UI Lab/Favicon 3 dự án, _Selected-laptop-21): ô điều phối có con trỏ >_, dây nối ba agent. Cùng hình với public/favicon.svg */}
      <rect width="64" height="64" rx="15" fill="#16181d" />
      <path d="M30 20H40.5M20 30V40.5M27 27 41 41" stroke="#fff" strokeOpacity=".35" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="10" y="10" width="20" height="20" rx="6" fill="url(#bt-g)" />
      <path d="M14.6 15.6 19 20 14.6 24.4" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="20.6" y="22.6" width="5.6" height="2.6" rx="1.2" fill="#fff" />
      <rect x="35" y="11" width="18" height="18" rx="5" fill="none" stroke="#8e8ff9" strokeOpacity=".7" strokeWidth="2" />
      <rect x="11" y="35" width="18" height="18" rx="5" fill="none" stroke="#4daafc" strokeOpacity=".7" strokeWidth="2" />
      <rect x="35" y="35" width="18" height="18" rx="5" fill="none" stroke="#a371f7" strokeOpacity=".7" strokeWidth="2" />
      <circle cx="44" cy="20" r="3.2" fill="#8e8ff9" />
      <circle cx="20" cy="44" r="3.2" fill="#4daafc" />
      <circle cx="44" cy="44" r="3.2" fill="#a371f7" />
    </svg>
  );
}

const markSize = { sm: "size-4 text-[8px]", md: "size-5 text-[9px]", lg: "size-7 text-bt-xs" } as const;

/* Placeholder cho logo Lobe Icons: chữ cái đầu trong ô nền chuẩn */
export function AgentMark({ id, size = "sm" }: { id: DisplayAgentId; size?: keyof typeof markSize }) {
  const agent = normalizeAgentId(id);
  const a = agents[agent];
  return (
    <span
      className={`${markSize[size]} inline-flex shrink-0 items-center justify-center rounded bg-bt-tile font-semibold leading-none ring-1 ring-inset ring-white/10`}
      style={{ color: `var(--k-${agent}-ink)` }}
      aria-hidden="true"
    >
      {a.glyph}
    </span>
  );
}

/** The agent's creature, its face telling the session's state (the status badge says it in words). */
export function Mascot({
  agent,
  status,
  lead,
  size,
  fallback = null,
}: {
  agent: DisplayAgentId;
  status: SessionStatus;
  lead: boolean;
  size: 20 | 24 | 28 | 48;
  fallback?: ReactNode;
}) {
  const cell = mascotCell(agent, status, lead);
  if (!cell) return fallback;
  const style = { "--s": `${size}px`, "--row": cell.row, "--col": cell.col } as CSSProperties;
  return <span className="ln-mascot" data-cell={`${cell.row}-${cell.col}`} style={style} aria-hidden="true" />;
}

const dotColor: Record<SessionStatus, string> = {
  running: "bt-dot-running",
  idle: "bg-bt-ok",
  review: "bt-dot-review",
  quota: "bt-dot-quota",
  standby: "bg-bt-mute2",
  error: "bg-bt-err",
  interrupted: "bg-bt-warn",
};

export function Dot({ status, background }: { status: SessionStatus; background?: number }) {
  return <span className={`size-2 shrink-0 rounded-full ${background ? "bt-dot-background" : dotColor[status]}`} aria-hidden="true" />;
}

export const statusText: Record<SessionStatus, string> = {
  running: "đang chạy",
  idle: "xong",
  review: "cần duyệt",
  quota: "hết quota",
  standby: "standby",
  error: "lỗi",
  interrupted: "gián đoạn",
};

const pillTone: Record<SessionStatus, string> = {
  running: "bg-bt-run/16 text-bt-run",
  review: "bg-bt-warn text-[var(--k-on-black)]",
  quota: "bg-bt-quota/16 text-bt-quota",
  error: "bg-bt-err text-bt-ink2",
  idle: "bg-bt-ok/15 text-bt-ok",
  standby: "bg-bt-line2 text-bt-mute",
  interrupted: "bg-bt-warn/15 text-bt-warn",
};

export function StatusPill({ status }: { status: SessionStatus }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-bt-xs font-semibold leading-4 ${pillTone[status]}`}>
      {status === "running" && <span aria-hidden="true">⠋</span>}
      {statusText[status]}
    </span>
  );
}

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "primary" | "plain" | "danger" };

export function Btn({ kind = "plain", className = "", ...rest }: BtnProps) {
  const base = "inline-flex h-11 md:h-6 items-center justify-center rounded-md px-3 text-bt-sm whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed";
  const tone =
    kind === "primary"
      ? "bg-bt-accent text-white hover:brightness-110"
      : kind === "danger"
        ? "border border-bt-err/60 text-bt-err hover:bg-bt-hover"
        : "border border-bt-line2 hover:bg-bt-hover";
  return <button {...rest} className={`${base} ${tone} ${className}`} />;
}

export function Banner({ tone, children }: { tone: "warn" | "err" | "ok"; children: React.ReactNode }) {
  const color = { warn: "border-bt-warn", err: "border-bt-err", ok: "border-bt-ok" }[tone];
  return <div role={tone === "err" ? "alert" : "status"} className={`border-l-2 ${color} bg-bt-raised px-3 py-2 text-bt-sm`}>{children}</div>;
}

export function Bar({ value, over }: { value: number | null; over?: boolean }) {
  return (
    <div className="h-1 rounded-sm bg-bt-line2">
      {value !== null && <div className={`h-1 rounded-sm ${over ? "bg-bt-err" : "bg-bt-accent"}`} style={{ width: `${value}%` }} />}
    </div>
  );
}

const paths = {
  grid: "M3 3h8v8H3zM13 3h8v8h-8zM3 13h8v8H3zM13 13h8v8h-8z",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  bulb: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-1-3-2 .5a7 7 0 0 0-1.5-1.5L17 5l-3-1-1 2h-2L10 4 7 5l.5 2A7 7 0 0 0 6 8.5L4 8 3 11l2 1v1l-2 1 1 3 2-.5A7 7 0 0 0 7.5 18L7 20l3 1 1-2h2l1 2 3-1-.5-2a7 7 0 0 0 1.5-1.5l2 .5 1-3-2-1z",
  expand: "M4 10V4h6M20 14v6h-6M4 4l6 6M20 20l-6-6",
  back: "M15 5l-7 7 7 7",
  plus: "M12 5v14M5 12h14",
  stop: "M7 7h10v10H7z",
  close: "M6 6l12 12M18 6L6 18",
  pencil: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  pin: "M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z",
  archive: "M3 3h18v5H3zM4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4",
  trash: "M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
};

export function Icon({ name, size = 24 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}
