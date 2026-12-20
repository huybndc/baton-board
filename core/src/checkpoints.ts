import { execFile, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

// One private namespace per Baton session, shared across restarts and worktrees.
const KEEP = 20;
type Point = {
  n: number; kind: "turn" | "backup"; at: number; oid: string;
  branch: string; scope: string; head: string | null; index: string;
};
const prefix = (id: string) => {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error("Mã phiên không hợp lệ.");
  return "refs/baton/cp/" + id + "/";
};

const env = () => {
  const result: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1" };
  for (const k of ["GIT_DIR","GIT_WORK_TREE","GIT_INDEX_FILE","GIT_COMMON_DIR","GIT_PREFIX"]) delete result[k];
  return result;
};
const options = { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 30000 } as const;
function git(cwd: string, args: string[], index?: string, input?: string) {
  const vars = env();
  if (index) Object.assign(vars, { GIT_INDEX_FILE: index });
  return execFileSync("git", args, { ...options, cwd, env: vars, input, stdio: "pipe" }).trimEnd();
}

export function checkpoints(cwd: string, id: string): Point[] {
  const base = prefix(id);
  const lines = git(cwd, ["for-each-ref", "--sort=version:refname",
    "--format=%(refname)%00%(objectname)%00%(parent)%00%(subject)", base]);
  if (!lines) return [];
  return lines.split("\n").map(line => {
    const [ref, oid, parents, subject] = line.split("\0");
    const n = Number(ref.slice(base.length));
    const { kind, at, branch, scope } = JSON.parse(subject);
    const hashes = parents.split(" ");
    if (!Number.isSafeInteger(n) || ref !== base + n || !parents || hashes.length > 2) throw Error("Mốc Git không hợp lệ.");
    return { n, kind, at, branch, scope, oid, head: hashes.length === 2 ? hashes[0] : null, index: hashes.at(-1)! };
  });
}

function position(cwd: string) {
  let branch = "HEAD";
  try { branch = git(cwd, ["symbolic-ref", "-q", "HEAD"]); }
  catch (error) { if ((error as {status?: number}).status !== 1) throw error; }
  let head: string | null = null;
  try { head = git(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]); }
  catch (error) { if (branch === "HEAD" || (error as {status?: number}).status !== 1) throw error; }
  return { branch, head, scope: git(cwd, ["rev-parse", "--show-prefix"]) };
}

function scratch<T>(fn: (file: string) => T): T {
  const dir = mkdtempSync(path.join(tmpdir(), "baton-undo-"));
  try { return fn(path.join(dir, "index")); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

// Copy the real stage first, including force-added paths. Git only stages changes
// inside the session directory. A separate parent preserves partial staging for redo.
function snapshot(cwd: string, file: string) {
  const real = git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  if (existsSync(real)) copyFileSync(real, file);
  const index = git(cwd, ["write-tree"], file);
  git(cwd, ["add", "-A", "--", "."], file);
  return { index, tree: git(cwd, ["write-tree"], file) };
}

function save(cwd: string, id: string, points: Point[], snapshot: { index: string; tree: string }, kind: Point["kind"]) {
  const { head, branch, scope } = position(cwd);
  const n = (points.at(-1)?.n ?? 0) + 1;
  const commit = (tree: string, subject: string, ...parents: string[]) =>
    git(cwd, ["-c", "user.name=Baton", "-c", "user.email=baton@localhost", "commit-tree", tree,
      ...parents.flatMap(p => ["-p", p]), "-m", subject]);
  const stage = commit(snapshot.index, "Baton index");
  const oid = commit(snapshot.tree, JSON.stringify({ kind, at: Date.now(), branch, scope }), ...(head ? [head] : []), stage);
  const base = prefix(id);
  const edits = ["create " + base + n + " " + oid,
    ...points.slice(0, Math.max(0, points.length + 1 - KEEP)).map(p => "delete " + base + p.n + " " + p.oid)];
  git(cwd, ["update-ref", "--stdin"], undefined, edits.join("\n") + "\n");
  return n;
}

export function captureTurn(cwd: string, id: string) {
  try {
    if (!cwd || git(cwd, ["rev-parse", "--is-inside-work-tree"]) !== "true") return;
    return scratch(file => save(cwd, id, checkpoints(cwd, id), snapshot(cwd, file), "turn"));
  } catch (error) {
    // A non-repository (e.g. a quick question) must still be usable.
    if (!String(error).includes("not a git repository")) console.warn("Baton checkpoint", id, String(error));
  }
}

export function dropCheckpoints(cwd: string, id: string) {
  if (!cwd || !existsSync(cwd)) return;
  try {
    const edits = checkpoints(cwd, id).map(p => "delete " + prefix(id) + p.n + " " + p.oid);
    if (edits.length) git(cwd, ["update-ref", "--stdin"], undefined, edits.join("\n") + "\n");
  } catch (error) {
    if (!String(error).includes("not a git repository")) console.warn("Baton checkpoint cleanup", id, String(error));
  }
}

const lines = (text: string) => text.split("\n").filter(Boolean);

// Remote tracking refs may be stale or absent (push by URL, tags, custom refspec).
// Compare the entire removed range with live tips, including separate push URLs.
// Do the network I/O off the core event loop and never update a local tracking ref.
async function checkRemote(cwd: string, head: string, target: string | null) {
  const range = [head, ...(target ? ["^" + target] : [])];
  const count = (exclude: string[]) => git(cwd, ["rev-list", "--count", "--stdin"], undefined,
    [...range, ...exclude.map(oid => "^" + oid)].join("\n") + "\n");
  const total = count([]);
  if (total === "0") return;
  if (git(cwd, ["rev-parse", "--is-shallow-repository"]) === "true") throw Error("Kho Git thiếu lịch sử. Không thể kiểm tra commit đã đẩy.");
  const urls = new Set<string>();
  for (const name of lines(git(cwd, ["remote"]))) {
    for (const push of [[], ["--push"]]) {
      for (const url of lines(git(cwd, ["remote", "get-url", "--all", ...push, name]))) urls.add(url);
    }
  }
  for (const url of urls) {
    const run = (...args: string[]) => promisify(execFile)("git", args, { ...options, cwd, env: env() });
    let shared: boolean;
    try {
      const { stdout } = await run("ls-remote", "--", url);
      const tips = [...new Set(lines(stdout).map(row => row.split("\t")[0]))];
      const objects = git(cwd, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], undefined, tips.join("\n"));
      const missing = lines(objects).filter(s => s.endsWith(" missing")).map(s => s.split(" ")[0]);
      if (missing.length) await run("fetch", "--no-write-fetch-head", "--no-tags", "--no-recurse-submodules", "--", url, ...missing);
      shared = count(tips) !== total;
    } catch {
      throw Error("Chưa kiểm tra được tất cả remote. Giữ nguyên nhánh và file.");
    }
    if (shared) throw Error("Có commit đã lên remote. Giữ nguyên nhánh và file.");
  }
}

export async function undo(cwd: string, id: string, to: number | undefined, dryRun: boolean, ensureIdle: () => void) {
  ensureIdle();
  const points = checkpoints(cwd, id);
  const target = to === undefined ? points.at(-1) : points.find(p => p.n === to);
  if (!target) throw Error("Không tìm thấy mốc. Dùng --list để xem các mốc còn lại.");
  const { head, branch, scope } = position(cwd);
  if (branch !== target.branch || scope !== target.scope) throw Error("Nhánh hoặc thư mục của phiên đã đổi.");
  const moving = head !== target.head;
  if (moving) {
    if (!branch.startsWith("refs/heads/")) throw Error("HEAD không ở trên một nhánh.");
    if (head && target.head) {
      const base = git(cwd, ["merge-base", head, target.head]);
      if (base !== target.head && base !== head) throw Error("Lịch sử nhánh đã rẽ sang hướng khác.");
    }
    if (scope) {
      // Moving a branch also moves the base of every sibling folder.
      if (!head || !target.head || git(cwd, ["diff", "--name-only", "--no-renames", head, target.head, "--", ":(exclude)."]))
        throw Error("Đặt lại nhánh sẽ ảnh hưởng đến file ngoài thư mục phiên.");
    }
    if (head) await checkRemote(cwd, head, target.head);
    ensureIdle();
    const now = position(cwd);
    if (now.head !== head || now.branch !== branch || now.scope !== scope ||
        checkpoints(cwd, id).at(-1)?.oid !== points.at(-1)?.oid) throw Error("Phiên đã đổi trong lúc kiểm tra. Hãy thử lại.");
  }
  const gitDir = git(cwd, ["rev-parse", "--absolute-git-dir"]);
  for (const name of ["MERGE_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD","rebase-apply","rebase-merge","index.lock"]) {
    if (existsSync(path.join(gitDir, name))) throw Error("Git đang bận. Hãy hoàn tất thao tác Git trước.");
  }
  return scratch(file => {
    const current = snapshot(cwd, file);
    // Restrict both trees to the same scope. A two-tree checkout removes only
    // captured paths, even when a whole folder appeared during the turn.
    let next = target.oid;
    if (scope) {
      copyFileSync(file, file + ".next");
      git(cwd, ["reset", "-q", target.oid, "--", "."], file + ".next");
      next = git(cwd, ["write-tree"], file + ".next");
    }
    const checkout = ["read-tree", "-m", "-u", "--no-recurse-submodules", current.tree, next];
    git(cwd, [...checkout, "--dry-run"], file);
    const changes = git(cwd, ["diff-tree", "-r", "-z", "--no-commit-id", "--no-renames", "--name-status", current.tree, next])
      .split("\0").filter(Boolean);
    const files = [];
    for (let i = 0; i < changes.length; i += 2) files.push({ status: changes[i], path: changes[i+1] });
    const plan = { ok: true, to: target.n, head, targetHead: target.head, files, dryRun };
    // read-tree can overwrite ignored files. Check ancestors as well as
    // descendants (file/directory replacements) before saving or writing.
    const ignored = git(cwd, ["ls-files", "-z", "--full-name", "--others", "--ignored", "--exclude-standard", "--directory", "--", "."], file)
      .split("\0").filter(Boolean).map(p => p.replace(/\/$/, ""));
    if (files.some(f => f.status === "A" && ignored.some(p =>
      p === f.path || p.startsWith(f.path + "/") || f.path.startsWith(p + "/")))) {
      throw Error("Mốc sẽ ghi đè file bị Git bỏ qua. Hãy chuyển file đó ra chỗ khác trước.");
    }
    if (dryRun) return { ...plan, backup: null, message: null };
    const backup = save(cwd, id, points, current, "backup");
    try {
      git(cwd, checkout, file);
      git(cwd, ["reset", "-q", target.index, "--", "."]);
      if (moving) git(cwd, ["update-ref", branch, target.head ?? "0".repeat(head!.length), head ?? ""]);
    } catch (error) {
      throw Error("Khôi phục chưa hoàn tất. Mốc dự phòng --to " + backup + ". " + String(error));
    }
    return { ...plan, backup, message: "Huy đã quay lại trước lượt " + target.n + ", file đã về như cũ." };
  });
}
