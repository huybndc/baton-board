// Explicit transfer is the only agent path that may replace an existing signature.
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { batonHome, sessionsFile } from './paths.ts';
import { readHierarchy, readMeta, writeMeta, levelOf, type OpenedBy } from './sessions.ts';
import { listPlans, plansDir, retirePlan, writePlan } from './plans.ts';
import type { Mailbox } from './mailbox.ts';
import type { Conductor } from './conductor.ts';
import { readChatMeta } from './chatRoutes.ts';
import * as tmux from './tmux.ts';

const journalFile = () => path.join(batonHome(), 'head-handoff.pending.json');
type Journal = {from:string; to:string; files:[string,string|null][]};
function restoreFiles(journal: Journal) {
  const root = path.resolve(batonHome()) + path.sep;
  for (const [file, content] of journal.files) {
    if (!path.resolve(file).startsWith(root)) throw new Error('Invalid handoff journal path');
    if (content !== null) { mkdirSync(path.dirname(file), {recursive:true}); writeFileSync(file, Buffer.from(content,'base64')); }
    else rmSync(file,{force:true});
  }
}
/** Runs before loading conductor boards after restart. SQL commit decides whether files roll back. */
export function recoverHandoff(mailbox: Mailbox) {
  if (!existsSync(journalFile())) return;
  const journal: Journal = JSON.parse(readFileSync(journalFile(),'utf8'));
  if (mailbox.transferredTo(journal.from) !== journal.to) restoreFiles(journal);
  rmSync(journalFile());
}
const transfersFile = () => path.join(batonHome(), 'head-transfers.json');
export function headTransfers(): Record<string, { to: string; at: number }> {
  if (!existsSync(transfersFile())) return {};
  return JSON.parse(readFileSync(transfersFile(), 'utf8'));
}
export class HandoffError extends Error {
  status: number;
  constructor(status: number, message: string) { super(`${status}: ${message}`); this.status = status; }
}
export function checkHandoff(from: string, signed: OpenedBy, byBoard: boolean) {
  if (!byBoard && signed.sessionId !== from) throw new HandoffError(403, 'Chỉ nhạc trưởng hiện tại được bàn giao chính mình');
  if (headTransfers()[from]) throw new HandoffError(409, 'Phiên đã bàn giao');
  const graph = readHierarchy();
  if (graph[from] && graph[from].role !== 'head' && graph[from].openedBy?.sessionId && graph[graph[from].openedBy!.sessionId!])
    throw new HandoffError(409, 'Phiên này là phiên con, không phải nhạc trưởng');
}
function descendants(head: string, graph: ReturnType<typeof readHierarchy>): Set<string> {
  const members = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const [id,m] of Object.entries(graph)) {
      const parent = m.openedBy?.sessionId;
      if (id !== head && m.role !== 'head' && parent && (parent === head || members.has(parent)) && !members.has(id)) {
        members.add(id); grew = true;
      }
    }
  }
  return members;
}
export function handoffBrief(from: string, mailbox: Mailbox, conductor: Conductor): string {
  const graph = readHierarchy();
  const members = descendants(from, graph);
  const live = new Set(tmux.listSessions().map(s => s.id));
  const terminals = readMeta();
  const children = [...members].map(id => {
    const chat = readChatMeta(id);
    const m = terminals[id] ?? chat;
    return {id, agent:m?.agent, cwd:m?.cwd, title:m?.title, kind:chat ? 'chat':'terminal', live:chat ? !chat.closed : live.has(id), parent:graph[id]?.openedBy?.sessionId};
  });
  return [
    `Bàn giao nhạc trưởng từ ${from}. Bạn là đầu não mới (role head). Dùng BATON_SESSION_ID của chính bạn để ký phiên con và đọc kế hoạch, nghiệm thu, hộp thư.`,
    'Đọc HANDOFF.md và docs/DIEU-PHOI.md. Tiếp tục việc dở theo tiêu chí đã có; không mở lại phiên con đang chạy.',
    `Phiên con (ID và metadata): ${JSON.stringify(children)}`,
    `Kế hoạch và việc chưa xong: ${JSON.stringify(listPlans().find(p => p.id === from) ?? null)}`,
    `Nghiệm thu: ${JSON.stringify(conductor.list().find(b => b.head === from)?.items ? Object.values(conductor.list().find(b => b.head === from)!.items).map(i => ({sessionId:i.sessionId,title:i.title,status:i.status,round:i.round,accept:i.accept,note:i.note})) : null)}`,
    `Tin chưa đọc (chưa đánh dấu đã nhận): ${JSON.stringify(mailbox.messages(from).filter(m => m.deliveredAt === null))}`,
  ].join('\n\n');
}
export function handoffHead(from: string, to: string, signed: OpenedBy, byBoard: boolean, mailbox: Mailbox, conductor: Conductor, note = "", keepBriefInMailbox = false) {
  checkHandoff(from, signed, byBoard);
  const all = readMeta();
  const target = all[to] ?? readChatMeta(to);
  if (to === from || !target || target.handedOffTo || headTransfers()[to])
    throw new HandoffError(409, 'Đích phải là một phiên khác chưa bàn giao');
  // An agent may only use a head it opened itself. Huy may explicitly select any head.
  if (!byBoard && target.openedBy?.sessionId !== from) throw new HandoffError(403, 'Không được chiếm phiên của nhạc trưởng khác');
  if (!conductor.canHandoff(from, to)) throw new HandoffError(409, 'Nghiệm thu đang chạy hoặc đích đã có đợt việc; thử lại sau');
  const plans = listPlans();
  if (plans.some(p => p.id === to)) throw new HandoffError(409, 'Đích đã có kế hoạch');
  const plan = plans.find(p => p.id === from);
  if (plan && 'error' in plan) throw new HandoffError(409, 'Kế hoạch nguồn không đọc được');
  const brief = handoffBrief(from, mailbox, conductor) + (note ? `\n\nGhi chú từ phiên cũ: ${note}` : "");
  const briefPath = path.join(batonHome(), "handoffs", `${to}.md`);
  const graph = readHierarchy();
  const changed: string[] = [];
  const affected = new Set([...descendants(from,graph), ...descendants(to,graph)]);
  // Snapshot all affected files for synchronous failure rollback. No await during commit.
  const snapshots = new Map<string, Buffer | null>();
  const remember = (file: string) => { if (!snapshots.has(file)) snapshots.set(file, existsSync(file) ? readFileSync(file) : null); };
  const put = (file: string, value: unknown) => { mkdirSync(path.dirname(file), {recursive:true}); writeFileSync(file, JSON.stringify(value)); };
  remember(sessionsFile());
  remember(transfersFile());
  remember(briefPath);
  for (const [id,m] of Object.entries(graph)) if (!all[id] && (id===from || id===to || affected.has(id))) remember(path.join(batonHome(),'chat',`${id}.meta.json`));
  for (const file of [path.join(plansDir(),`${to}.json`), path.join(plansDir(),`${from}.json`), path.join(plansDir(),'done',`${from}.json`),path.join(batonHome(),'conductor',`${from}.json`),path.join(batonHome(),'conductor',`${to}.json`)]) remember(file);
  const journal: Journal = {from,to,files:[...snapshots].map(([file,data])=>[file,data?.toString('base64') ?? null])};
  mkdirSync(batonHome(),{recursive:true});
  writeFileSync(journalFile(),JSON.stringify(journal));
  let restoreBoard = () => {};
  try {
    graph[to] = {...graph[to], role:'head', level:1};
    if (all[to]) all[to] = {...all[to], role:'head', level:1};
    else put(path.join(batonHome(),'chat',`${to}.meta.json`), {...target,role:'head',level:1});
    for (const [id, m] of Object.entries(graph)) {
      if (id === to) continue;
      const child = m.role !== 'head' && m.openedBy?.sessionId === from;
      if (!child && id !== from) continue;
      const patch = child ? { originalOpenedBy: m.originalOpenedBy ?? m.openedBy, openedBy: {agent: target.agent ?? "claude", sessionId: to, name: `${target.agent} - phiên "điều phối"`}, level:2 } : {handedOffTo:to};
      graph[id] = {...graph[id], ...patch};
      if (all[id]) all[id] = {...all[id], ...patch};
      else { const meta = readChatMeta(id); if (meta) put(path.join(batonHome(),'chat',`${id}.meta.json`), {...meta,...patch}); }
      if (child) changed.push(id);
    }
    // Promoting an existing child also brings its descendants up a level.
    for (const id of affected) if (id !== to) graph[id].level = undefined;
    for (const id of affected) {
      if (id === to) continue;
      const level = levelOf(graph[id].openedBy,graph);
      if (all[id]) all[id].level = level;
      else { const meta = readChatMeta(id); if (meta) put(path.join(batonHome(),'chat',`${id}.meta.json`),{...meta,level}); }
    }
    writeMeta(all);
    if (plan && 'plan' in plan) {
      const r=writePlan(to,plan.plan); if (!r.ok) throw new Error(r.error);
      retirePlan(from);
    }
    mkdirSync(path.dirname(briefPath),{recursive:true});
    writeFileSync(briefPath,brief);
    put(transfersFile(), {...headTransfers(),[from]:{to,at:Date.now()}});
    // SQLite transfer is atomic, resets old leases, preserves all message ids and delivery status.
    restoreBoard = conductor.handoff(from,to);
    mailbox.handoff(from,to,keepBriefInMailbox ? "Đọc brief bàn giao tại "+briefPath+" rồi tiếp tục điều phối." : undefined);
  } catch (e) {
    restoreBoard();
    restoreFiles(journal);
    rmSync(journalFile(),{force:true});
    throw e;
  }
  // Commit succeeded; a leftover journal is safe and will be discarded on restart.
  try { rmSync(journalFile(),{force:true}); } catch { /* committed */ }
  return {ok:true, sessionId:to, previousHead:from, sessionIds:changed, brief, briefPath};
}
