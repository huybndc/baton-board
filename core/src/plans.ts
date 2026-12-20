// An orchestrator's plan, one file per orchestrator session (docs/DIEU-PHOI.md). It holds intent
// only: what it means to open, what waits on what, what it asks Huy. Whether a task is running comes
// from the real sessions, never from this file.
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseAccept, type Accept } from "./conductor.ts";
import { batonHome } from "./paths.ts";

export const MAX_PLAN_BYTES = 64 * 1024;
export const plansDir = (): string => path.join(batonHome(), "plans");

export interface Decision {
  id: string;
  question: string;
  suggest: string;
  answer: string | null;
  /** the block (one job, run by a level-2 lead) the question belongs to; absent: the whole plan */
  block?: string;
}
export interface PlanTask {
  id: string;
  title: string;
  role: string;
  sessionId: string | null;
  waitsFor: string[];
  done: boolean;
  /** the block (one job, run by a level-2 lead) the task belongs to; at most 4 blocks show */
  block?: string;
  /** how core judges the task (see conductor.ts) */
  accept?: Accept;
}
export interface Wave {
  name: string;
  tasks: PlanTask[];
}
export interface Plan {
  title: string;
  updatedAt: string;
  note: string;
  decisions: Decision[];
  waves: Wave[];
}
export type PlanRow = { id: string; plan: Plan } | { id: string; error: string };

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_RE = new RegExp(`^${UUID}$`, "i");
const FILE_RE = new RegExp(`^(${UUID})\\.json$`, "i");

class Shape extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const record = (v: unknown, at: string): Record<string, unknown> => {
  if (!isRecord(v)) throw new Shape(`${at} must be an object`);
  return v;
};
/** A string of at most `max` characters; `required`: not empty. Absent and optional: "". */
const text = (v: unknown, at: string, max: number, required = false): string => {
  if (v === undefined && !required) return "";
  if (typeof v !== "string" || v.length > max || (required && !v.trim())) throw new Shape(`${at} must be a ${required ? "non-empty " : ""}string of at most ${max} characters`);
  return v;
};
const list = (v: unknown, at: string, max: number): unknown[] => {
  if (!Array.isArray(v) || v.length > max) throw new Shape(`${at} must be a list of at most ${max}`);
  return v;
};

const blockOf = (o: Record<string, unknown>, at: string): { block?: string } => (o.block === undefined || o.block === null ? {} : { block: text(o.block, `${at}.block`, 60, true) });

function decision(raw: unknown, at: string): Decision {
  const o = record(raw, at);
  return {
    id: text(o.id, `${at}.id`, 60, true),
    question: text(o.question, `${at}.question`, 500, true),
    suggest: text(o.suggest, `${at}.suggest`, 500),
    answer: o.answer === undefined || o.answer === null ? null : text(o.answer, `${at}.answer`, 500),
    ...blockOf(o, at),
  };
}

function acceptOf(o: Record<string, unknown>, at: string): { accept?: Accept } {
  if (o.accept === undefined || o.accept === null) return {};
  const a = parseAccept(o.accept);
  if (typeof a === "string") throw new Shape(`${at}.accept: ${a}`);
  return { accept: a };
}

function task(raw: unknown, at: string): PlanTask {
  const o = record(raw, at);
  const sessionId = o.sessionId ?? null;
  if (sessionId !== null && (typeof sessionId !== "string" || !UUID_RE.test(sessionId))) throw new Shape(`${at}.sessionId must be a session id or null`);
  if (o.done !== undefined && typeof o.done !== "boolean") throw new Shape(`${at}.done must be true or false`);
  return {
    id: text(o.id, `${at}.id`, 60, true),
    title: text(o.title, `${at}.title`, 200, true),
    role: text(o.role, `${at}.role`, 60),
    sessionId,
    waitsFor: list(o.waitsFor ?? [], `${at}.waitsFor`, 20).map((v, i) => text(v, `${at}.waitsFor[${i}]`, 60, true)),
    done: o.done === true,
    ...blockOf(o, at),
    ...acceptOf(o, at),
  };
}

/** The plan a value holds, with only the known fields; else why not. */
export function parsePlan(raw: unknown): { ok: true; plan: Plan } | { ok: false; error: string } {
  try {
    const o = record(raw, "the plan");
    const plan: Plan = {
      title: text(o.title, "title", 200, true),
      updatedAt: text(o.updatedAt, "updatedAt", 40),
      note: text(o.note, "note", 1000),
      decisions: list(o.decisions ?? [], "decisions", 50).map((d, i) => decision(d, `decisions[${i}]`)),
      waves: list(o.waves, "waves", 20).map((w, i) => {
        const wave = record(w, `waves[${i}]`);
        return { name: text(wave.name, `waves[${i}].name`, 60, true), tasks: list(wave.tasks, `waves[${i}].tasks`, 50).map((t, j) => task(t, `waves[${i}].tasks[${j}]`)) };
      }),
    };
    return { ok: true, plan };
  } catch (e) {
    if (e instanceof Shape) return { ok: false, error: e.message };
    throw e;
  }
}

function readPlan(file: string): { plan: Plan } | { error: string } {
  try {
    if (statSync(file).size > MAX_PLAN_BYTES) return { error: "larger than 64 KB" };
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    const r = parsePlan(raw);
    return r.ok ? { plan: r.plan } : { error: r.error };
  } catch (e) {
    return { error: e instanceof SyntaxError ? "not valid JSON" : "cannot be read" };
  }
}

/** Every plan file; a bad one becomes an error row and leaves the others readable. */
export function listPlans(dir = plansDir()): PlanRow[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.sort().flatMap((name) => {
    const m = FILE_RE.exec(name);
    return m ? [{ id: m[1], ...readPlan(path.join(dir, name)) } as PlanRow] : [];
  });
}

/** Write a whole plan at once, so a reader never sees half of it. `id` is already checked. */
export function writePlan(id: string, plan: Plan, dir = plansDir()): { ok: true } | { ok: false; error: string } {
  const body = `${JSON.stringify(plan, null, 2)}\n`;
  if (Buffer.byteLength(body) > MAX_PLAN_BYTES) return { ok: false, error: "plan is larger than 64 KB" };
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.json`);
  writeFileSync(`${file}.${process.pid}.tmp`, body);
  renameSync(`${file}.${process.pid}.tmp`, file);
  return { ok: true };
}

/** Turn a head off on the board: its plan moves to `done/` (kept, not deleted). False when there is none. */
export function retirePlan(id: string, dir = plansDir()): boolean {
  if (!FILE_RE.test(`${id}.json`)) return false;
  const from = path.join(dir, `${id}.json`);
  try {
    statSync(from);
  } catch {
    return false;
  }
  mkdirSync(path.join(dir, "done"), { recursive: true });
  renameSync(from, path.join(dir, "done", `${id}.json`));
  return true;
}

/** Bring a retired plan back, when its head session is unarchived. */
export function restorePlan(id: string, dir = plansDir()): boolean {
  if (!FILE_RE.test(`${id}.json`)) return false;
  const from = path.join(dir, "done", `${id}.json`);
  try {
    statSync(from);
  } catch {
    return false;
  }
  renameSync(from, path.join(dir, `${id}.json`));
  return true;
}

/** Set Huy's answers on a plan's questions, keeping everything else as the file has it. */
export function answerPlan(id: string, answers: unknown, dir = plansDir()): { ok: true; plan: Plan } | { ok: false; status: number; error: string } {
  const file = path.join(dir, `${id}.json`);
  const cur = readPlan(file);
  if ("error" in cur) return { ok: false, status: cur.error === "cannot be read" ? 404 : 409, error: `plan ${cur.error}` };
  if (!isRecord(answers) || Object.keys(answers).length === 0) return { ok: false, status: 400, error: "answers must be {questionId: text}" };
  const byId = new Map(cur.plan.decisions.map((d) => [d.id, d]));
  for (const [qid, a] of Object.entries(answers)) {
    if (!byId.has(qid)) return { ok: false, status: 400, error: `no question ${qid}` };
    if (typeof a !== "string" || !a.trim() || a.length > 500) return { ok: false, status: 400, error: `answer to ${qid} must be text of at most 500 characters` };
  }
  const plan: Plan = { ...cur.plan, updatedAt: new Date().toISOString(), decisions: cur.plan.decisions.map((d) => (typeof answers[d.id] === "string" ? { ...d, answer: (answers[d.id] as string).trim() } : d)) };
  const w = writePlan(id, plan, dir);
  return w.ok ? { ok: true, plan } : { ok: false, status: 413, error: w.error };
}
