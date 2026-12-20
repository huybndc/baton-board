import { reportOwnerId } from "./reportOwner.ts";
// The conductor wired to this machine: tmux screens, check commands, a read-only reviewer job and
// the phone push; and the gate a session opened by another session has to pass.
import { appendFileSync, mkdirSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { agentPath, canReview, type Agent } from "./agents.ts";
import { allowedChecks, createConductor, evidenceProblem, parseAccept, parseVerdict, UNREAD_SCREEN, type Accept, type Conductor, type Item, type Reviewed } from "./conductor.ts";
import { isQuotaAnswer } from "./screen.ts";
import { getJob, startJob, stopJob } from "./jobs.ts";
import { batonHome } from "./paths.ts";
import { listPlans, type Plan } from "./plans.ts";
import { loadPolicy, pickLogin, readPolicyRaw } from "./policy.ts";
import { sessionReport } from "./report.ts";
import { readHierarchy } from "./sessions.ts";
import { chatApproval, chatScreen, readChatMeta, dialogSnapshot } from "./chatRoutes.ts";
import { headTransfers } from "./headHandoff.ts";
import { Mailbox } from "./mailbox.ts";
import * as tmux from "./tmux.ts";

const CHECK_TIMEOUT_MS = 20 * 60_000;
const TAIL = 2000;
/** An answer that only says the agent is out of quota: the next reviewer is asked, this one is not asked again. */

export function runCheck(command: string, cwd: string, timeoutMs = CHECK_TIMEOUT_MS, signal?: AbortSignal): Promise<{ ok: boolean; tail: string; seconds: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    // NODE_TEST_CONTEXT would make a nested `node --test` report to an outer runner and exit 0.
    const { NODE_TEST_CONTEXT: _n, ...env } = process.env;
    const child = spawn("bash", ["-c", command], { cwd, env: { ...env, PATH: agentPath() }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    const keep = (c: Buffer): void => void (out = (out + c.toString()).slice(-TAIL));
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const kill = (why: string): void => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // already gone
      }
      out += `\n${why}`;
    };
    const timer = setTimeout(() => kill("quá thời gian"), timeoutMs);
    const stop = (): void => kill("dừng: lượt kiểm quá trần");
    signal?.addEventListener("abort", stop, { once: true });
    const done = (ok: boolean, extra = ""): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      resolve({ ok, tail: `${out}${extra}`.slice(-TAIL), seconds: Math.round((Date.now() - started) / 1000) });
    };
    child.on("error", (e) => done(false, e.message));
    child.on("close", (code) => done(code === 0));
  });
}

const CHANGES_MAX = 40_000;

const git = (cwd: string, args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { timeout: 10_000, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).toString();

/** The session's commits as one patch, for a reviewer that has no shell (Copilot reads files only).
 *  A session without a Baton worktree has no commit list: its commits are those since it was opened. */
export function changesOf(item: Pick<Item, "cwd" | "commits" | "startHead" | "createdAt_ms">): string {
  let shas = item.commits.map((c) => c.split(" ")[0]).filter((s) => /^[0-9a-f]{7,64}$/.test(s));
  if (!shas.length && item.startHead !== undefined) {
    // no commit when it opened (a fresh repo): the commits made since then
    const range = item.startHead && /^[0-9a-f]{7,64}$/.test(item.startHead) ? [`${item.startHead}..HEAD`] : [`--since=${new Date(Math.floor(item.createdAt_ms / 1000) * 1000).toISOString()}`, "HEAD"];
    try {
      shas = git(item.cwd, ["rev-list", "--reverse", ...range]).split("\n").filter(Boolean);
    } catch {
      // the start commit is gone, or still no commit: no list
    }
  }
  if (!shas.length) return "Phiên chưa có commit nào.";
  let out: string;
  try {
    out = git(item.cwd, ["show", "--no-color", "--no-ext-diff", "--stat", "--patch", "--format=commit %H%n%s%n", ...shas]);
  } catch (e) {
    // past the buffer git was still read: keep what came, the cut below applies
    const got = (e as { stdout?: Buffer | string }).stdout;
    out = got ? got.toString() : "";
    if (!out) return `Không đọc được diff của ${shas.join(", ")}.`;
  }
  return out.length > CHANGES_MAX ? `${out.slice(0, CHANGES_MAX)}\n… (cắt bớt, còn ${out.length - CHANGES_MAX} ký tự; mở file để xem tiếp)` : out;
}

export const reviewPrompt = (item: Item, changes: () => string = () => changesOf(item)): string =>
  [
    "Bạn là người nghiệm thu độc lập. CHỈ ĐỌC: không sửa file, không commit, không computer use, không giả lập chuột phím, không chụp toàn màn hình.",
    `Việc: ${item.title}. Thư mục: ${item.cwd}.`,
    `Tiêu chí "Xong khi": ${item.accept.doneWhen.map((d, i) => `${i + 1}) ${d}`).join(" ")}`,
    item.accept.evidence.length ? `File bằng chứng (phải mở ra xem, kể cả ảnh, và nêu rõ tên từng file đã kiểm trong trường evidence của criteria): ${item.accept.evidence.join(", ")}.` : `Thay đổi của phiên (git show các commit của nó, đọc thêm file khi cần):\n${changes()}`,
    "Không tin lời người làm. Không tự kiểm được thì pass=false và ghi vào notVerified.",
    'Chỉ trả một JSON: {"pass":true,"criteria":[{"item":"…","pass":true,"evidence":"thấy gì"}],"notVerified":["…"]}, mỗi tiêu chí một dòng criteria; item phải chép nguyên văn tiêu chí, không thêm số thứ tự. Dùng true/false hợp lệ trong JSON, không dùng bool.',
  ].join("\n");

/** Retry a malformed answer once, never retry a genuine rejection into a pass. */
export async function reviewAnswer(prompt: string, doneWhen: string[], ask: (prompt: string) => Promise<string>, log: (raw: string) => void): Promise<Reviewed> {
  let verdict: Reviewed = { error: "chưa có câu trả lời" };
  for (let attempt = 0; attempt < 2; attempt++) {
    const raw = await ask(attempt === 0 ? prompt : `${prompt}\nLượt trước không đọc được kết luận: ${"error" in verdict ? verdict.error : ""}. Hãy kiểm và trả lại đúng một JSON hợp lệ, đủ mọi tiêu chí: ${JSON.stringify(doneWhen)}. Không trả kế hoạch hay lời dẫn.`);
    log(raw);
    verdict = parseVerdict(raw, doneWhen);
    if (!("error" in verdict)) return verdict;
  }
  return verdict;
}

/** Reviewers in the policy's roleOrder.review, excluding Codex and the worker. */
export function reviewOrder(order: readonly Agent[], worker: string): Agent[] {
  return order.filter(agent => canReview(agent, worker));
}

/** Ask each reviewer once in order. A failed job or an out-of-quota answer moves to the next agent
 *  without a retry of that agent in this round; only an unreadable answer is asked again once. */
export async function reviewInOrder(order: readonly Agent[], doneWhen: string[], prompt: string, pick: (agent: Agent) => { ok: true } | { ok: false; error: string }, ask: (agent: Agent, prompt: string) => Promise<string>): Promise<Reviewed> {
  const unavailable = "Không còn agent độc lập nào đủ hạn mức để nghiệm thu.";
  let why = unavailable;
  for (const agent of order) {
    if (!canReview(agent)) continue;
    const picked = pick(agent);
    if (!picked.ok) { why = `${unavailable} ${picked.error}`; continue; }
    try {
      const verdict = await reviewAnswer(prompt, doneWhen, async (p) => {
        const raw = await ask(agent, p);
        if (isQuotaAnswer(raw)) throw new Error(`${agent} hết quota: ${raw.trim().slice(0, 200)}`);
        return raw;
      }, () => {});
      if (!("error" in verdict)) return verdict;
      why = verdict.error;
    } catch (e) { why = e instanceof Error ? e.message : String(e); }
  }
  return { error: why };
}

/** Only an independent reviewer may judge the worker. Print jobs are not TUI screens. */
async function review(item: Item, signal?: AbortSignal): Promise<Reviewed> {
  const logins = new Map<Agent, Exclude<ReturnType<typeof pickLogin>, { ok: false }>["login"]>();
  return reviewInOrder(reviewOrder(loadPolicy().roleOrder.review, item.agent), item.accept.doneWhen, reviewPrompt(item), (agent) => {
    const picked = pickLogin(agent, null);
    if (!picked.ok) return { ok: false, error: picked.error };
    logins.set(agent, picked.login);
    return { ok: true };
  }, async (agent, prompt) => {
    if (signal?.aborted) throw new Error("lượt kiểm đã dừng");
    const started = startJob(agent, item.cwd, prompt, logins.get(agent), true);
    if (!started.ok) throw new Error(started.error);
    const stop = (): void => stopJob(started.job.id);
    signal?.addEventListener("abort", stop, { once: true });
    try {
      for (;;) {
        if (signal?.aborted) throw new Error("lượt kiểm đã dừng");
        const job = getJob(started.job.id);
        if (job && job.status !== "running") {
          const dir = path.join(batonHome(), "conductor");
          mkdirSync(dir, { recursive: true });
          appendFileSync(path.join(dir, "review-answers.jsonl"), JSON.stringify({ sessionId: item.sessionId, round: item.round, agent, jobId: job.id, status: job.status, answer: job.result, error: job.error, at: Date.now() }) + "\n");
          if (job.status === "done") return job.result ?? "";
          throw new Error(job.error ?? "việc chấm bị lỗi");
        }
        await new Promise(r => setTimeout(r, 3000));
      }
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  });
}

/** HEAD commit of a work folder. */
function headSha(cwd: string): string | null {
  try {
    const sha = execFileSync("git", ["-C", cwd, "rev-parse", "HEAD"], { timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** null only for a session that is gone; a live pane that could not be captured is UNREAD_SCREEN. */
function screenOf(id: string): string | null {
  const now = chatScreen(id) ?? tmux.capture(id, { maxAgeMs: 0 });
  if (now !== null) return now;
  return tmux.hasSession(id) ? UNREAD_SCREEN : null;
}

const planOf = (head: string): Plan | null => listPlans().find((p): p is { id: string; plan: Plan } => p.id === head && "plan" in p)?.plan ?? null;

/** Resolve explicit handoffs only, never traverse opener ancestry. Reject corrupt cycles. */
export function decisionDestination(id: string, transfers = headTransfers()): string | undefined {
  const seen = new Set<string>();
  while (transfers[id]) {
    if (seen.has(id)) return undefined;
    seen.add(id);
    id = transfers[id].to;
  }
  return id;
}

export function hostConductor(send: (id: string, text: string) => Promise<void>, onReport?: (head: string, passed: boolean) => void): Conductor {
  return createConductor({
    dir: batonHome(),
    screen: screenOf,
    send,
    reportDestination: head => reportOwnerId(head, readHierarchy(), headTransfers()),
    destination: decisionDestination,
    parent: (id) => readHierarchy()[id]?.openedBy?.sessionId,
    mail: (id, text) => {
      const mailbox = new Mailbox();
      try { mailbox.append(id, "huy", text); } finally { mailbox.close(); }
    },
    runCheck: (command, cwd, signal) => runCheck(command, cwd, CHECK_TIMEOUT_MS, signal),
    review,
    headSha,
    facts: (id) => {
      const r = sessionReport(id);
      return { commits: r?.commitsAhead.map((c) => `${c.sha.slice(0, 7)} ${c.subject}`) ?? [], dirty: r?.dirty ?? [], final: r?.final ?? "" };
    },
    dialogComplete: id => {
      const meta = readChatMeta(id);
      return meta ? dialogSnapshot(meta).row.turnComplete : undefined;
    },
    chatApproval,
    onReport,
    plan: planOf,
    now: Date.now,
    autoAcceptPassed: true,
  });
}

/** The folder name Huy lists checks under: the repo, without a worktree's `.worktrees/<task>` tail. */
const repoName = (cwd: string): string => {
  const parts = cwd.split("/").filter(Boolean);
  const wt = parts.findIndex((p) => p.endsWith(".worktrees"));
  return wt >= 0 ? parts[wt].slice(0, -".worktrees".length) : path.basename(cwd);
};

export type Gate = null | { ok: false; status: number; error: string } | { ok: true; head: string; taskId: string | null; accept: Accept; commands: Record<string, string> };

/** A session opened by a Baton session must say how it will be judged. null: not a child of one
 *  (Huy, or a head outside Baton that sent no acceptance). */
/** evidenceCwd: the folder the work will happen in (a worktree not made yet); checks are read from cwd. */
export function gate(headId: string | undefined, body: Record<string, unknown>, cwd: string, scope = true, evidenceCwd = cwd): Gate {
  if (!headId) return null;
  const inside = headId in readHierarchy();
  const taskId = typeof body.taskId === "string" && body.taskId.length <= 60 ? body.taskId : null;
  const planned = taskId ? planOf(headId)?.waves.flatMap((w) => w.tasks).find((t) => t.id === taskId)?.accept : undefined;
  const raw: unknown = body.accept ?? planned;
  if (raw === undefined || raw === null) {
    if (!inside) return null;
    return { ok: false, status: 409, error: 'phiên con cần tiêu chí nghiệm thu: gửi accept:{doneWhen:[…], check:["test"], evidence:[…], review:false}, hoặc taskId trỏ tới việc có accept trong kế hoạch (docs/DIEU-PHOI.md)' };
  }
  const accept = parseAccept(raw);
  if (typeof accept === "string") return { ok: false, status: 400, error: accept };
  const weak = accept.evidence.map((f) => evidenceProblem(f, evidenceCwd, os.homedir(), scope)).filter((x): x is string => x !== null);
  if (weak.length) return { ok: false, status: 400, error: `${weak.join("; ")} (docs/DIEU-PHOI.md)` };
  const allowed = allowedChecks(cwd, repoName(cwd), readPolicyRaw());
  const unknown = accept.check.filter((n) => !Object.hasOwn(allowed, n));
  if (unknown.length) return { ok: false, status: 400, error: `lệnh kiểm không được phép: ${unknown.join(", ")}. Được dùng ở đây: ${Object.keys(allowed).join(", ") || "không có (dùng evidence/review, hoặc Huy thêm conductor.checks trong baton-policy.json)"}` };
  return { ok: true, head: headId, taskId, accept, commands: Object.fromEntries(accept.check.map((n) => [n, allowed[n]])) };
}
