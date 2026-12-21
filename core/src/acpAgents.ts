import fs from "node:fs";
import path from "node:path";
import { resolveBin } from "./agents.ts";
import { acpDriver } from "./drivers/acp.ts";
import type { Driver, DriverOpts } from "./drivers.ts";
import { acpAgentsFile } from "./paths.ts";

export interface AcpAgentEntry {
  id: string;
  name: string;
  bin: string;
  argv: string[];
  model?: string | null;
  enabled: boolean;
}

export interface AcpAgentStatus extends AcpAgentEntry {
  installed: boolean;
  binPath: string | null;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const RESERVED_IDS = new Set(["claude", "antigravity", "codex", "copilot", "shell", "auto"]);
const MODEL_RE = /^[A-Za-z0-9._:/-]{1,120}$/;

export function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

export function validateAcpAgent(input: Partial<AcpAgentEntry>): { ok: true; entry: AcpAgentEntry } | { ok: false; error: string } {
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 60) : "";
  if (!name) return { ok: false, error: "Cần nhập tên hiển thị của agent." };
  const id = normalizeSlug(typeof input.id === "string" && input.id.trim() ? input.id : name);
  if (!SLUG_RE.test(id) || RESERVED_IDS.has(id)) {
    return { ok: false, error: "Mã agent không hợp lệ hoặc trùng agent có sẵn." };
  }
  const bin = typeof input.bin === "string" ? input.bin.trim() : "";
  if (!bin || /\s/.test(bin) || bin.length > 200) {
    return { ok: false, error: "Lệnh CLI không được chứa khoảng trắng." };
  }
  const argv = Array.isArray(input.argv)
    ? input.argv.map((x) => String(x).trim()).filter(Boolean).slice(0, 20)
    : [];
  const rawModel = typeof input.model === "string" ? input.model.trim() : "";
  if (rawModel && !MODEL_RE.test(rawModel)) {
    return { ok: false, error: "Tên model chứa ký tự không hợp lệ." };
  }
  return {
    ok: true,
    entry: {
      id,
      name,
      bin,
      argv,
      model: rawModel || null,
      enabled: input.enabled !== false,
    },
  };
}

export function readAcpAgents(filePath = acpAgentsFile()): AcpAgentEntry[] {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    const list = Array.isArray(raw) ? raw : (raw as { agents?: unknown })?.agents;
    if (!Array.isArray(list)) return [];
    const out: AcpAgentEntry[] = [];
    for (const item of list) {
      if (typeof item !== "object" || item === null) continue;
      const v = validateAcpAgent(item as Partial<AcpAgentEntry>);
      if (v.ok && !out.some((x) => x.id === v.entry.id)) out.push(v.entry);
    }
    return out;
  } catch {
    return [];
  }
}

export function writeAcpAgents(entries: AcpAgentEntry[], filePath = acpAgentsFile()): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ agents: entries }, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

export function probeAcpBin(bin: string): { installed: boolean; binPath: string | null } {
  const clean = bin.trim();
  if (!clean || /\s/.test(clean)) return { installed: false, binPath: null };
  if (clean.includes("/") && fs.existsSync(clean)) {
    return { installed: true, binPath: clean };
  }
  const found = resolveBin(clean);
  return { installed: found !== null, binPath: found };
}

export function listAcpAgentsWithStatus(filePath = acpAgentsFile()): AcpAgentStatus[] {
  return readAcpAgents(filePath).map((entry) => ({
    ...entry,
    ...probeAcpBin(entry.bin),
  }));
}

export function upsertAcpAgent(
  input: Partial<AcpAgentEntry>,
  filePath = acpAgentsFile(),
): { ok: true; entry: AcpAgentStatus } | { ok: false; error: string } {
  const valid = validateAcpAgent(input);
  if (!valid.ok) return valid;
  const list = readAcpAgents(filePath);
  const idx = list.findIndex((x) => x.id === valid.entry.id);
  if (idx >= 0) list[idx] = valid.entry;
  else list.push(valid.entry);
  writeAcpAgents(list, filePath);
  return { ok: true, entry: { ...valid.entry, ...probeAcpBin(valid.entry.bin) } };
}

export function removeAcpAgent(id: string, filePath = acpAgentsFile()): boolean {
  const list = readAcpAgents(filePath);
  const next = list.filter((x) => x.id !== id);
  if (next.length === list.length) return false;
  writeAcpAgents(next, filePath);
  return true;
}

export function findAcpAgent(id: string, filePath = acpAgentsFile()): AcpAgentEntry | null {
  return readAcpAgents(filePath).find((x) => x.id === id) ?? null;
}

export function acpDriverFor(id: string, filePath = acpAgentsFile()): ((o: DriverOpts) => Driver) | null {
  const entry = findAcpAgent(id, filePath);
  if (!entry || !entry.enabled) return null;
  return acpDriver({ bin: entry.bin, argv: entry.argv, label: entry.name });
}
