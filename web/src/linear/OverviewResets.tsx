import { useNavigate } from "react-router-dom";
import { agents, type Quota } from "../fixtures/data";
import { accountName } from "../lib/accounts";
import { resetText, resetSourceText } from "../lib/weeklyReset";
import {
  footerSessionStatus,
  measuredQuotas,
  pctOf,
  primaryRemaining,
  quickTone,
  sortUsableQuotas,
  windowRemainingShortText,
  windowState,
} from "../lib/quickQuota";
import { overQuotaInfo } from "../lib/quotaNotice";
import { useLive } from "../lib/liveStore";
import { VersionLabel } from "../components/VersionLabel";
import { Glyph } from "./Glyph";

const label = (q: Quota) => q.accountLabel ? `${agents[q.agent].name} - ${accountName(q)}` : agents[q.agent].name;

type QuotaTone = "ok" | "warn" | "blocked" | "standby" | "unknown";

interface ClassifiedQuota {
  usable: boolean;
  tone: QuotaTone;
  badge: string;
  tag: "7n" | "5h" | null;
  detail: string;
}

function classifyQuota(q: Quota, isMeasured: boolean): ClassifiedQuota {
  const reset = resetText(q.resetAt);
  const source = resetSourceText(q.resetSource);
  if (q.standby) {
    return { usable: false, tone: "standby", badge: "Tạm nghỉ", tag: null, detail: "" };
  }
  if (q.account?.loginState === "expired") {
    return { usable: false, tone: "blocked", badge: "Hết phiên", tag: null, detail: "cần đăng nhập lại" };
  }
  const over = isMeasured && quickTone(q) === "over";
  const blocked = over || !!q.account?.block;
  if (blocked) {
    const info = overQuotaInfo(q);
    const pctText = info.percent >= 100 ? "100%" : `${info.percent}%`;
    const badge = info.windowLabel
      ? `${info.windowLabel} ${pctText}${info.resetClock ? ` - ${info.resetClock}` : ""}`
      : q.account?.block?.reason ?? "Hết hạn mức";
    const week = windowState(q, "week");
    const weekPart = week.kind === "reset" ? "Tuần đã hồi" : week.kind !== "none" ? `Tuần còn ${windowRemainingShortText(week, q.threshold)}` : "";
    const capPart = q.account?.quotaLimited ? `Trần hạn chế quota ${q.threshold}%` : `Trần ${q.threshold}%`;
    const detail = [capPart, weekPart, q.resetAt ? reset : ""].filter(Boolean).join(" - ");
    return { usable: false, tone: "blocked", badge, tag: null, detail };
  }
  const five = windowState(q, "five");
  const week = windowState(q, "week");
  const primary = isMeasured ? primaryRemaining(q) : null;
  if (primary) {
    const peak = Math.max(pctOf(five) ?? 0, pctOf(week) ?? 0);
    const tone: QuotaTone = peak >= Math.max(0, q.threshold - 15) ? "warn" : "ok";
    const fivePart = five.kind === "reset" ? "5 giờ đã hồi" : five.kind !== "none" ? `5 giờ còn ${windowRemainingShortText(five, q.threshold)}` : "5 giờ ổn";
    const capPart = q.threshold < 100 ? `trần ${q.threshold}%` : "";
    const detail = [fivePart, capPart, reset].filter(Boolean).join(" - ");
    return { usable: true, tone, badge: `Còn ${primary.pct}%`, tag: primary.tag, detail };
  }
  const detail = q.agent === "copilot" ? "" : `chưa có số đo % - ${reset}${source ? ` (${source})` : ""}`;
  return { usable: true, tone: "unknown", badge: "Chưa đo %", tag: null, detail };
}

export function QuotaBar() {
  const { quotas, sessions, connection, lastSyncedAt } = useLive();
  const navigate = useNavigate();
  const measured = new Set(measuredQuotas(quotas));
  const items = quotas.map(q => ({ q, ...classifyQuota(q, measured.has(q)) }));
  const usable = sortUsableQuotas(items.filter(i => i.usable).map(i => i.q));
  const top = usable.find(q => measured.has(q) && primaryRemaining(q) !== null) ?? null;
  const topRem = top ? primaryRemaining(top) : null;
  const topTone = top ? items.find(i => i.q.key === top.key)?.tone ?? "ok" : "unknown";
  const status = footerSessionStatus(sessions);

  return <footer className="orca-quota">
    <div className="orca-quota-left">
      <button popoverTarget="quota-info" className="orca-quota-trigger">
        <Glyph name="Clock3" />
        <span>Hạn mức nhanh</span>
        <span className="orca-quota-count">{usable.length}/{items.length}</span>
        {top && topRem && (
          <>
            <span className="orca-quota-sep" aria-hidden="true">-</span>
            <span className="orca-quota-top">
              <i className={`orca-qdot is-${topTone}`} />
              <strong data-account={top.agent}>{label(top)}</strong>
              <span className="orca-win-tag">{topRem.tag}</span>
              <strong>{topRem.pct}%</strong>
            </span>
          </>
        )}
      </button>
    </div>
    <div className="orca-quota-right">
      {status && (
        <>
          <button
            type="button"
            className={`orca-footer-status is-${status.kind}`}
            onClick={() => navigate(`/session/${encodeURIComponent(status.uid)}`)}
          >
            <i className={`orca-status-dot is-${status.kind}`} />
            <span>{status.label}</span>
          </button>
          <span className="orca-quota-sep orca-quota-live-sep" aria-hidden="true">-</span>
        </>
      )}
      <span className="orca-quota-live">
        <i className={`orca-qdot ${connection.kind === "live" ? "is-ok" : "is-unknown"}`} />
        {connection.kind === "live" ? `Trực tiếp ${lastSyncedAt ?? ""}`.trim() : "Đang đồng bộ…"}
      </span>
    </div>
  </footer>;
}

export function OverviewResets() {
  const { quotas, connection, lastSyncedAt } = useLive();
  const measured = new Set(measuredQuotas(quotas));
  const items = quotas.map(q => ({ q, ...classifyQuota(q, measured.has(q)) }));
  const usableByKey = new Map(items.filter(i => i.usable).map(i => [i.q.key, i]));
  const usable = sortUsableQuotas([...usableByKey.values()].map(i => i.q)).map(q => usableByKey.get(q.key)!);
  const blocked = items.filter(i => !i.usable);
  return <section id="quota-info" popover="auto" className="orca-pop" aria-label="Reset tuần" data-testid="weekly-resets">
    <h2>Hạn mức nhanh - Reset tuần (KST)</h2>
    <p>{usable.length}/{items.length} dùng được - {connection.kind === "live" ? `Trực tiếp - ${lastSyncedAt ?? "đang đồng bộ"}` : "Đang đọc lịch reset…"}</p>
    <VersionLabel />
    {usable.length > 0 && (
      <div className="orca-qbox is-usable" data-testid="quota-group-usable">
        <div className="orca-qbox-head">Dùng được ({usable.length})</div>
        {usable.map(({ q, tone, badge, tag, detail }) => (
          <div className="orca-qrow" key={q.key}>
            <div className="orca-qrow-top">
              <span className="orca-qname"><i className={`orca-qdot is-${tone}`} />{label(q)}</span>
              <span className={`orca-qbadge is-${tone}`}>
                {tag && <span className="orca-win-tag">{tag}</span>}
                {badge}
              </span>
            </div>
            {detail && <div className="orca-qdetail">{detail}</div>}
          </div>
        ))}
      </div>
    )}
    {blocked.length > 0 && (
      <div className="orca-qbox is-blocked" data-testid="quota-group-blocked">
        <div className="orca-qbox-head">Đang chặn ({blocked.length})</div>
        {blocked.map(({ q, tone, badge, detail }) => (
          <div className="orca-qrow is-dim" key={q.key}>
            <div className="orca-qrow-top">
              <span className="orca-qname"><i className={`orca-qdot is-${tone}`} />{label(q)}</span>
              <span className={`orca-qbadge is-${tone}`}>{badge}</span>
            </div>
            {detail && <div className="orca-qdetail">{detail}</div>}
          </div>
        ))}
      </div>
    )}
    {!quotas.length && <p>Chưa có lịch reset</p>}
  </section>;
}
