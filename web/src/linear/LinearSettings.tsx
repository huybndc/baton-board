import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { SETTINGS_PREVIEW_ANSI, type AgentId } from "../fixtures/data";
import { fullName } from "../lib/accounts";
import {
  deleteAcpAgent,
  fetchAcpAgents,
  probeAcpAgent,
  saveAcpAgent,
  type AcpAgentStatus,
} from "../lib/batonApi";
import { useLive } from "../lib/liveStore";
import { TERMINAL_SIZES, useTerminalPrefs } from "../lib/terminalPrefs";
import { AnsiTerminal } from "../components/AnsiTerminal";
import { AgentMark, Banner, Dot, StatusPill } from "../components/ui";
import { AccountsTab } from "../pages/SettingsAccounts";
import { RemoteAccessCard } from "./RemoteAccessCard";

interface AcpFormState {
  id?: string;
  name: string;
  bin: string;
  argsText: string;
  model: string;
}

const ACP_PRESETS: { label: string; form: AcpFormState }[] = [
  {
    label: "+ OpenCode (DeepSeek - Ollama)",
    form: { name: "OpenCode", bin: "opencode", argsText: "acp", model: "deepseek/deepseek-chat" },
  },
  {
    label: "+ Gemini CLI",
    form: { name: "Gemini CLI", bin: "gemini", argsText: "--acp", model: "" },
  },
  {
    label: "+ Tự nhập lệnh ACP",
    form: { name: "", bin: "", argsText: "--acp", model: "" },
  },
];

function acpBadgeCode(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase();
  return name.trim().slice(0, 2).toUpperCase() || "AC";
}

function AcpAgentsCard({ live }: { live: boolean }) {
  const [agents, setAgents] = useState<AcpAgentStatus[]>([]);
  const [loading, setLoading] = useState(live);
  const [form, setForm] = useState<AcpFormState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [probingId, setProbingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!live) return;
    setLoading(true);
    try {
      setAgents(await fetchAcpAgents());
    } finally {
      setLoading(false);
    }
  }, [live]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const openPreset = (preset: AcpFormState) => {
    setError(null);
    setForm({ ...preset });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    setError(null);
    const argv = form.argsText.trim() ? form.argsText.trim().split(/\s+/) : [];
    const res = await saveAcpAgent({
      id: form.id,
      name: form.name,
      bin: form.bin,
      argv,
      model: form.model.trim() || null,
      enabled: true,
    });
    setSaving(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setForm(null);
    await reload();
  };

  const handleProbe = async (agent: AcpAgentStatus) => {
    setProbingId(agent.id);
    const res = await probeAcpAgent(agent.bin);
    setAgents((prev) =>
      prev.map((a) => (a.id === agent.id ? { ...a, installed: res.installed, binPath: res.binPath } : a)),
    );
    setProbingId(null);
  };

  const handleDelete = async (id: string) => {
    await deleteAcpAgent(id);
    setConfirmDeleteId(null);
    await reload();
  };

  return (
    <div className="ln-card flex flex-col gap-3.5 p-4 md:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="m-0 text-[15px] font-bold text-[var(--k-ink-hi)]">Agent mở (chuẩn ACP)</h2>
          <p className="m-0 mt-0.5 text-xs text-[var(--k-mute)]">
            Kết nối bất kỳ CLI nào hỗ trợ ACP (như OpenCode cho DeepSeek - OpenRouter - Ollama, hoặc Gemini CLI). Dùng theo API key nên không áp hạn mức 5 giờ / 7 ngày.
          </p>
        </div>
        <button
          type="button"
          className="ln-btn primary sm shrink-0"
          disabled={!live}
          onClick={() => openPreset(ACP_PRESETS[2].form)}
        >
          + Thêm agent ACP
        </button>
      </div>

      {loading ? (
        <div className="rounded-lg border border-[var(--k-line)] px-3.5 py-4 text-xs text-[var(--k-mute)]">
          Đang đọc danh sách agent ACP…
        </div>
      ) : agents.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[var(--k-line-2)] px-4 py-4 text-xs text-[var(--k-mute)]">
          Chưa có agent mở nào. Chọn một mẫu nhanh bên dưới hoặc bấm <strong>+ Thêm agent ACP</strong> để gắn OpenCode (DeepSeek - Ollama) hay CLI chuẩn ACP khác.
        </div>
      ) : (
        <div className="flex flex-col divide-y divide-[var(--k-line)] overflow-hidden rounded-lg border border-[var(--k-line)] bg-[var(--k-bg)]">
          {agents.map((a) => {
            const cmdLine = [a.bin, ...a.argv].join(" ");
            return (
              <div key={a.id} className="flex flex-wrap items-center gap-3 px-3.5 py-2.5 text-[13px]">
                <span
                  aria-hidden="true"
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-[var(--k-selected)] text-[11px] font-bold text-[var(--k-blue-ink)]"
                >
                  {acpBadgeCode(a.name)}
                </span>
                <div className="min-w-[160px] flex-1">
                  <div className="font-semibold text-[var(--k-ink-hi)]">{a.name}</div>
                  <code className="ln-mono mt-0.5 inline-block rounded bg-[var(--k-side)] px-1.5 py-0.5 text-[11.5px] text-[var(--k-mute)]">
                    {cmdLine}
                  </code>
                </div>
                <div className="min-w-[160px] text-xs text-[var(--k-mute)]">
                  Model mặc định: <span className="text-[var(--k-ink)]">{a.model || "theo CLI"}</span>
                </div>
                <span
                  className={`inline-flex items-center gap-1.5 text-xs font-medium ${a.installed ? "text-[var(--k-good-ink)]" : "text-[var(--k-caution)]"}`}
                  title={a.binPath ?? "Không tìm thấy lệnh trong PATH"}
                >
                  <span className="inline-block size-1.5 rounded-full bg-current" aria-hidden="true" />
                  {a.installed ? "Sẵn sàng" : "Chưa cài CLI"}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    className="ln-btn sm ghost"
                    disabled={probingId === a.id}
                    onClick={() => void handleProbe(a)}
                  >
                    {probingId === a.id ? "Đang kiểm…" : "Kiểm tra"}
                  </button>
                  <button
                    type="button"
                    className="ln-btn sm ghost"
                    onClick={() => {
                      setError(null);
                      setForm({
                        id: a.id,
                        name: a.name,
                        bin: a.bin,
                        argsText: a.argv.join(" "),
                        model: a.model ?? "",
                      });
                    }}
                  >
                    Sửa
                  </button>
                  {confirmDeleteId === a.id ? (
                    <button type="button" className="ln-btn sm danger" onClick={() => void handleDelete(a.id)}>
                      Xác nhận xoá
                    </button>
                  ) : (
                    <button type="button" className="ln-btn sm ghost" onClick={() => setConfirmDeleteId(a.id)}>
                      Xoá
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {form && (
        <form
          onSubmit={(e) => void handleSave(e)}
          className="flex flex-col gap-3 rounded-lg border border-[var(--k-line-2)] bg-[var(--k-side)] p-3.5 text-xs"
        >
          <div className="font-semibold text-[var(--k-ink-hi)]">
            {form.id ? `Sửa agent ACP: ${form.name}` : "Thêm agent chuẩn ACP"}
          </div>
          {error && <div className="text-[var(--k-bad-ink)]">{error}</div>}
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-[var(--k-mute)]">Tên hiển thị</span>
              <input
                type="text"
                required
                placeholder="OpenCode"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="ln-input h-8 text-xs"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[var(--k-mute)]">Lệnh CLI (không có khoảng trắng)</span>
              <input
                type="text"
                required
                placeholder="opencode"
                value={form.bin}
                onChange={(e) => setForm({ ...form, bin: e.target.value })}
                className="ln-input ln-mono h-8 text-xs"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[var(--k-mute)]">Tham số ACP</span>
              <input
                type="text"
                placeholder="acp"
                value={form.argsText}
                onChange={(e) => setForm({ ...form, argsText: e.target.value })}
                className="ln-input ln-mono h-8 text-xs"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[var(--k-mute)]">Model mặc định (tuỳ chọn)</span>
              <input
                type="text"
                placeholder="deepseek/deepseek-chat"
                value={form.model}
                onChange={(e) => setForm({ ...form, model: e.target.value })}
                className="ln-input ln-mono h-8 text-xs"
              />
            </label>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button type="button" className="ln-btn sm ghost" onClick={() => setForm(null)}>
              Huỷ
            </button>
            <button type="submit" className="ln-btn sm primary" disabled={saving}>
              {saving ? "Đang lưu…" : "Lưu agent"}
            </button>
          </div>
        </form>
      )}

      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--k-mute)]">
        <span>Mẫu nhanh:</span>
        {ACP_PRESETS.map((p) => (
          <button
            key={p.label}
            type="button"
            disabled={!live}
            onClick={() => openPreset(p.form)}
            className="cursor-pointer rounded-full border border-dashed border-[var(--k-line-2)] bg-[var(--k-bg)] px-2.5 py-1 text-xs text-[var(--k-ink)] hover:bg-[var(--k-hover)]"
          >
            {p.label}
          </button>
        ))}
      </div>
    </div>
  );
}

type SettingsTab = "accounts" | "terminal" | "remote";

const SETTINGS_TABS: { id: SettingsTab; label: string }[] = [
  { id: "accounts", label: "Tài khoản & Hạn mức" },
  { id: "terminal", label: "Terminal & Thông báo" },
  { id: "remote", label: "Truy cập từ xa" },
];

export function LinearSettings() {
  const { quotas, connection, policyError, setStandby, setThreshold } = useLive();
  const [termPrefs, setTermPrefs] = useTerminalPrefs();
  const navigate = useNavigate();
  const hasAccounts = quotas.some((q) => q.account);
  const [tab, setTab] = useState<SettingsTab>("accounts");
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | "unsupported">(() =>
    typeof Notification === "undefined" ? "unsupported" : Notification.permission,
  );

  return (
    <section className="ln-screen" data-testid="linear-settings">
      <div className="mx-auto flex w-full max-w-[960px] flex-col gap-5">
        <div className="ln-head">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="ln-title">Cài đặt Baton</h1>
              {connection.kind === "live" && <span className="ln-badge good">Đồng bộ baton-policy.json</span>}
            </div>
            <div className="ln-sub mt-0.5">
              Quản lý tài khoản, hạn mức, agent mở ACP, terminal và truy cập từ xa
            </div>
          </div>
          <div className="ln-head-actions ln-hide-mob">
            <button type="button" className="ln-btn ghost" onClick={() => navigate("/")}>
              ← Về lưới phiên
            </button>
          </div>
        </div>

        <nav
          role="tablist"
          aria-label="Mục cài đặt"
          className="flex flex-wrap items-center gap-5 border-b border-[var(--k-line)]"
        >
          {SETTINGS_TABS.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(t.id)}
                className={`-mb-px cursor-pointer border-b-2 px-0.5 py-2.5 text-[13.5px] transition-colors ${
                  active
                    ? "border-[var(--k-blue-ink)] font-semibold text-[var(--k-ink-hi)]"
                    : "border-transparent font-medium text-[var(--k-mute)] hover:text-[var(--k-ink)]"
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </nav>

        {policyError && <Banner tone="err">{policyError}</Banner>}

        {tab === "accounts" && (
          <div className="flex flex-col gap-5">
            {/* Accounts & Multi-account Quota Management */}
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

            <AcpAgentsCard live={connection.kind === "live"} />
          </div>
        )}

        {tab === "terminal" && (
          <div className="flex flex-col gap-5">
            {/* Terminal Preferences */}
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

            {/* General Info & Notifications */}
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
        )}

        {tab === "remote" && <RemoteAccessCard />}
      </div>
    </section>
  );
}
