// "Ghi người mở" / "Đổi tên": Huy says who opened a group of sessions and what to call it.
import { useEffect, useState } from "react";
import { agents, type AgentId, type DisplayAgentId, type Session } from "../fixtures/data";
import { signSessionsApi } from "../lib/batonApi";
import { nameDraft, signIds, signatureFor, type OpenedBy } from "../lib/opener";

import { Mascot } from "../components/ui";
import { mascotChoices, postBox } from "../lib/mailbox";

export interface NameTarget {
  headId?: string;
  mascot?: DisplayAgentId;
  /** the group's present name; empty when nobody signed */
  title: string;
  previous: OpenedBy | null;
  members: Session[];
}

export function NameGroupModal({ target, onClose, onDone }: { target: NameTarget; onClose: () => void; onDone: () => void }) {
  const [draft, setDraft] = useState(() => nameDraft(target.previous, target.title));
  const inferred = mascotChoices.find(id => target.previous?.agent.toLowerCase().includes(id));
  const [mascot, setMascot] = useState<AgentId>(target.mascot && target.mascot !== "shell" ? target.mascot : inferred ?? "claude");
  const [picked, setPicked] = useState(() => target.members.map((s) => s.uid));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ready = draft.name.trim() !== "" && (picked.length > 0 || !!target.headId && !target.members.length) && !busy;
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const signature = signatureFor(draft, target.previous, () => crypto.randomUUID());
      if (picked.length) await signSessionsApi(signIds(picked), signature);
      if (signature.sessionId) await postBox(signature.sessionId, "profile", { name: signature.name, mascot });

      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Không lưu được tên nhóm");
      setBusy(false);
    }
  };

  const heading = target.previous ? "Đổi tên nhóm" : "Ai đã mở các phiên này?";
  return (
    <div className="ln-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="ln-name-title" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ln-modal" style={{ maxWidth: 560 }}>
        <div className="flex items-center gap-3 border-b border-[var(--k-line)] px-6 py-4">
          <h2 id="ln-name-title" className="m-0 text-[15px] font-semibold text-[var(--k-ink-hi)]">
            {heading}
          </h2>
          <button type="button" className="ln-btn sm ghost ml-auto" onClick={onClose} aria-label="Đóng">
            ✕
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) void save();
          }}
        >
          <div className="flex flex-col gap-4 px-6 py-4">
            <div>
              <label className="ln-mm-lab" htmlFor="ln-name-text">
                Tên nhóm
              </label>
              <input id="ln-name-text" className="ln-input h-8 w-full px-3" autoFocus maxLength={60} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Ví dụ: Claude điều phối Alpha" />
            </div>
            {draft.asHead && <fieldset className="m-0 border-0 p-0">
              <legend className="ln-mm-lab">Linh vật</legend>
              <div className="flex flex-wrap gap-2">{mascotChoices.map(id => <button key={id} type="button" className={`ln-chip-btn${mascot === id ? " on" : ""}`} aria-pressed={mascot === id} onClick={() => setMascot(id)}>
                <Mascot agent={id} status="idle" lead size={28} />{agents[id].name}
              </button>)}</div>
            </fieldset>}
            {target.members.length > 0 && <><fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="ln-mm-lab">Phiên trong nhóm</legend>
              {target.members.map((s) => (
                <label key={s.uid} className="flex items-center gap-2 text-[13px]">
                  <input type="checkbox" checked={picked.includes(s.uid)} onChange={(e) => setPicked((x) => (e.target.checked ? [...x, s.uid] : x.filter((u) => u !== s.uid)))} />
                  <span className="truncate">{s.summary}</span>
                </label>
              ))}
            </fieldset>
            <label className="flex items-start gap-2 text-[13px]">
              <input type="checkbox" className="mt-1" checked={draft.asHead} onChange={(e) => setDraft({ ...draft, asHead: e.target.checked })} />
              <span>
                Xếp người này làm Nhạc trưởng
                <span className="ln-mm-sub block">Nhóm hiện ở thanh bên và có hộp thư riêng.</span>
              </span>
            </label>
            </>}
            {draft.asHead && target.members.length > 0 && (
              <div>
                <label className="ln-mm-lab" htmlFor="ln-name-id">
                  Mã phiên của nhạc trưởng <span className="font-normal text-[var(--k-mute)]">- không bắt buộc</span>
                </label>
                <input id="ln-name-id" className="ln-input h-8 w-full px-3" maxLength={80} value={draft.headId} onChange={(e) => setDraft({ ...draft, headId: e.target.value })} placeholder="Có mã thì phiên nó mở sau này vào đúng nhóm" />
              </div>
            )}
            {err && (
              <div role="alert" className="text-[12px] text-[var(--k-bad-ink-4)]">
                {err}
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 border-t border-[var(--k-line)] px-6 py-4">
            <button type="button" className="ln-btn ghost" onClick={onClose}>
              Huỷ
            </button>
            <button type="submit" className="ln-btn primary" disabled={!ready}>
              {busy ? "Đang lưu…" : "Lưu tên nhóm"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
