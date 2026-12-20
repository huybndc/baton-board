import { conductorName } from "../lib/handoff";
import { formatHeadLine } from "../lib/opener";
import { agents, type Session } from "../fixtures/data";
import { LOOSE, repoOf, type BandBlock, type HeadBand } from "../lib/mindMap";
import { statusMeta } from "../lib/sessionGroups";
import { Dot, Mascot } from "../components/ui";
import { RetireHead, type RetireHandler } from "./RetireHead";

export interface CardHandlers {
  rowDrag: (id: string) => React.HTMLAttributes<HTMLElement>;
  mascot: (band: HeadBand) => Session["agent"];
  onOpen: (s: Session) => void;
  onContextMenu: (e: React.MouseEvent, uid: string) => void;
  onSessionKey: (e: React.KeyboardEvent, uid: string) => boolean;
  onRetire?: RetireHandler;
  /** rename the group under a head; absent when the core is not connected */
  onName?: (headId: string, title: string) => void;
}

const blockTitle = (b: BandBlock) => (b.title === LOOSE ? "Việc nhạc trưởng tự giữ" : b.title);
const headLine = (h: HeadBand) =>
  formatHeadLine(h.brain ? conductorName(h.brain) : "Chạy ngoài Baton", h.sessionCount, h.running, h.brain);

function Rename({ band, h }: { band: HeadBand; h: CardHandlers }) {
  if (!h.onName) return null;
  return (
    <button
      type="button"
      className="ln-btn sm ghost"
      onClick={(e) => {
        e.stopPropagation();
        h.onName!(band.id, band.title);
      }}
    >
      Đổi tên
    </button>
  );
}

export function SessionBadge({ s }: { s: Session }) {
  const st = statusMeta(s);
  return (
    <span className={`ln-badge ${st.cls}`} title={st.text}>
      <Dot status={s.status} background={s.background} />
      <span className="ln-badge-text">{st.text}</span>
    </span>
  );
}

/** Name and own status on one row: the name ellipsizes, the badge keeps its width. */
export function NameWithBadge({ name, s }: { name: string; s?: Session | null }) {
  return <><span className="ln-name-text" title={name}>{name}</span>{s && <SessionBadge s={s} />}</>;
}

/** Danh sách: head → block → session as an indented tree. Loose sessions stay in the plain list below. */
export function HeadTree({ heads, h }: { heads: HeadBand[]; h: CardHandlers }) {
  return (
    <div className="ln-card ln-hb-tree">
      {heads.map((band) => (
        <div key={band.id} className="ln-hb-tgroup">
          <div
            className={`ln-hb-tr top${band.brain ? " openable" : ""}`}
            {...(band.brain ? h.rowDrag(band.brain.uid) : {})}
            role={band.brain ? "button" : undefined}
            tabIndex={band.brain ? 0 : undefined}
            onClick={band.brain ? () => h.onOpen(band.brain!) : undefined}
            onContextMenu={band.brain ? (e) => h.onContextMenu(e, band.brain!.uid) : undefined}
            onKeyDown={
              band.brain
                ? (e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      h.onOpen(band.brain!);
                    } else {
                      h.onSessionKey(e, band.brain!.uid);
                    }
                  }
                : undefined
            }
          >
            <Mascot agent={h.mascot(band)} status={band.brain?.status ?? "idle"} lead size={28} />
            <span className="ln-hb-who">
              <span className="ln-hb-title ln-name-row">
                <span className="ln-hb-role">Nhạc trưởng</span>
                <NameWithBadge name={band.title} s={band.brain} />
              </span>
              <span className="ln-mm-sub">{headLine(band)}</span>
            </span>
            {band.asks > 0 && <span className="ln-badge warn">{band.asks} câu chờ bạn</span>}
            {band.brain && <span className="ln-hb-hint">Bấm để mở hộp thoại</span>}
            <Rename band={band} h={h} />
            <RetireHead id={band.id} brain={band.brain} sessionCount={band.sessionCount} onRetire={h.onRetire} />
          </div>
          {band.blocks.map((b) => (
            <div key={b.key}>
              <div className="ln-hb-tr blk">
                <span className="ln-hb-guide" />
                <span className={`ln-hb-bar${b.waiting ? " warn" : ""}`} />
                <span className="ln-hb-who">
                  <span className="ln-hb-ct">{blockTitle(b)}</span>
                </span>
                {b.asks.length > 0 ? <span className="ln-badge warn">Chờ bạn</span> : <span />}
                <span className="ln-mm-sub">{b.cards.length} việc</span>
              </div>
              {b.cards.map((l) =>
                l.kind === "session" ? (
                  <button
                    type="button"
                    key={l.session.uid}
                    {...h.rowDrag(l.session.uid)}
                    className="ln-hb-tr leaf"
                    onClick={() => h.onOpen(l.session)}
                    onContextMenu={(e) => h.onContextMenu(e, l.session.uid)}
                    onKeyDown={(e) => {
                      h.onSessionKey(e, l.session.uid);
                    }}
                  >
                    <span className="ln-hb-guide two" />
                    <Mascot agent={l.session.agent} status={l.session.status} lead={false} size={28} />
                    <span className="ln-hb-who">
                      <span className="ln-hb-name">{l.session.summary}</span>
                      <span className="ln-mm-sub">{repoOf(l.session.rawCwd ?? l.session.dir)}</span>
                    </span>
                    <SessionBadge s={l.session} />
                    <span className="ln-mm-sub">{l.session.since}</span>
                  </button>
                ) : (
                  <div key={l.task.id} className="ln-hb-tr leaf">
                    <span className="ln-hb-guide two" />
                    <span className="ln-mm-blank sm" />
                    <span className="ln-hb-who">
                      <span className="ln-hb-name">{l.task.title}</span>
                    </span>
                    <span className="ln-badge">Kế hoạch</span>
                    <span className="ln-mm-sub">chưa mở</span>
                  </div>
                ),
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
