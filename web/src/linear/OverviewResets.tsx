import { agents, type Quota } from "../fixtures/data";
import { accountName } from "../lib/accounts";
import { resetText, resetSourceText } from "../lib/weeklyReset";
import { measuredQuotas, pctOf, pickQuickQuotas, quickTone, windowShortText, windowState, windowNote } from "../lib/quickQuota";
import { overQuotaInfo } from "../lib/quotaNotice";
import { useLive } from "../lib/liveStore";
import { VersionLabel } from "../components/VersionLabel";
import { Glyph } from "./Glyph";

const label = (q: Quota) => q.accountLabel ? `${agents[q.agent].name} - ${accountName(q)}` : agents[q.agent].name;

function Reading({ q }: { q: Quota }) {
  const five = windowState(q, "five");
  const week = windowState(q, "week");
  const reset = resetText(q.resetAt);
  const remaining = /còn (.+)\)/.exec(reset)?.[1];
  return <>
    <strong data-account={q.agent}>{label(q)}</strong>
    <span className="orca-window">5 giờ <b title={windowNote("5h", five) ?? undefined}>{five.kind === "reset" ? "đã hồi" : windowShortText(five)}</b></span>
    <i className="orca-meter"><i style={{ width: Math.min(100, pctOf(week) ?? 0) + "%" }} /></i>
    <span className="orca-window">Tuần <b title={windowNote("7d", week) ?? undefined}>{week.kind === "reset" ? "đã hồi" : windowShortText(week)}</b></span>
    <span className="orca-cap">trần {q.threshold}%</span> <span title={reset}>{remaining ?? (q.resetAt ? "chờ cập nhật" : "—")}</span>
  </>;
}

type QuotaTone = "ok" | "warn" | "blocked" | "standby";

function classifyQuota(q: Quota, isMeasured: boolean): { usable: boolean; tone: QuotaTone; badge: string; detail: string } {
  const reset = resetText(q.resetAt);
  const source = resetSourceText(q.resetSource);
  if (q.standby) {
    return { usable: false, tone: "standby", badge: "Tạm nghỉ", detail: "" };
  }
  if (q.account?.loginState === "expired") {
    return { usable: false, tone: "blocked", badge: "Hết phiên", detail: "cần đăng nhập lại" };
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
    const weekPart = week.kind === "reset" ? "Tuần 0% (đã hồi)" : week.kind !== "none" ? `Tuần ${windowShortText(week)}` : "";
    const capPart = q.account?.quotaLimited ? `Trần hạn chế quota ${q.threshold}%` : `Trần ${q.threshold}%`;
    const detail = [capPart, weekPart, q.resetAt ? reset : ""].filter(Boolean).join(" - ");
    return { usable: false, tone: "blocked", badge, detail };
  }
  if (isMeasured) {
    const five = windowState(q, "five");
    const week = windowState(q, "week");
    const peak = Math.max(pctOf(five) ?? 0, pctOf(week) ?? 0);
    const tone: QuotaTone = peak >= Math.max(0, q.threshold - 15) ? "warn" : "ok";
    const weekPct = pctOf(week);
    const badge = weekPct !== null ? `Tuần ${Math.round(weekPct)}% / ${q.threshold}%` : "Sẵn sàng";
    const fivePart = five.kind === "reset" ? "5 giờ đã hồi" : five.kind !== "none" ? `5 giờ ${windowShortText(five)}` : "5 giờ ổn";
    const detail = [fivePart, reset].filter(Boolean).join(" - ");
    return { usable: true, tone, badge, detail };
  }
  const detail = q.agent === "copilot" ? "" : `chưa có số đo % - ${reset}${source ? ` (${source})` : ""}`;
  return { usable: true, tone: "ok", badge: "Sẵn sàng", detail };
}

export function QuotaBar() {
  const { quotas } = useLive();
  const rows = pickQuickQuotas(quotas);
  return <footer className="orca-quota">
    <button popoverTarget="quota-info"><Glyph name="Clock3" />Hạn mức nhanh
      {rows.length > 1 && <small>Vuốt ngang</small>}
    </button>
    <div className="orca-readings">
      {rows.map(q => <button key={q.key} popoverTarget="quota-info"><Reading q={q} /></button>)}
    </div>
    <button popoverTarget="quota-info">Reset tuần <Glyph name="ChevronUp" /></button>
  </footer>;
}

export function OverviewResets() {
  const { quotas, connection, lastSyncedAt } = useLive();
  const measured = new Set(measuredQuotas(quotas));
  const items = quotas.map(q => ({ q, ...classifyQuota(q, measured.has(q)) }));
  const usable = items.filter(i => i.usable);
  const blocked = items.filter(i => !i.usable);
  return <section id="quota-info" popover="auto" className="orca-pop" aria-label="Reset tuần" data-testid="weekly-resets">
    <h2>Hạn mức nhanh - Reset tuần (KST)</h2>
    <p>{usable.length}/{items.length} dùng được - {connection.kind === "live" ? `Trực tiếp - ${lastSyncedAt ?? "đang đồng bộ"}` : "Đang đọc lịch reset…"}</p>
    <VersionLabel />
    {usable.length > 0 && (
      <div className="orca-qbox is-usable" data-testid="quota-group-usable">
        <div className="orca-qbox-head">Dùng được ({usable.length})</div>
        {usable.map(({ q, tone, badge, detail }) => (
          <div className="orca-qrow" key={q.key}>
            <div className="orca-qrow-top">
              <span className="orca-qname"><i className={`orca-qdot is-${tone}`} />{label(q)}</span>
              <span className={`orca-qbadge is-${tone}`}>{badge}</span>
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
