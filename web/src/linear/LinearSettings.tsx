import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { SETTINGS_PREVIEW_ANSI, type AgentId } from "../fixtures/data";
import { fullName } from "../lib/accounts";
import { useLive } from "../lib/liveStore";
import { TERMINAL_SIZES, useTerminalPrefs } from "../lib/terminalPrefs";
import { AnsiTerminal } from "../components/AnsiTerminal";
import { AgentMark, Banner, Dot, StatusPill } from "../components/ui";
import { AccountsTab } from "../pages/SettingsAccounts";
import { RemoteAccessCard } from "./RemoteAccessCard";

export function LinearSettings() {
  const { quotas, connection, policyError, setStandby, setThreshold } = useLive();
  const [termPrefs, setTermPrefs] = useTerminalPrefs();
  const navigate = useNavigate();
  const hasAccounts = quotas.some((q) => q.account);
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | "unsupported">(() =>
    typeof Notification === "undefined" ? "unsupported" : Notification.permission,
  );

  return (
    <section className="ln-screen" data-testid="linear-settings">
      <div className="ln-head">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="ln-title">Cài đặt Baton</h1>
            {connection.kind === "live" && <span className="ln-badge good">Đồng bộ baton-policy.json</span>}
          </div>
          <div className="ln-sub mt-0.5">
            Quản lý tài khoản, hạn mức, terminal và truy cập từ xa
          </div>
        </div>
        <div className="ln-head-actions ln-hide-mob">
          <button type="button" className="ln-btn ghost" onClick={() => navigate("/")}>
            ← Về lưới phiên
          </button>
        </div>
      </div>

      {policyError && <Banner tone="err">{policyError}</Banner>}

      <div className="flex max-w-[980px] flex-col gap-5">
        {/* 2. Accounts & Multi-account Quota Management */}
        <div className="ln-card flex flex-col gap-3.5 p-4 md:p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="m-0 text-[15px] font-bold text-[var(--k-ink-hi)]">Tài khoản, Hạn mức &amp; Standby</h2>
              <p className="m-0 mt-0.5 text-xs text-[var(--k-mute)]">
                {quotas.length} tài khoản đồng bộ từ <code className="ln-mono">/api/baton/status</code> - Codex giữ trần tối đa 80%
              </p>
            </div>
            <span className="ln-badge">Ưu tiên: Claude › Antigravity › Codex › Copilot</span>
          </div>

          {hasAccounts ? (
            <AccountsTab />
          ) : (
            <div className="flex flex-col divide-y divide-[var(--k-line)] overflow-hidden rounded-lg border border-[var(--k-line)] bg-[var(--k-bg)]">
              {quotas.map((q) => {
                const max = q.agent === "codex" ? 80 : 100;
                const usage =
                  q.five !== null || q.week !== null
                    ? [q.five !== null ? `5h ${q.five}%` : null, q.week !== null ? `7d ${q.week}%` : null].filter(Boolean).join(" - ")
                    : "Chưa có số liệu";
                return (
                  <div key={q.key} className="flex flex-wrap items-center gap-3 px-3.5 py-2.5">
                    <AgentMark id={q.agent} size="md" />
                    <div className="min-w-[160px]">
                      <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--k-ink-hi)]">
                        <span>{fullName(q)}</span>
                        <span className="ln-mono text-[11.5px] font-normal text-[var(--k-mute)]">{usage}</span>
                      </div>
                    </div>
                    <div className="ml-auto flex flex-wrap items-center gap-2.5">
                      <label className="flex items-center gap-1.5 text-xs text-[var(--k-mute)]">
                        Ngưỡng
                        <input
                          type="number"
                          min={1}
                          max={max}
                          defaultValue={q.threshold}
                          onBlur={(e) => {
                            const n = Number(e.target.value);
                            if (Number.isFinite(n) && n >= 1 && n <= max && n !== q.threshold) {
                              void setThreshold(q.agent as AgentId, n, q.accountId);
                            }
                          }}
                          className="ln-input ln-mono h-7 w-16 text-right text-xs"
                        />
                        <span>%</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => void setStandby(q.agent as AgentId, !q.standby, q.accountId)}
                        className={`ln-standby-pill ${q.standby ? "on" : ""}`}
                      >
                        {q.standby ? "● Standby" : "Standby"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 3. Terminal Preferences */}
        <div className="ln-card flex flex-col gap-4 p-4 md:p-5">
          <h2 className="m-0 text-[15px] font-bold text-[var(--k-ink-hi)]">Terminal &amp; Đọc nhanh</h2>

          <div>
            <div className="mb-1.5 text-xs font-semibold text-[var(--k-mute)]">Cỡ chữ mặc định</div>
            <div className="ln-seg" role="group" aria-label="Cỡ chữ terminal">
              {TERMINAL_SIZES.map((sz) => (
                <button
                  key={sz}
                  type="button"
                  className={termPrefs.fontSize === sz ? "on" : ""}
                  onClick={() => setTermPrefs({ fontSize: sz })}
                >
                  {sz}px
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-hidden rounded-lg border border-[var(--k-line)]">
            <div className="flex h-8 items-center gap-2 border-b border-[var(--k-line)] bg-[var(--k-card-deep)] px-3 text-xs">
              <Dot status="running" />
              <AgentMark id="claude" />
              <span className="font-semibold text-[var(--k-ink-hi)]">Claude</span>
              <StatusPill status="running" />
            </div>
            <div className="max-h-44 overflow-auto p-3" style={{ backgroundColor: "var(--term-bg)" }}>
              <AnsiTerminal wrap raw={SETTINGS_PREVIEW_ANSI} interactive={false} />
            </div>
          </div>

          <div className="flex flex-col gap-3 border-t border-[var(--k-line)] pt-3 text-[13px]">
            <label className="flex cursor-pointer items-center justify-between gap-4">
              <div>
                <div className="font-medium text-[var(--k-ink)]">Click trực tiếp dòng lựa chọn duyệt lệnh trong Terminal</div>
                <div className="text-xs text-[var(--k-mute)]">Tự gửi phím mũi tên + Enter tới tmux mà không cần gõ tay</div>
              </div>
              <input
                type="checkbox"
                checked={termPrefs.mouseApproval}
                onChange={(e) => setTermPrefs({ mouseApproval: e.target.checked })}
                className="size-4 shrink-0"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-4">
              <div>
                <div className="font-medium text-[var(--k-ink)]">Tự động copy vào clipboard khi bôi đen văn bản</div>
                <div className="text-xs text-[var(--k-mute)]">Mặc định tắt để giữ cách sao chép chuẩn của trình duyệt</div>
              </div>
              <input
                type="checkbox"
                checked={termPrefs.copyOnSelect}
                onChange={(e) => setTermPrefs({ copyOnSelect: e.target.checked })}
                className="size-4 shrink-0"
              />
            </label>
          </div>
        </div>

        <RemoteAccessCard />

        {/* 4. General Info & Windows Notifications */}
        <div className="ln-card flex flex-col divide-y divide-[var(--k-line)] overflow-hidden text-[13px]">
          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3">
            <div>
              <div className="font-medium text-[var(--k-ink)]">Thông báo Windows khi hết quota</div>
              <div className="text-xs text-[var(--k-mute)]">
                Báo tối đa 1 lần cho mỗi tài khoản trong mỗi cửa sổ quota; bấm để mở lại bảng Baton
              </div>
            </div>
            <div className="flex items-center gap-2">
              {notifPerm === "granted" ? (
                <span className="ln-badge good">Đã bật</span>
              ) : notifPerm === "denied" ? (
                <span className="ln-badge bad">Trình duyệt đang chặn</span>
              ) : notifPerm === "unsupported" ? (
                <span className="ln-badge">Không hỗ trợ</span>
              ) : (
                <button
                  type="button"
                  className="ln-btn sm quota-outline"
                  onClick={async () => {
                    if (typeof Notification !== "undefined") {
                      setNotifPerm(await Notification.requestPermission());
                    }
                  }}
                >
                  Bật thông báo Windows
                </button>
              )}
            </div>
          </div>
          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <span className="text-[var(--k-ink)]">Kết nối máy chủ</span>
            <span className="ln-mono text-xs text-[var(--k-mute)]">
              {connection.kind === "live" ? "Đã nối máy chủ Baton" : "Dữ liệu mẫu (chưa nối)"}
            </span>
          </div>
          <div className="px-4 py-3 text-xs text-[var(--k-mute)]">
            Baton bắt nguồn từ MulmoTerminal (MIT). Mã nguồn theo Apache-2.0, xem NOTICE.
          </div>
        </div>
      </div>
    </section>
  );
}
