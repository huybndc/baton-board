import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { agents, type AgentId, type Session } from "../fixtures/data";
import { accountName, blockOf, DEFAULT_ACCOUNT, loginsOf } from "../lib/accounts";
import { ApiError, fetchAcpAgents, getBatonStatus, startSession, type AcpAgentStatus } from "../lib/batonApi";
import { dialogOptions } from "../lib/chatApi";
import { IMAGE_NOTE } from "../lib/chatImages";
import { detailPath } from "../lib/detailTabs";
import { PROJECTS, jobLine, sendWork, startHead } from "../lib/giveWork";
import { headOptions, pickHead, type HeadOption, type HeadPick } from "../lib/headPick";
import { useLive } from "../lib/liveStore";
import { sessionId } from "../lib/opener";
import { SCRATCH_CWD } from "../lib/sessionLabel";
import { slashCommandsFor } from "../lib/slashCommands";
import { Mascot } from "../components/ui";
import { Glyph } from "./Glyph";
import { LAUNCHERS } from "./NewSessionModal";
import { composerKeys } from "./composerKeys";
import { AttachButton, ImageStrip, ImageViewerHost, useImages } from "./useImages";

type Head = { id: string; title: string; brain: Session };
const models: Record<AgentId, string[]> = {
  claude: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
  codex: ["gpt-6.3-astra"],
  antigravity: ["gemini-4-neon-medium"],
  copilot: ["auto", "claude-sonnet-5.5", "claude-opus-5.5"],
};

function Menu({ label, icon, children }: { label: string; icon: ReactNode; children: ReactNode }) {
  const id = useId();
  return <>
    <button type="button" aria-label={label} popoverTarget={id}>{icon}</button>
    <div className="home-menu" popover="auto" id={id} aria-label={label}>{children}</div>
  </>;
}

export function WorkComposer({ heads, onHead }: { heads: Head[]; onHead: (id: string) => void }) {
  const { connection, refresh, quotas } = useLive();
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const [phone, setPhone] = useState(() => matchMedia("(max-width:767px)").matches);
  const [direct, setDirect] = useState(false);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [target, setTarget] = useState(heads[0]?.id ?? "new");
  const [pick, setPick] = useState<HeadPick | null>();
  const [headOpts, setHeadOpts] = useState<HeadOption[]>([]);
  const [agent, setAgent] = useState<string>("claude");
  const [acpAgents, setAcpAgents] = useState<AcpAgentStatus[]>([]);
  const customAcp = acpAgents.find((a) => a.id === agent) ?? null;
  const [model, setModel] = useState("");
  const [mode, setMode] = useState("auto");
  const [account, setAccount] = useState("");
  const [title, setTitle] = useState("");
  const [cwd, setCwd] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [retryTerminal, setRetryTerminal] = useState(false);
  const scope = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const img = useImages(undefined, scope, !busy);
  const head = direct ? undefined : heads.find(h => h.id === target);
  const chosenNewAgent = !direct && target.startsWith("new:") ? target.slice(4) as AgentId : null;
  const selectedPick = chosenNewAgent
    ? headOpts.find(o => o.agent === chosenNewAgent)?.pick ?? null
    : target === "new" ? (pick ?? null) : null;
  const activeAgent = direct ? (customAcp ? undefined : (agent as AgentId)) : head?.brain.agent ?? chosenNewAgent ?? pick?.agent;
  const dialog = head && (head.brain.kind === "dialog" || head.brain.uid.startsWith("chat:"));
  const [choices, setChoices] = useState<string[]>([]);
  const live = connection.kind === "live";
  const canStart = live && !busy && !img.uploading && !!text.trim() && (direct || !!head || (target === "new" ? pick !== null : !!selectedPick));
  const project = PROJECTS.find(p => p.cwd === cwd);

  useEffect(() => {
    if (live) {
      getBatonStatus().then(st => {
        setPick(pickHead(st));
        setHeadOpts(headOptions(st));
      }, () => {
        setPick(null);
        setHeadOpts([]);
      });
      void fetchAcpAgents().then((list) => setAcpAgents(list.filter((a) => a.enabled)));
    }
  }, [live]);
  useEffect(() => {
    setChoices([]);
    if (!dialog) return;
    let active = true;
    dialogOptions(target).then(({ options }) => {
      if (active) setChoices(options?.models.map(m => m.id) ?? []);
    }).catch(() => {});
    return () => { active = false; };
  }, [dialog, target]);

  useEffect(() => {
    const media = matchMedia("(max-width:767px)");
    const change = () => setPhone(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);

  useEffect(() => {
    const viewport = window.visualViewport;
    const panel = scope.current;
    if (!phone || !viewport || !panel) return;
    // Safari pans as well as resizing when the keyboard appears.
    function resize() {
      if (!viewport || !panel) return;
      const typing = panel.contains(document.activeElement) && viewport.scale === 1 && viewport.height < window.innerHeight;
      panel.toggleAttribute("data-keyboard", typing);
      panel.style.setProperty("--work-height", viewport.height + "px");
      panel.style.setProperty("--work-bottom", window.innerHeight - viewport.offsetTop - viewport.height + "px");
    }
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    panel.addEventListener("focusin", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
      panel.removeEventListener("focusin", resize);
      panel.removeAttribute("data-keyboard");
    };
  }, [phone]);

  function resetOptions() {
    setMode("auto");
    setModel("");
    setErr("");
  }

  async function launch(terminal = false) {
    if (!canStart) return;
    setBusy(true);
    setErr("");
    const images = img.shots.length ? "\n\n" + IMAGE_NOTE + "\n" + img.shots.map(s => "[ảnh] " + s.path).join("\n") : "";
    const options = { mode, ...(model.trim() ? { model: model.trim() } : {}) };
    try {
      if (direct) {
        if (customAcp) {
          const resp = await fetch("/api/chat/sessions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              agent: customAcp.id,
              cwd: cwd.trim() || SCRATCH_CWD,
              prompt: text.trim() + images,
              ...options,
              ...(title.trim() ? { title: title.trim() } : {}),
            }),
          });
          const data = (await resp.json()) as { sessionId?: string; error?: string };
          if (!resp.ok || !data.sessionId) throw new Error(data.error || "Không mở được phiên ACP.");
          navigate(detailPath("chat:" + data.sessionId, "terminal"));
        } else {
          const result = await startSession({
            agent: agent as AgentId, cwd: cwd.trim() || SCRATCH_CWD, prompt: text.trim() + images, ...options,
            ...(title.trim() ? { title: title.trim() } : {}), ...(account ? { account } : {}),
            kind: terminal ? "terminal" : "dialog",
          });
          navigate(detailPath(result.kind === "dialog" ? "chat:" + result.sessionId : result.sessionId, "terminal"));
        }
      } else {
        const line = jobLine(text, picked, false);
        if (head) {
          await sendWork(head.brain, line, img.shots.map(s => s.name), model ? { model } : undefined);
          onHead(head.id);
        } else {
          const result = await startHead(line + images, "Baton - Đầu não - " + text.trim().slice(0, 40), selectedPick, options);
          onHead(sessionId(result.sessionId));
        }
      }
      setText("");
      img.clear();
      void refresh();
    } catch (e) {
      setRetryTerminal(direct && !terminal && e instanceof ApiError && e.status >= 500);
      setErr(e instanceof Error ? e.message : "Không giao được việc");
    } finally {
      setBusy(false);
    }
  }

  return <div ref={scope} className="home-start" data-expanded={expanded}>
    <h2>Bạn muốn làm gì?</h2>
    <fieldset disabled={busy}>
      <div className="home-top">
        <div className="home-switch" role="radiogroup" aria-label="Cách bắt đầu" data-direct={direct}>
          {["Giao đầu não", "Mở phiên thẳng"].map((name, i) =>
            <label key={name}><input type="radio" name="launch" checked={direct === !!i}
              onChange={() => {
                setDirect(!!i);
                if (i) setCwd(picked.length === 1 ? PROJECTS.find(p => p.name === picked[0])?.cwd ?? "" : "");
                else if (project) setPicked([project.name]);
                else if (picked.length === 1) setPicked([]);
                resetOptions();
              }} />{name}</label>)}
        </div>
        <Menu label="Dự án" icon={<><Glyph name="FolderOpen" /><span className="truncate">{(direct ? project?.name || cwd : picked.join(", ")) || "Chưa chọn dự án"}</span><Glyph name="ChevronDown" /></>}>
          <strong>Dự án</strong>
          <button type="button" onClick={() => direct ? setCwd("") : setPicked([])}>Chưa chọn dự án</button>
          {PROJECTS.map(p => <label key={p.cwd}>
            <input type={direct ? "radio" : "checkbox"} name={direct ? "project" : undefined}
              checked={direct ? cwd === p.cwd : picked.includes(p.name)}
              onChange={e => direct ? setCwd(p.cwd) : setPicked(e.target.checked ? [...picked, p.name] : picked.filter(n => n !== p.name))} />
            {p.name}
          </label>)}
          {direct && <label>Thư mục<input className="ln-input" value={cwd} onChange={e => setCwd(e.target.value)} placeholder={SCRATCH_CWD} /></label>}
          <small>{direct ? "Bỏ trống để mở trong Thư mục nháp." : "Có thể chọn nhiều dự án. Bỏ trống để đầu não tự đoán."}</small>
        </Menu>
        <label className="home-target">
          {activeAgent && <Mascot agent={activeAgent} status={head?.brain.status ?? "idle"} lead={!direct} size={20} />}
          {direct ? <select aria-label="Agent" value={agent} onChange={e => { setAgent(e.target.value); setAccount(""); resetOptions(); }}>
            {LAUNCHERS.map(a => <option key={a} value={a}>{agents[a].name}</option>)}
            {acpAgents.map(a => <option key={a.id} value={a.id} disabled={!a.installed}>{a.name} (ACP){!a.installed ? " - chưa cài" : ""}</option>)}
          </select> : <select aria-label="Đầu não" value={target} onChange={e => { setTarget(e.target.value); resetOptions(); }}>
            {heads.map(h => <option key={h.id} value={h.id}>{agents[h.brain.agent].name} - {h.title}</option>)}
            {target !== "new" && !target.startsWith("new:") && !head && <option disabled value={target}>Phiên đã đóng</option>}
            <option value="new">Nhạc trưởng mới - Tự chọn{pick ? " (" + agents[pick.agent].name + ")" : ""}</option>
            {(headOpts.length ? headOpts : LAUNCHERS.map(a => ({ agent: a, pick: null, reason: null }))).map(opt => (
              <option key={"new:" + opt.agent} value={"new:" + opt.agent} disabled={headOpts.length > 0 && !opt.pick}>
                Nhạc trưởng mới - {agents[opt.agent].name}{opt.reason ? " (" + opt.reason + ")" : ""}
              </option>
            ))}
          </select>}
        </label>
      </div>
      <form className="orca-entry" {...img.dropZone} onSubmit={e => { e.preventDefault(); void launch(); }}>
        <ImageStrip img={img} />
        {phone && <button type="button" className="home-destination" aria-label="Chọn đích giao việc"
          aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {activeAgent && <Mascot agent={activeAgent} status={head?.brain.status ?? "idle"} lead={!direct} size={20} />}
          <span className="truncate">{direct ? (customAcp ? customAcp.name : agents[agent as AgentId].name) : "Đầu não"}</span>
          <Glyph name={expanded ? "ChevronUp" : "ChevronDown"} />
        </button>}
        <textarea ref={input} rows={phone ? 1 : 2} aria-label="Mô tả việc" placeholder={phone ? "Giao việc..." : "Mô tả việc bạn muốn làm…"} value={text}
          {...composerKeys(setText, () => void launch())} />
        <div className="orca-controls">
          <AttachButton img={img} />
          <Menu label="Lệnh nhanh" icon={<Glyph name="Slash" />}>
            {activeAgent && slashCommandsFor(activeAgent).map(item => <button type="button" key={item.cmd} title={item.desc}
              onClick={e => { setText(item.cmd + " " + text); e.currentTarget.parentElement?.hidePopover(); input.current?.focus(); }}>{item.cmd}</button>)}
          </Menu>
          {head ? <Menu label="Quyền" icon={<><span>Quyền</span><Glyph name="ChevronDown" /></>}>
            <strong>Quyền của phiên đang mở</strong>
            <p>{dialog ? head.brain.mode === "default" ? "Hỏi trước" : head.brain.mode === "auto" ? "Tự động" : head.brain.mode : "Theo cài đặt trong Terminal"}</p>
          </Menu> :
            <select aria-label="Quyền" value={mode} onChange={e => setMode(e.target.value)}>
              <option value="auto">Quyền tự động</option><option value="default">Hỏi trước</option>
              {activeAgent === "claude" && <><option value="plan">Lập kế hoạch</option><option value="acceptEdits">Cho sửa tệp</option></>}
            </select>}
          {head && !dialog ? <Menu label="Model" icon={<><span>Model</span><Glyph name="ChevronDown" /></>}>
            <p>{head.brain.model || "Theo cài đặt trong Terminal"}</p>
            <button type="button" onClick={() => navigate(detailPath(head.brain.uid, "terminal"))}>Mở Terminal</button>
          </Menu> :
            <select aria-label="Model" value={model} onChange={e => setModel(e.target.value)}>
              <option value="">{dialog && !choices.length ? head.brain.model || "Model" : customAcp?.model || "Model"}</option>
              {(dialog ? choices : customAcp?.model ? [customAcp.model] : activeAgent && activeAgent !== "shell" ? models[activeAgent] : []).map(m => <option key={m}>{m}</option>)}
            </select>}
          <Menu label="Tuỳ chọn khác" icon={<Glyph name="Ellipsis" />}>
            {direct ? <>
              <label>Tài khoản<select value={account} onChange={e => setAccount(e.target.value)}>
                <option value="">Tự chọn</option>
                {!customAcp && loginsOf(quotas, agent as AgentId).map(q => <option key={q.accountId} disabled={!!blockOf(q)} value={q.accountId ?? DEFAULT_ACCOUNT}>{accountName(q)}</option>)}
              </select></label>
              <label>Tên phiên<input className="ln-input" onKeyDown={e => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
                  input.current?.focus();
                }
              }} value={title} onChange={e => setTitle(e.target.value)} /></label>
              <button type="button" onClick={() => setCwd("")}>Hỏi nhanh trong Thư mục nháp</button>
            </> : <p>{head ? "Thêm việc vào kế hoạch của " + head.title : selectedPick?.why ?? pick?.why ?? "Chưa chọn được tài khoản còn hạn mức."}</p>}
          </Menu>
          <div className="home-submit">
            <button type="submit" className="orca-send" disabled={!canStart}>{busy ? "Đang gửi…" : "Bắt đầu"}<Glyph name="ArrowUp" /></button>
          </div>
        </div>
      </form>
      {err && <p role="alert">{err} {retryTerminal && <button className="ln-btn" disabled={!canStart} onClick={() => void launch(true)}>Mở bằng Terminal</button>}</p>}
    </fieldset>
    <ImageViewerHost img={img} />
  </div>;
}
