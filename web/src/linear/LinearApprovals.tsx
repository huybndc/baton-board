import { PermissionCard } from "./PermissionCard";
import { usePersistedChoice } from "../lib/usePersistedChoice";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { agents, normalizeAgentId, type Session } from "../fixtures/data";
import { parseAnsi, trimTrailingEmptyAnsiLines } from "../lib/ansi";
import { detectApprovalMenu } from "../lib/approvalMenu";
import { sendScreenOption } from "../lib/batonApi";
import { canConfirm, questionKey, sendableMenu } from "../lib/choice";
import { useLive } from "../lib/liveStore";
import { parseReplyChoice } from "../../../core/src/prompt";
import { terminalSession } from "../lib/chatApi";
import { chatTerminal } from "../lib/openChatTerminal";
import { openedFor } from "../lib/sessionGroups";
import { sessionLabel } from "../lib/sessionLabel";
import { QuestionCard } from "./QuestionCard";
import { Glyph } from "./Glyph";
import { Mascot, AgentMark } from "../components/ui";

interface HandledEntry {
  id: string;
  uid: string;
  agent: Session["agent"];
  accountLabel?: string | null;
  dir: string;
  command: string;
  decision: "approved" | "rejected" | "answered";
  answer?: string;
  at: string;
}

function extractCommandPreview(s: Session): string {
  if (s.uid.startsWith("chat:") && s.lines[0]) return s.lines[0];
  const clean = s.lines.map((l) => l.trim()).filter(Boolean);
  const cmdLine = [...clean].reverse().find((l) => /^\$|^Bash\(|^\?|npm |npx |git |rm /.test(l));
  return cmdLine || s.summary || clean[clean.length - 1] || "(lệnh đang chờ xác nhận trong terminal)";
}

export function LinearApprovals() {
  const { connection, sessions, refresh } = useLive();
  const navigate = useNavigate();

  const [tab, setTab] = usePersistedChoice<"pending" | "handled">("approvals.tab", ["pending", "handled"], "pending");
  const [params] = useSearchParams();
  const target = params.get("uid");
  useEffect(() => { if (target) setTab("pending"); }, [target, setTab]);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [handled, setHandled] = useState<HandledEntry[]>([]);
  const [err, setErr] = useState<string | null>(null);

  const pendingSessions = useMemo(
    () => sessions.filter((s) => s.status === "review" || s.status === "error").sort((a, b) => Number(b.uid === target) - Number(a.uid === target)),
    [sessions, target],
  );
  const runningSessions = useMemo(() => sessions.filter((s) => s.status === "running"), [sessions]);

  const openTerminal = async (s: Session) => {
    if (!s.uid.startsWith("chat:")) return navigate(`/session/${encodeURIComponent(s.uid)}?tab=terminal`);
    const agent = normalizeAgentId(s.agent);
    if (agent === "shell" || !s.rawCwd) return setErr("Không xác định được agent hoặc thư mục của phiên.");
    setBusyUid(s.uid);
    setErr(null);
    try { navigate(await chatTerminal(s.uid.slice(5), refresh)); }
    catch (e) { setErr(e instanceof Error ? e.message : "Không mở được Terminal."); }
    finally { setBusyUid(null); }
  };

  const sendDecision = async (s: Session, decision: "approved" | "rejected", optionIndex?: number, label?: string) => {
    setBusyUid(s.uid);
    setErr(null);
    const cmd = extractCommandPreview(s);
    const nowLabel = new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });

    try {
      if (connection.kind === "live") {
        const raw = s.ansiScreen || s.screen || s.lines.join("\n");
        await sendScreenOption(s.uid, raw, optionIndex, label, decision === "approved");
        window.setTimeout(() => void refresh(), 550);
      }
      setHandled((prev) => [
        {
          id: `${s.uid}-${Date.now()}`,
          uid: s.uid,
          agent: s.agent,
          accountLabel: s.accountLabel,
          dir: s.dir,
          command: cmd,
          decision,
          at: nowLabel,
        },
        ...prev,
      ]);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Không gửi được phản hồi duyệt tới phiên");
    } finally {
      setBusyUid(null);
    }
  };

  return (
    <section className="ln-screen orca-inbox" data-testid="linear-approvals">
      <header className="orca-head">
        <button className="ln-btn ghost" onClick={() => navigate("/")}>← Tổng quan</button>
        <h1 className="ln-title">Hộp duyệt lệnh</h1>
        <div className="ln-head-actions">
          <button aria-pressed={tab === "pending"} onClick={() => setTab("pending")}>Chờ duyệt ({pendingSessions.length})</button>
          <button aria-pressed={tab === "handled"} onClick={() => setTab("handled")}>Đã xử lý trong phiên này ({handled.length})</button>
        </div>
      </header>
      {err && <div role="alert" className="qc-note">{err}</div>}
      <div className="orca-questions">
        {tab === "pending" ? (
          pendingSessions.length === 0 ? (
            <div className="ln-card flex flex-col items-center gap-2.5 px-6 py-12 text-center">
              <div className="grid size-12 place-items-center rounded-xl border border-dashed border-[var(--k-line-2)] bg-[var(--k-bg)] text-lg font-bold text-[var(--k-good)]">
                ✓
              </div>
              <h3 className="m-0 text-base font-bold text-[var(--k-ink-hi)]">Không có lệnh nào đang chờ duyệt</h3>
              <p className="m-0 max-w-md text-[13px] text-[var(--k-mute)]">
                Khi một phiên Claude, Antigravity, Codex hay Copilot dừng lại hỏi xác nhận chạy lệnh, thẻ duyệt sẽ hiện ngay tại đây.
              </p>
              <button type="button" className="ln-btn sm ghost mt-1" onClick={() => navigate("/")}>
                Về lưới phiên ({sessions.length})
              </button>
            </div>
          ) : (
            pendingSessions.map((row) => {
              const s = terminalSession(row);
              const isError = s.status === "error";
              const cmd = extractCommandPreview(s);
              const raw = s.ansiScreen || s.screen || s.lines.join("\n");
              const box = parseReplyChoice(raw);
              const parsed = trimTrailingEmptyAnsiLines(parseAnsi(raw));
              const menu = sendableMenu(raw, detectApprovalMenu(parsed.slice(-24), true));
              const confirmable = canConfirm(raw);
              const preview = s.uid.startsWith("chat:") ? /^([^()]+)\(([\s\S]*)\)$/.exec(cmd) : null;
              const isHighRisk = isError || /git push|--force|rm -rf|systemctl|rebase/i.test(cmd);
              const busy = busyUid === s.uid;

              const label = sessionLabel(s, agents[s.agent].name);
              return (
                <div key={s.uid} className="ln-card orca-question">
                  <header>
                    <Mascot agent={s.agent} status={s.status} lead={s.role === "head"} size={24} fallback={<AgentMark id={s.agent} />} />
                    <strong>{agents[s.agent].name}</strong>
                    {s.accountLabel && <span>{s.accountLabel}</span>}
                    <span>{label.project}</span>
                    <span>{openedFor(s.createdAt_ms)}</span>
                    <em>{isError ? "Phiên gặp lỗi" : isHighRisk ? "Rủi ro cao - Kiểm tra kỹ" : "Cần xác nhận"}</em>
                    <button className="ml-auto" disabled={busy} onClick={() => void openTerminal(s)}><Glyph name="SquareTerminal" />Mở terminal</button>
                  </header>
                  {!isError && box && box.options.length > 1 && connection.kind === "live" ?
                    <>
                    {isHighRisk && !box.question.includes(cmd) && <code className="block break-words px-6 pt-4">{cmd}</code>}
                    <QuestionCard who={agents[s.agent].name} key={questionKey(box)} sessionId={s.uid} box={box} tag={box.header ?? ""} onSent={answer => {
                      setHandled(prev => [{id: s.uid + Date.now(), uid: s.uid, agent: s.agent, dir: s.dir, command: box.question, decision: "answered",
                        answer, at: new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}, ...prev]);
                      setTab("handled");
                      void refresh();
                    }} /></> :
                    !isError && confirmable ?
                    <PermissionCard who={agents[s.agent].name} tool={preview?.[1] ?? (cmd.startsWith("$ ") ? "Bash" : "lệnh")}
                      command={preview?.[2] ?? cmd.replace(/^\$ /, "")} busy={busy}
                      onAnswer={allow => void sendDecision(s, allow ? "approved" : "rejected")} /> :
                    <div className="orca-confirm">
                      <code>{cmd}</code>
                      {cmd !== s.summary && <p>{s.summary}</p>}
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {!isError && (
                      <>
                        {menu && menu.options.length > 0 ? (
                          menu.options.slice(0, 3).map((opt) => {
                            const isCancel = /no|cancel|reject|deny|huỷ|từ chối/i.test(opt.label);
                            return (
                              <button
                                key={opt.optionIndex}
                                type="button"
                                disabled={busy}
                                onClick={() => void sendDecision(s, isCancel ? "rejected" : "approved", opt.optionIndex, opt.label)}
                                className={`ln-btn sm ${
                                  isCancel ? (isHighRisk ? "danger-solid" : "danger") : opt.optionIndex === 0 && !isHighRisk ? "primary" : ""
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })
                        ) : null}
                      </>
                    )}
                  </div>
                  </div>}
                </div>
              );
            })
          )
        ) : handled.length === 0 ? (
          <div className="ln-card p-8 text-center text-sm text-[var(--k-mute)]">
            Chưa có lệnh nào được duyệt hoặc từ chối trong phiên làm việc này.
          </div>
        ) : (
          handled.map((h) => (
            <div
              key={h.id}
              className="ln-card flex flex-col gap-2 p-4 opacity-85"
              style={{ borderLeft: `3.5px solid ${h.decision !== "rejected" ? "var(--k-good)" : "var(--k-bad)"}` }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className={`ln-badge ${h.decision !== "rejected" ? "good" : "bad"}`}>
                  {h.decision === "answered" ? "Đã gửi" : h.decision === "approved" ? "Đã cho phép" : "Đã từ chối"}
                </span>
                <AgentMark id={h.agent} size="sm" />
                <strong data-agent={h.agent} className="ln-agent-name text-[13px]">{agents[h.agent].name}</strong>
                {h.accountLabel && <span className="ln-acc-chip">{h.accountLabel}</span>}
                <span className="ln-mono text-[11.5px] text-[var(--k-mute)]">{h.dir}</span>
                <span className="ln-mono ml-auto text-[11px] text-[var(--k-mute)]">{h.at}</span>
              </div>
              <div className="ln-mono break-words rounded-md border border-[var(--k-line)] bg-[var(--k-inset)] px-3 py-2 text-xs text-[var(--k-ink)]">
                {h.command}{h.answer && <p>{h.answer}</p>}
              </div>
            </div>
          ))
        )}

        {/* Active background agents status strip */}
        {runningSessions.length > 0 && (
          <div className="orca-running">
            <Mascot agent={runningSessions[0].agent} status="running" lead={runningSessions[0].role === "head"} size={24} />
            <span>{agents[runningSessions[0].agent].name} - {runningSessions[0].accountLabel || "Mặc định"} - {runningSessions[0].summary}</span>
            <span className="ml-auto">{runningSessions.length} đang chạy</span>
          </div>
        )}
      </div>
    </section>
  );
}
