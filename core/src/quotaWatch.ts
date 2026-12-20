// One core owns this journal. All read/modify/write operations and action reservations are
// synchronous, so neither another timer nor an HTTP scan can interleave a second dispatch.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { batonHome } from "./paths.ts";
import { classifyScreen, cleanLines, stripAnsi, emptyInputMarker, quotaNoticeLine } from "./screen.ts";
import { parseActivity } from "./prompt.ts";

export interface Incident {
  incidentId:string; sessionId:string; accountKey:string; agent:string;
  at_ms:number; resetsAt_ms:number; explicit:boolean;
  state:"waiting"|"resumed"|"notified"|"handedOff"|"gaveUp";
  resumes:number; reason:string; tail:string[];
  resumeAt?:number; transferAt?:number; retryAtReset?:boolean; resumePending?:boolean; briefAttempted?:boolean; briefDelivered?:boolean;
}
const file = () => path.join(batonHome(),"quota-incidents.json");
export function readIncidents(): Incident[] {
  try { return JSON.parse(readFileSync(file(),"utf8")); }
  catch (e) { if ((e as NodeJS.ErrnoException).code==="ENOENT") return []; throw e; }
}
function save(rows:Incident[]) {
  mkdirSync(batonHome(),{recursive:true});
  const tmp=file()+".tmp";
  writeFileSync(tmp,JSON.stringify(rows),{mode:0o600});
  renameSync(tmp,file());
}
export function observeIncident(sessionId:string, agent:string, accountKey:string, at_ms:number, reset:number|null, screen:string) {
  const rows=readIncidents();
  if (rows.some(i=>i.sessionId===sessionId && i.at_ms===at_ms && i.accountKey===accountKey)) return;
  const explicit=reset!==null && reset>at_ms;
  rows.push({incidentId:randomUUID(),sessionId,agent,accountKey,at_ms,explicit,resetsAt_ms:explicit?reset:at_ms+3600000,
    state:"waiting",reason:"Đã thấy thông báo hết hạn mức",resumes:0,tail:cleanLines(screen).slice(-8)});
  save(rows);
}
// A fast rejection can finish between two scans. Count only submitted resume prompts
// followed by a CLI quota notice, never a draft below the old notice.
export function quotaReplies(screen:string):number {
  let pending=false, replies=0;
  for (const line of stripAnsi(screen).split("\n")) {
    if (/^\s*[❯›>]\s+tiếp tục\s*$/u.test(line)) pending=true;
    else if (pending && quotaNoticeLine(line)) { replies++; pending=false; }
  }
  return replies;
}
export function safePrompt(screen:string):boolean {
  const st=classifyScreen(screen);
  if (st.busy || st.interactiveMenu || st.attention==="approval" || st.attention==="error" || parseActivity(screen,st).kind==="background") return false;
  return emptyInputMarker(screen) !== null;
}
export interface WatchActions {
  head:(i:Incident)=>boolean;
  current:(i:Incident)=>boolean;
  allowed:(i:Incident)=>boolean;
  ready:(i:Incident)=>boolean;
  resume:(i:Incident)=>boolean;
  notify:(i:Incident)=>void;
  destination:(i:Incident)=>string|null;
  transfer:(i:Incident)=>void;
  briefReady?:(i:Incident)=>boolean;
  brief?:(i:Incident)=>boolean;
}
const DAY=86400000;
export function processIncidents(actions:WatchActions, minutes:number, now=Date.now()) {
  const rows=readIncidents();
  for (const i of rows) {
    if (i.state==="handedOff" && i.transferAt!==undefined && !i.briefAttempted && !i.briefDelivered && actions.brief && actions.destination(i)===i.incidentId && actions.briefReady?.(i)) {
      i.briefAttempted=true;
      save(rows);
      actions.brief(i); // the authoritative copy is already in the destination mailbox

    }
    if (i.resumePending) {
      i.reason="Core đã dừng giữa lượt gửi, chưa xác nhận được kết quả";
      actions.notify(i);
      i.resumePending=false; i.state="gaveUp"; save(rows); continue;
    }
    const retry=i.state==="gaveUp" && i.retryAtReset && now>=i.resetsAt_ms;
    if (i.state!=="waiting" && !retry) continue;
    const destination=actions.destination(i);
    if (destination) {
      i.state="handedOff"; i.reason="Đã bàn giao sang "+destination; save(rows); continue;
    }
    const current=actions.current(i);
    const near=i.explicit && (retry || i.resetsAt_ms-i.at_ms<=minutes*60000);
    if (current && near && now<i.resetsAt_ms) continue;
    const quotaOK=current && near && actions.allowed(i);
    const underCap=rows.filter(r=>r.sessionId===i.sessionId && r.resumeAt!==undefined && r.resumeAt>now-DAY).length<3;
    if (quotaOK && underCap && !i.resumes && actions.ready(i)) {
      // Persist before the irreversible keystrokes. A crash here must never type twice.
      i.resumes++; i.resumeAt=now; i.resumePending=true; i.reason="Đã dành lượt tiếp tục"; save(rows);
      const sent=actions.resume(i);
      i.resumePending=false;
      if (sent) { i.state="resumed"; i.reason="Đã gửi tiếp tục"; save(rows); continue; }
      i.reason="Gửi tiếp tục thất bại";
    } else {
      i.reason=!current?"Phiên đã đổi trạng thái":!i.explicit?"Giờ hồi ước đoán":!near?"Chờ quá lâu":!quotaOK?"Chính sách tài khoản chặn":!underCap?"Đã đủ ba lượt tiếp tục":"CLI chưa sẵn sàng";
    }
    actions.notify(i);
    if (retry) { i.retryAtReset=false; save(rows); continue; }
    if (!current || !actions.head(i)) { i.state="notified"; save(rows); continue; }
    try {
      const recovery = i.transferAt !== undefined;
      if (!recovery) {
        if (rows.filter(r=>r.transferAt!==undefined && r.transferAt>now-DAY).length>=3) throw Error("Đã đủ ba lượt bàn giao trong 24 giờ");
        i.transferAt=now; save(rows);
      }
      // The destination uses incidentId as its UUID, including on crash recovery.
      actions.transfer(i); i.state="handedOff"; i.reason="Đã bàn giao sang "+i.incidentId;
    } catch (e) {
      i.state="gaveUp"; i.reason=String(e); i.retryAtReset=i.explicit && now<i.resetsAt_ms;
    }
    save(rows);
  }
}
