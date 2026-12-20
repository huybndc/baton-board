import { captureTurn } from "./checkpoints.ts";
import { batonHome } from "./paths.ts";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { recoveryAllowed, replacement } from "./recovery.ts";
import { activeQuotaHit } from "./quotaHits.ts";
import { classifyScreen } from "./screen.ts";
import { DEFAULT_ACCOUNT, loginEnv } from "./accounts.ts";
import { agentArgv, isAgent, resolveBin } from "./agents.ts";
import type { Conductor } from "./conductor.ts";
import { handoffHead } from "./headHandoff.ts";
import type { Mailbox } from "./mailbox.ts";
import { autoPick, findLogin, loadPolicy } from "./policy.ts";
import { closeHandoffTarget, readChatMeta, sendChatLine, startNewSession, chatScreen } from "./chatRoutes.ts";
import { activeRows, gitRaw, readMeta, writeMeta, type Meta } from "./sessions.ts";
import * as tmux from "./tmux.ts";
import { processIncidents, safePrompt, type Incident } from "./quotaWatch.ts";

function notice(i:Incident,m:Meta|undefined) {
  let commits="";
  if (m?.worktree) {
    const range=m.worktree.base ? [m.worktree.base+"..HEAD"] : ["--since=@"+Math.floor(m.createdAt_ms/1000),"HEAD"];
    try { commits=gitRaw(m.worktree.path,["log","--format=%h %s",...range]).trim(); }
    catch { commits="Không đọc được lịch sử git"; }
  }
  return [`${m?.title || path.basename(m?.cwd ?? "") || i.agent} (${i.sessionId.slice(0,8)}) hết hạn mức - ${i.accountKey}`,
    `Giờ hồi ${new Date(i.resetsAt_ms).toISOString()}${i.explicit?"":" (ước đoán)"}`,i.reason,
    (m?.prompt ?? "").slice(0,300),commits,...i.tail].filter(Boolean).join("\n");
}

/** Pin both checks and keys to the same live pane. An unrecognised foreground process
 * (including a shell that retained the session's agent environment) cannot receive input. */
function inputPane(i:Pick<Incident,"agent"|"sessionId">):string|null {
  if (tmux.sessionAgent(i.sessionId)!==i.agent) return null;
  const info=tmux.tmux(["display-message","-p","-t","="+tmux.sessionName(i.sessionId)+":","#{pane_id} #{pane_dead} #{pane_current_command}"]);
  const [pane,dead,command]=info.out.trim().split(" ");
  if (!info.ok || !/^%\d+$/.test(pane) || dead!=="0" || command!==(i.agent==="antigravity"?"agy":i.agent)) return null;
  const screen=tmux.tmux(["capture-pane","-p","-e","-J","-t",pane]);
  return screen.ok && safePrompt(screen.out) ? pane : null;
}

/** Only replace a confirmed stopped CLI on a new submitted message. Never
 * restart on a poll, a raw key, a draft, an approval or a historical notice. */
export function retryTerminal(id: string, text: string): "sent" | "blocked" | null {
  const all = readMeta(), m = all[id];
  if (!m || !isAgent(m.agent) || m.ended) return null;
  const key = m.accountId ? m.agent + ":" + m.accountId : m.agent;
  // A message can arrive before the 10s watcher has observed the stop.
  if (!m.quotaStopped) {
    const screen = tmux.capture(id, {ansi:true, maxAgeMs:0});
    if (!screen || classifyScreen(screen).attention !== "quota") return null;
    activeRows();
    return readMeta()[id]?.quotaStopped ? retryTerminal(id,text) : "blocked";
  }
  if (!activeQuotaHit(key)) {
    const policy = loadPolicy(), login = findLogin(policy,m.agent,m.accountId ?? null);
    return login && recoveryAllowed(login,policy,new Date()) ? null : "blocked";
  }
  if (!m.launch || m.dialog || m.handedOffTo || m.role === "head") return "blocked";
  const next = replacement(m.agent,m.accountId ?? null,m.role === "review" || m.launch.mcp !== null);
  if (!next) return "blocked";
  const launch = next.agent === m.agent ? m.launch : {model:null, effort:null, mcp:null};
  const prompt = m.prompt ? "Previous request (context only): " + m.prompt + "\nNew request: " + text : text;
  const argv = agentArgv(next.agent, randomUUID(), prompt, launch.mcp, next, launch.model, launch.effort);
  const bin = resolveBin(argv[0]);
  const pane = inputPane({agent:m.agent,sessionId:id});
  if (!pane || !bin) return "blocked";
  const screen = tmux.tmux(["capture-pane","-p","-e","-J","-t",pane]);
  if (!screen.ok || !safePrompt(screen.out) || classifyScreen(screen.out).attention !== "quota") return "blocked";

  // respawn-pane retains the Baton id and pane-died hook. Remove the old
  // session's login variables before launching, including on a return to default.
  const session = tmux.sessionName(id);
  const variables = { ...loginEnv(next), MULMOTERMINAL_SESSION_AGENT:next.agent };
  const previous = findLogin(loadPolicy(),m.agent,m.accountId ?? null);
  if (!previous || previous.home !== (m.home ?? null)) return "blocked";
  const unset = Object.keys(loginEnv(previous)).filter(k => !(k in variables));
  const env = Object.entries(variables).flatMap(([k,v]) => ["-e", k+"="+v]);
  // tmux treats even an argv suffix as a command separator. Quote the final
  // semicolon for tmux itself (no shell processes the prompt).
  const args = argv.slice(1).map(arg => arg.replace(/;$/, "\\;"));
  captureTurn(m.cwd, id);
  tmux.setTerminalNotice(id);
  const result = tmux.tmux(["respawn-pane","-k","-t",pane,"-c",m.cwd,...env,"--",
    "env",...unset.flatMap(k=>["-u",k]),bin,...args,
    ...unset.flatMap(k=>[";","set-environment","-u","-t",session,k]),
    ...Object.entries(variables).flatMap(([k,v])=>[";","set-environment","-t",session,k,v]),
    ";","set-option","-t",session,"@baton_agent",next.agent]);
  if (!result.ok) return "blocked";
  all[id] = {...m, launch, prompt:text, agent:next.agent, accountId:next.accountId, home:next.home,
    quotaStopped:undefined, quotaWatch:undefined, idleSince_ms:undefined};
  writeMeta(all);
  tmux.clearCache();
  return "sent";
}

export function watchQuota(mailbox:Mailbox, conductor:Conductor) {
  const rows = activeRows();
  const meta=readMeta(), policy=loadPolicy();
  processIncidents({
    head:i=>meta[i.sessionId]?.role==="head",
    current:i=>meta[i.sessionId]?.quotaWatch?.at_ms===i.at_ms && !meta[i.sessionId].ended,
    destination:i=>mailbox.transferredTo(i.sessionId),
    allowed:i=>{
      const m=meta[i.sessionId];
      if (!isAgent(i.agent) || m?.agent!==i.agent) return false;
      const login=findLogin(policy,i.agent,m.accountId ?? null);
      return login?.key===i.accountKey && recoveryAllowed(login,policy,new Date());
    },
    ready:i=>!!inputPane(i),
    resume:i=>{
      const pane=inputPane(i);
      if (!pane) return false;
      captureTurn(meta[i.sessionId].cwd, i.sessionId);
      tmux.setTerminalNotice(i.sessionId);
      return tmux.tmux(["send-keys","-t",pane,"-l","--","tiếp tục",";","send-keys","-t",pane,"Enter"]).ok;
    },
    notify:i=>{
      const m=meta[i.sessionId], parent=m?.openedBy?.sessionId;
      if (parent) mailbox.quotaNotice(i.incidentId,parent,notice(i,m));
    },
    transfer:i=>{
      const m=meta[i.sessionId], to=i.incidentId;
      const signed={agent:m.agent,sessionId:i.sessionId};
      const chat=readChatMeta(to);
      const existing=chat ?? readMeta()[to];
      if (existing && existing.openedBy?.sessionId!==i.sessionId) throw Error("Sai chủ phiên đích");
      if (chat) {
        if (chat.closed || chat.handedOffTo || tmux.hasSession(to)) throw Error("Phiên đích không còn sẵn sàng");
      } else if (!tmux.hasSession(to)) {
        // A reserved terminal from before C3 must not become a second record under the same UUID.
        const kind = existing ? "terminal" : "dialog";
        const now = new Date();
        const eligible = loadPolicy();
        for (const group of Object.values(eligible.logins)) {
          for (const login of group) {
            if (login.key === i.accountKey || !recoveryAllowed(login, eligible, now)) eligible.rules[login.key].standby = true;
          }
        }
        const pick=autoPick("head", {policy:eligible, now, dialog:kind==="dialog"});
        if (!pick.ok) throw Error(pick.error);
        const opened=startNewSession({handoffIncidentId:to,agent:pick.agent,account:pick.login.accountId ?? DEFAULT_ACCOUNT,
          cwd:m.cwd,role:"head",title:"Baton - Điều phối",worktree:null,prompt:"",run:false,openedBy:signed,
          autoPick:{role:"head",agent:pick.agent,key:pick.key,reason:pick.reason,considered:pick.considered}}, kind);
        if (!opened.ok) throw Error(opened.error);
      } else if (!existing || !tmux.runningPane(to) || tmux.sessionAgent(to)!==existing.agent) throw Error("Phiên đích không còn sẵn sàng");
      try { handoffHead(i.sessionId,to,signed,false,mailbox,conductor,"",true); }
      catch (e) { closeHandoffTarget(to); throw e; }
    },
    briefReady:i=>{
      const chat=readChatMeta(i.incidentId);
      if (chat) return !chat.handedOffTo && chatScreen(i.incidentId)==="";
      const target=meta[i.incidentId];
      return !!target && !target.handedOffTo && !!inputPane({sessionId:i.incidentId,agent:target.agent});
    },
    brief:i=>{
      const text="Đọc brief bàn giao tại "+path.join(batonHome(),"handoffs",i.incidentId+".md")+" rồi tiếp tục điều phối.";
      if (readChatMeta(i.incidentId)) {
        try { sendChatLine(i.incidentId,text); return true; }
        catch { return false; } // the mailbox keeps the brief
      }
      const target=meta[i.incidentId];
      if (!target || target.handedOffTo) return false;
      const pane=inputPane({sessionId:i.incidentId,agent:target.agent});
      if (!pane) return false;
      captureTurn(target.cwd, i.incidentId);
      tmux.setTerminalNotice(i.incidentId);
      return tmux.tmux(["send-keys","-t",pane,"-l","--",text,";","send-keys","-t",pane,"Enter"]).ok;
    },
  },policy.resumeWithinMin);
  return { rows, policy };
}
