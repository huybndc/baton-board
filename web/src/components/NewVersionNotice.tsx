import { useEffect, useState } from "react";
import { entryScript, newerBuild, stashComposer, VERSION_CHECK_MS } from "../lib/appVersion";
import { AGENT_NAME, isBuildAgent, noticeOf, type BuildAgent, type BuildInfo } from "../lib/buildInfo";
import { Btn } from "./ui";

/** The bundle this tab is running; null under the dev server, which updates itself. */
const runningBuild = () => {
  const src = document.querySelector('script[type="module"][src^="/assets/"]')?.getAttribute("src");
  return src ?? null;
};

export function NewVersionNotice() {
  const [served, setServed] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);

  useEffect(() => {
    if (!runningBuild()) return;
    let alive = true;
    const check = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const res = await fetch("/index.html", { cache: "no-store" });
        const script = res.ok ? entryScript(await res.text()) : null;
        if (alive && script) setServed(script);
      } catch {
        // the server is restarting: ask again later
      }
    };
    void check();
    const timer = setInterval(() => void check(), VERSION_CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);

  const next = newerBuild(runningBuild(), served, dismissed);
  const sign = useSignature(next);
  if (!next) return null;

  const reload = () => {
    stashComposer(location.pathname, document.querySelector<HTMLTextAreaElement>("textarea[data-composer]")?.value ?? "");
    location.reload();
  };

  const n = sign ? noticeOf(sign.info) : null;
  return (
    <div
      role="status"
      data-testid="new-version"
      className="fixed inset-x-3 top-14 z-[60] rounded-[10px] border border-bt-accent/45 bg-bt-hover py-3 pl-4 pr-3 text-bt-md text-bt-ink shadow-md md:inset-x-auto md:bottom-24 md:right-5 md:top-auto md:w-[420px]"
    >
      <div className="flex items-center gap-3">
        <span className="size-2 shrink-0 rounded-full bg-bt-accent" aria-hidden="true" />
        <b className="flex-1 font-semibold text-bt-ink2">Có bản mới</b>
        <Btn kind="primary" className="font-semibold" onClick={reload}>
          Tải lại
        </Btn>
        <button type="button" className="h-11 whitespace-nowrap rounded-md px-2 text-bt-sm text-bt-mute hover:text-bt-ink2 md:h-6" onClick={() => setDismissed(next)}>
          Để sau
        </button>
      </div>
      {sign && n && (
        <div className="ml-5 mt-3 text-bt-sm">
          <div className="flex items-center gap-2">
            {sign.info.agent ? <AgentTag agent={sign.info.agent} /> : null}
            <span className="min-w-0 flex-1 truncate font-medium text-bt-ink2">
              {sign.info.agent ? (sign.title ?? "Phiên đã đóng") : "Nạp lại từ terminal, không qua phiên agent"}
            </span>
            <span className="shrink-0 tabular-nums text-bt-mute">{clock(sign.info.builtAt)}</span>
          </div>
          {n.lines.length > 0 && (
            <ul className="ml-4 mt-1.5 flex list-disc flex-col gap-1.5 leading-snug">
              {n.lines.map((l, i) => (
                <li key={i}>
                  {l.subject}
                  {l.other ? <AgentTag agent={l.other} small /> : null}
                </li>
              ))}
            </ul>
          )}
          {(n.more > 0 || n.dirty) && (
            <p className="mt-2.5 text-bt-mute">
              {[n.more > 0 ? `+${n.more} thay đổi khác` : "", n.dirty ? "kèm phần đang sửa dở chưa commit" : ""].filter(Boolean).join(" - ")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function AgentTag({ agent, small = false }: { agent: BuildAgent; small?: boolean }) {
  return (
    <span
      data-agent={agent}
      className={`shrink-0 rounded px-1.5 font-semibold ${small ? "ml-1.5 text-bt-xs" : ""}`}
      style={{ color: "var(--agent-ink)", background: "color-mix(in srgb, var(--agent-bar) 16%, transparent)" }}
    >
      {AGENT_NAME[agent]}
    </span>
  );
}

const clock = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
};

/** Who built `entry` and what changed; null until known, or when that build wrote no info. */
function useSignature(entry: string | null): { info: BuildInfo; title: string | null } | null {
  const [sign, setSign] = useState<{ entry: string; info: BuildInfo; title: string | null } | null>(null);
  useEffect(() => {
    if (!entry || sign?.entry === entry) return;
    let alive = true;
    void (async () => {
      try {
        const res = await fetch("/api/build-info", { cache: "no-store" });
        const info = res.ok ? ((await res.json()) as BuildInfo) : null;
        if (!info || info.entry !== entry || !Array.isArray(info.commits)) return;
        if (!isBuildAgent(info.agent)) info.agent = null;
        let title: string | null = null;
        if (info.sessionId) {
          const r = await fetch("/api/sessions/active", { cache: "no-store" });
          const rows = r.ok ? ((await r.json()) as { sessions?: { id: string; title?: string | null }[] }).sessions : [];
          title = rows?.find((x) => x.id === info.sessionId)?.title ?? null;
        }
        if (alive) setSign({ entry, info, title });
      } catch {
        // no signature: the plain notice still works
      }
    })();
    return () => {
      alive = false;
    };
  }, [entry, sign?.entry]);
  return sign && sign.entry === entry ? sign : null;
}
