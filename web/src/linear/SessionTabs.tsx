import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { agents } from "../fixtures/data";
import { Mascot } from "../components/ui";
import { sessionLabel } from "../lib/sessionLabel";
import { detailPath, detailTabs } from "../lib/detailTabs";
import { useLive } from "../lib/liveStore";
import { statusMeta } from "../lib/sessionGroups";
import { useLinearShell } from "./LinearShell";

export function SessionTabs({ uid, mode = "chat" }: { uid: string; mode?: string }) {
  const { sessions, plans } = useLive();
  const { conductor } = useLinearShell();
  const group = detailTabs(uid, sessions, plans ?? [], conductor.boards);
  const navigate = useNavigate();
  const { state } = useLocation();
  const strip = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const visible = group.sessions.length > 1 || Boolean(group.groupKey);

  useLayoutEffect(() => {
    const tab = selected.current;
    if (!tab || !strip.current) return;
    const position = () => {
      tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    position();
    const observer = new ResizeObserver(position);
    for (const button of strip.current.querySelectorAll("button")) observer.observe(button);
    observer.observe(strip.current);
    return () => observer.disconnect();
  }, [uid, visible, group.sessions.map((s) => s.uid).join("|")]);

  useLayoutEffect(() => {
    const tab = selected.current;
    if (!tab || !state?.fromSessionTab) return;
    tab.focus({ preventScroll: true });
  }, [uid, visible, state]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const count = group.sessions.length;
    const index = group.sessions.findIndex((s) => s.uid === uid);
    const keys: Record<string, number> = {
      Home: 0,
      End: count - 1,
      ArrowLeft: (index + count - 1) % count,
      ArrowRight: (index + 1) % count,
    };
    const next = keys[event.key];
    if (typeof next !== "number") return;
    event.preventDefault();
    if (next !== index) navigate(detailPath(group.sessions[next].uid, mode), { state: { fromSessionTab: uid } });
  }

  if (!visible) return null;
  return (
    <div
      ref={strip}
      className="ln-zoom-switcher ln-detail-tabs"
      role="tablist"
      aria-label={group.groupKey ? "Phiên cùng nhóm" : "Phiên lẻ"}
      onKeyDown={onKeyDown}
    >
      {group.sessions.map((s) => {
        const active = s.uid === uid;
        const head = s.uid === group.headUid;
        const status = statusMeta(s);
        const label = ({ "Đã xong": "Xong", "Chờ duyệt": "Chờ bạn" } as Record<string, string>)[status.text] ?? status.text;
        const title = sessionLabel(s, agents[s.agent].name).task;
        const full = [head ? "Đầu não" : group.groupKey ? "Phiên con" : "Phiên lẻ", title, label].join(" - ");
        return (
          <button title={full} aria-label={full}
            key={s.uid}
            data-uid={s.uid}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            ref={active ? selected : undefined}
            className={`ln-sw-pill${active ? " on" : ""}`}
            onClick={() => {
              if (!active) navigate(detailPath(s.uid, mode), { state: { fromSessionTab: uid } });
            }}
          >
            <Mascot agent={s.agent} status={s.status} lead={head} size={20} />
            <strong>{title}</strong>
          </button>
        );
      })}
    </div>
  );
}
