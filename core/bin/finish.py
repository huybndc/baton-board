#!/usr/bin/env python3
"""Close out a worker session without spending an agent's tokens on it.

  finish.py <session-id> --evidence FILE [--dry-run]
  finish.py <session-id> [--check "cmd"]... [--merge-into BRANCH] [--close] [--force-close]

Reads the session's report, runs each check in its worktree, and only when all pass merges the
branch (--no-ff) into BRANCH in the main checkout and closes the session. A conflict is listed and
the merge undone: resolving it is not this script's job. Prints at most 25 lines, appends one line to
baton-core-metrics.jsonl. Exit 0: done; 1: a check, the merge or the close did not happen; 2: no report.
--close keeps a session Baton is still checking or holds in its check queue; --force-close closes it anyway.
"""
import argparse
import json
import os
import re
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

B = (os.environ.get("BATON_API_URL") or os.environ.get("BATON_URL", "http://127.0.0.1:6856")).rstrip("/")
HOME = os.environ.get("BATON_HOME") or os.path.expanduser("~/.mulmoterminal")
MAX_LINES = 25
TAIL_LINES = 20
WIDTH = 180
CHECK_TIMEOUT = 20 * 60
ANSI = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])")


def api(method, path, data=None):
    req = urllib.request.Request(B + path, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
        req.data = json.dumps(data).encode()
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def why(e):
    if isinstance(e, urllib.error.HTTPError):
        try:
            return f"{e.code} {json.loads(e.read()).get('error')}"
        except ValueError:
            return str(e.code)
    return str(e)


def git(cwd, *args):
    return subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True, errors="replace")


def out(cwd, *args):
    r = git(cwd, *args)
    return r.stdout.strip() if r.returncode == 0 else ""


def label(cmd):
    low = cmd.lower()
    if re.search(r"\btsc\b|typecheck", low):
        return "tsc"
    if re.search(r"\btests?\b|vitest|jest|pytest", low):
        return "tests"
    if re.search(r"\bbuild\b", low):
        return "build"
    return cmd if len(cmd) <= 60 else cmd[:57] + "..."


def counts(text):
    """(passed, total) from a test runner's summary: node:test, vitest, jest or pytest."""
    total = [int(n) for n in re.findall(r"^(?:ℹ|#) tests (\d+)\s*$", text, re.M)]
    passed = [int(n) for n in re.findall(r"^(?:ℹ|#) pass (\d+)\s*$", text, re.M)]
    if total and passed:
        return sum(passed), sum(total)
    m = re.findall(r"^\s*Tests:?\s+(.*?(\d+) total|.*?\((\d+)\))\s*$", text, re.M)
    if m:
        line, jest, vitest = m[-1]
        p = re.search(r"(\d+) passed", line)
        return int(p.group(1)) if p else 0, int(jest or vitest)
    m = re.findall(r"^=+ (.*?\d+ (?:passed|failed).*?) in [\d.]+s.*=+$", text, re.M)
    if m:
        n = {k: int(v) for v, k in re.findall(r"(\d+) (passed|failed|error)", m[-1])}
        return n.get("passed", 0), sum(n.values())
    return None


def run_check(cmd, cwd):
    started = time.time()
    p = subprocess.Popen(cmd, shell=True, executable="/bin/bash", cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
    try:
        raw, _ = p.communicate(timeout=CHECK_TIMEOUT)
        code = p.returncode
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGKILL)
        raw, _ = p.communicate()
        code = "timeout"
    text = ANSI.sub("", raw.decode("utf-8", "replace")).replace("\r\n", "\n")
    name, ok = label(cmd), code == 0
    c = counts(text) if name == "tests" else None
    if ok:
        summary = f"{name} {c[0]}/{c[1]}" if c else f"{name} ok"
    else:
        summary = f"{name} FAIL (exit {code}{f', {c[0]}/{c[1]}' if c else ''})"
    lines = [x.split("\r")[-1] for x in text.split("\n") if x.strip()]
    return {"cmd": cmd, "ok": ok, "summary": summary, "seconds": round(time.time() - started, 1)}, lines


def merge(report, target, head):
    """(merged, lines to print). Every refusal leaves both checkouts as they were."""
    cwd = report["cwd"]
    no = lambda reason: (False, [f"KHÔNG merge: {reason}"])
    if report["state"] in ("working", "waiting"):
        return no(f"phiên còn {report['state']}")
    listed = re.search(r"^worktree (.+)$", out(cwd, "worktree", "list", "--porcelain"), re.M)
    if not listed or not head:
        return no("không phải repo git")
    main = listed.group(1)
    if os.path.realpath(main) == os.path.realpath(out(cwd, "rev-parse", "--show-toplevel")):
        return no("phiên chạy ngay trên checkout chính, không có worktree")
    if report["dirty"] or out(cwd, "status", "--porcelain", "--untracked-files=no"):
        return no("worktree còn file chưa commit")
    if out(cwd, "rev-parse", "HEAD") != head:
        return no("HEAD của worktree đổi trong lúc kiểm, chạy lại")
    current = out(main, "symbolic-ref", "--short", "-q", "HEAD")
    if current != target:
        return no(f"checkout chính đang ở '{current or 'detached'}', không phải '{target}' ({main})")
    if git(main, "rev-parse", "-q", "--verify", "MERGE_HEAD").returncode == 0:
        return no("checkout chính đang merge dở")
    if out(main, "status", "--porcelain", "--untracked-files=no"):
        return no(f"checkout chính còn thay đổi chưa commit ({main})")
    if git(main, "merge-base", "--is-ancestor", head, "HEAD").returncode == 0:
        return no(f"không có commit mới so với {target}")
    branch = report["branch"] or head[:10]
    r = git(main, "merge", "--no-ff", "-m", f"Merge branch '{branch}' into {target}", head)
    if r.returncode == 0:
        return True, [f"merged {branch} → {target} ({out(main, 'rev-parse', '--short', 'HEAD')})"]
    conflicts = out(main, "diff", "--name-only", "--diff-filter=U").split("\n")
    conflicts = [f for f in conflicts if f]
    if git(main, "rev-parse", "-q", "--verify", "MERGE_HEAD").returncode == 0:
        git(main, "merge", "--abort")
    if conflicts:
        more = [f"  … +{len(conflicts) - 8} file"] if len(conflicts) > 8 else []
        return False, [f"XUNG ĐỘT khi merge {branch} → {target} (đã merge --abort, chưa giải):", *[f"  {f}" for f in conflicts[:8]], *more]
    return False, ["KHÔNG merge: git merge lỗi", *[f"  {x}" for x in (r.stderr or r.stdout).strip().split("\n")[-5:]]]


def checked(cwd, *args):
    result = git(cwd, *args)
    if result.returncode:
        raise RuntimeError((result.stderr or result.stdout).strip() or f"git {args[0]} thất bại")
    return result.stdout.strip()


def approved(text):
    """Read verdict lines, not occurrences in prose like 'chưa ĐẠT'."""
    verdict = False
    for index, line in enumerate(text.strip().splitlines()):
        line = line.replace("**", "").strip(" #-\t")
        # Only a labelled conclusion may supersede an earlier verdict.
        match = re.match(r"(kết luận(?: cuối)?|verdict)\s*[:-]\s*(.*)", line, re.I)
        if match:
            verdict = bool(re.match(r"ĐẠT\b", match[2], re.I))
        elif index == 0:
            verdict = line.rstrip(".") == "ĐẠT"
        elif re.match(r"(?:(?:chưa|không)\s+đạt|fail)\b", line, re.I):
            verdict = False
    return verdict


def message(row, text):
    sid = urllib.parse.quote(row["id"], safe="")
    url = f"/api/chat/sessions/{sid}/messages" if row.get("kind") == "dialog" else f"/api/terminal/{sid}/reply"
    api("POST", url, {"text": text})


def active_rows():
    return api("GET", "/api/sessions/active?detail=1&includeArchived=1")["sessions"]


def sessions_for_finish(sid, evidence, cwd, head):
    rows = active_rows()
    reviews = [s for s in rows if s.get("role") == "review" and (s.get("openedBy") or {}).get("sessionId") == sid]
    worker = next((s for s in rows if s["id"] == sid), None)
    if not worker or worker.get("role") in ("review", "head"):
        raise RuntimeError("Không tìm thấy phiên worker.")
    boards = api("GET", "/api/conductor")["boards"]
    items = {key: item for board in boards for key, item in board["items"].items()}
    for row in [worker, *reviews]:
        item = items.get(row["id"])
        if (row["state"] != "idle" or row.get("attention") or row.get("turnComplete") is False
                or (row.get("activity") or {}).get("kind") == "background"
                or (item and item["status"] != "passed")):
            raise RuntimeError(f'Phiên {row["id"]} chưa xong hoặc Baton chưa kiểm đạt.')
    # A reviewer may already have been closed. The board keeps the signed relationship.
    candidates = [item for board in boards if board["head"] == sid for item in board["items"].values()
                  if item.get("role") == "review" and item["status"] == "passed"
                  and evidence in [os.path.realpath(os.path.join(item["cwd"], p)) for p in item["accept"]["evidence"]]]
    if not candidates:
        raise RuntimeError("Thiếu phiên kiểm đã đạt cho đúng file kết luận của worker.")
    latest = max(candidates, key=lambda item: item.get("settledAt_ms") or 0)
    reviewed = latest.get("settledHead") or latest.get("turnHead")
    if reviewed and reviewed != head:
        # The worker can commit the verdict itself after review.
        changed = checked(cwd, "diff", "--name-only", "-z", reviewed, head, "--").rstrip("\0")
        if changed and os.path.join(cwd, changed) != evidence:
            raise RuntimeError("Mã đã đổi sau khi kiểm.")
    return worker, reviews


def notify_peers(rows, git_dir, sid):
    failed = []
    for row in rows:
        # A linked dialog is locked. Its separate terminal row receives the message once.
        if (row["id"] in (sid, os.getenv("BATON_SESSION_ID")) or row.get("role") in ("head", "review")
                or row.get("state") != "working" or row.get("live") is False or not row.get("cwd")
                or row.get("ended") or row.get("terminalId")):
            continue
        common = out(row["cwd"], "rev-parse", "--path-format=absolute", "--git-common-dir")
        if common and os.path.realpath(common) == git_dir:
            try:
                message(row, "main đã đổi - hãy cập nhật nhánh và kiểm lại trước khi bàn giao.")
            except OSError as error:
                failed.append(f'{row["id"]} - {why(error)}')
    return failed


def finish_reviewed(sid, report, evidence, dry_run):
    """Only the explicit --evidence workflow publishes and removes branches."""
    cwd = os.path.realpath(checked(report["cwd"], "rev-parse", "--show-toplevel"))
    main = checked(cwd, "worktree", "list", "--porcelain", "-z").split("\0", 1)[0].removeprefix("worktree ")
    common = os.path.realpath(checked(main, "rev-parse", "--path-format=absolute", "--git-common-dir"))
    branch = checked(cwd, "branch", "--show-current")
    if (cwd == os.path.realpath(main) or not branch or branch == "main" or branch != report["branch"]
            or checked(main, "branch", "--show-current") != "main"):
        raise RuntimeError("Cần worktree riêng đúng nhánh và checkout chính trên main.")
    head = checked(cwd, "rev-parse", "HEAD")
    base = checked(main, "rev-parse", "HEAD")

    def verify_worker():
        if (report["state"] not in ("idle", "gone") or report["dirty"]
                or checked(cwd, "status", "--porcelain") or checked(cwd, "rev-parse", "HEAD") != head
                or checked(cwd, "branch", "--show-current") != branch):
            raise RuntimeError("Worker còn chạy, có file chưa commit hoặc đã đổi nhánh.")

    verify_worker()
    if checked(main, "status", "--porcelain") or out(main, "rev-parse", "--verify", "MERGE_HEAD"):
        raise RuntimeError("main còn thay đổi hoặc đang gộp dở.")
    path = os.path.realpath(os.path.join(report["cwd"], evidence))
    if not path.startswith(cwd + os.sep) or not os.path.isfile(path):
        raise RuntimeError("Thiếu file kết luận trong worktree.")
    rel = os.path.relpath(path, cwd)
    if not approved(checked(cwd, "show", f"{head}:{rel}")):
        raise RuntimeError("Chưa có kết luận ĐẠT.")
    worker, reviews = sessions_for_finish(sid, path, cwd, head)
    if head == base or git(cwd, "merge-base", "--is-ancestor", head, base).returncode == 0:
        raise RuntimeError("Nhánh không có commit mới.")
    if git(cwd, "merge-base", "--is-ancestor", base, head).returncode:
        # A stale branch may conflict. Diagnose without ever entering a merge on main.
        if not dry_run:
            probe = git(main, "merge-tree", "--write-tree", "--name-only", "-z", base, head)
            if probe.returncode == 1:
                files = probe.stdout.split("\0\0", 1)[0].split("\0")[1:]
                text = "Xung đột với main - hãy xử lý các file sau và kiểm lại:\n" + "\n".join(files)
                message(worker, text)
                raise RuntimeError(text)
        raise RuntimeError("Nhánh chưa chứa main.")
    if not checked(main, "diff", "--name-only", base, head, "--", ":(literal)" + rel):
        raise RuntimeError("File kết luận đã có trên main và chưa được cập nhật.")
    ref = "refs/heads/" + branch
    remote = {line.split()[1]: line.split()[0] for line in
              checked(main, "ls-remote", "--heads", "origin", "refs/heads/main", ref).splitlines()}
    if remote.get("refs/heads/main") != base or remote.get(ref, head) != head:
        raise RuntimeError("main hoặc nhánh worker lệch với origin, hãy đồng bộ trước.")
    if dry_run:
        print(f"Xem trước - gộp {branch} vào main --no-ff, chạy test core và web, đẩy main lên origin.")
        print(f"Sẽ nhắn worker cùng kho, đóng {', '.join([sid] + [s['id'] for s in reviews])}, "
              f"dọn {cwd} và nhánh {branch} ở máy và origin.")
        return

    # Keep MERGE_HEAD until both suites pass, so failure can use --abort without reset.
    if checked(main, "rev-parse", "HEAD") != base or checked(main, "branch", "--show-current") != "main":
        raise RuntimeError("main đã đổi trong lúc kiểm.")
    result = git(main, "merge", "--no-ff", "--no-commit", head)
    if result.returncode:
        files = out(main, "diff", "--name-only", "--diff-filter=U")
        if out(main, "rev-parse", "--verify", "MERGE_HEAD") == head:
            checked(main, "merge", "--abort")
        if files:
            message(worker, "Xung đột với main - hãy xử lý các file sau và kiểm lại:\n" + files)
        raise RuntimeError(files or result.stderr or result.stdout)
    try:
        for suite in ("core", "web"):
            if not os.path.isfile(os.path.join(main, suite, "package.json")):
                raise RuntimeError(f"Thiếu {suite}/package.json")
            check, lines = run_check("npm test", os.path.join(main, suite))
            print(suite, "-", check["summary"])
            if not check["ok"]:
                raise RuntimeError("\n".join(lines[-TAIL_LINES:]) or check["summary"])
        verify_worker()
        worker, reviews = sessions_for_finish(sid, path, cwd, head)
        if (checked(main, "rev-parse", "HEAD") != base or checked(main, "rev-parse", "MERGE_HEAD") != head
                or checked(main, "write-tree") != checked(main, "rev-parse", head + "^{tree}")
                or git(main, "diff", "--quiet").returncode):
            raise RuntimeError("Cây gộp đã đổi trong lúc kiểm.")
        checked(main, "commit", "-m", f"Merge branch '{branch}' into main")
    finally:
        if out(main, "rev-parse", "--verify", "MERGE_HEAD") == head:
            checked(main, "merge", "--abort")

    merged = checked(main, "rev-parse", "HEAD")
    print(f"Đã gộp {branch} vào main tại {merged[:10]}.")
    checked(main, "push", "origin", f"{merged}:refs/heads/main")
    print("Đã đẩy main lên origin.")
    failed = notify_peers(active_rows(), common, sid)
    verify_worker()
    worker, reviews = sessions_for_finish(sid, path, cwd, head)
    for row in [*reviews, worker]:
        key = urllib.parse.quote(row["id"], safe="")
        if not api("DELETE", f"/api/sessions/{key}?unlessChecking=1").get("closed"):
            raise RuntimeError("Không đóng được phiên " + key)
    if ref in remote:
        checked(main, "push", "--force-with-lease=" + ref + ":" + head, "origin", ":" + ref)
    checked(main, "worktree", "remove", cwd)
    checked(main, "branch", "-d", "--", branch)
    print(f"Đã đóng phiên và dọn {branch}.")
    if failed:
        raise RuntimeError("Chưa nhắn được " + ", ".join(failed))


def header(sid, r):
    u = r.get("usage")
    tokens = f" - {u['total']:,} tok/{u['calls']} lượt" if u else ""
    return f"== {sid[:8]} {r['agent']} {r['state']} {r['branch']} - +{len(r['commitsAhead'])} commit - {len(r['dirty'])} file chưa commit{tokens}"


def details(r):
    commits = r["commitsAhead"]
    lines = [f"  {c['sha']} {c['subject']}" for c in commits[:3]]
    if len(commits) > 3:
        lines.append(f"  … +{len(commits) - 3} commit")
    if r["dirty"]:
        more = f" … +{len(r['dirty']) - 5}" if len(r["dirty"]) > 5 else ""
        lines.append(f"  chưa commit: {', '.join(r['dirty'][:5])}{more}")
    words = [x for x in r["final"].split("\n") if x.strip()]
    if len(words) > 7:  # an answer leads with its result and ends with checks; a screen ends with news
        words = [*words[:3], "…", *words[-3:]]
    return lines + [f"  | {x}" for x in words]


def main():
    ap = argparse.ArgumentParser(description="check, merge and close a Baton worker session")
    ap.add_argument("id")
    ap.add_argument("--check", action="append", default=[], metavar="CMD", help="shell command run in the worktree; repeatable")
    ap.add_argument("--merge-into", metavar="BRANCH")
    ap.add_argument("--close", action="store_true")
    ap.add_argument("--force-close", action="store_true", help="close even while Baton is checking the session")
    ap.add_argument("--evidence", metavar="FILE", help="Kiểm ĐẠT, gộp main, test, push, đóng phiên và dọn nhánh")
    ap.add_argument("--dry-run", action="store_true", help="Chỉ xem trước quy trình --evidence")
    a = ap.parse_args()
    if a.dry_run and not a.evidence:
        ap.error("--dry-run cần --evidence FILE")
    if a.evidence is not None and (not a.evidence.strip() or a.merge_into not in (None, "main") or a.check or a.force_close):
        ap.error("--evidence cần file kết luận, chỉ gộp vào main và tự chạy test, không dùng --check hay --force-close")
    sid = urllib.parse.quote(a.id, safe="")
    a.close = a.close or a.force_close
    try:
        report = api("GET", f"/api/session/{sid}/report")
        if a.evidence:
            try:
                finish_reviewed(a.id, report, a.evidence, a.dry_run)
                return 0
            except (OSError, RuntimeError, ValueError, KeyError) as error:
                print(f"finish - {why(error)}", file=sys.stderr)
                return 1
        task = api("GET", f"/api/session/{sid}").get("lastPrompt") or report["branch"]
    except Exception as e:  # noqa: BLE001
        print(f"finish: không lấy được báo cáo của {a.id}: {why(e)}")
        return 2
    head = out(report["cwd"], "rev-parse", "HEAD")

    checks, tail = [], []
    for cmd in a.check:
        if not os.path.isdir(report["cwd"]):
            result, lines = {"cmd": cmd, "ok": False, "summary": f"{label(cmd)} FAIL (worktree không còn)", "seconds": 0}, []
        else:
            result, lines = run_check(cmd, report["cwd"])
        checks.append(result)
        if not result["ok"] and not tail:
            tail = lines
    passed = all(c["ok"] for c in checks)

    ok, merged, after = passed, False, []
    if a.merge_into:
        if passed:
            merged, after = merge(report, a.merge_into, head)
            ok = merged
        else:
            after = ["KHÔNG merge: có kiểm lỗi"]
    if a.close:
        if not ok:
            after.append("giữ phiên (chưa xong)")
        elif report["state"] in ("working", "waiting"):
            ok = False
            after.append(f"giữ phiên: còn {report['state']}")
        else:
            # Baton refuses, in the same step as the close, while it checks the session or holds it in the queue.
            guard = "" if a.force_close else "?unlessChecking=1"
            try:
                closed = api("DELETE", f"/api/sessions/{sid}{guard}").get("closed")
                ok = bool(closed)
                after.append("closed" if closed else "KHÔNG đóng được phiên")
            except urllib.error.HTTPError as e:
                ok = False
                reason = why(e)
                after.append(f"giữ phiên: {reason.removeprefix('409 ')} (đợi kết quả, hoặc dùng --force-close để ép đóng)" if e.code == 409 else f"KHÔNG đóng được phiên: {reason}")
            except Exception as e:  # noqa: BLE001
                ok = False
                after.append(f"KHÔNG đóng được phiên: {why(e)}")

    usage = {k: v for k, v in report["usage"].items() if k != "source"} if report.get("usage") else None
    row = {"at": int(time.time() * 1000), "id": a.id, "agent": report["agent"], "task": task, "usage": usage, "checks": checks, "merged": merged}
    try:
        os.makedirs(HOME, exist_ok=True)
        with open(os.path.join(HOME, "baton-core-metrics.jsonl"), "a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    except OSError as e:
        after.append(f"không ghi được metrics: {e}")

    results = [c["summary"] for c in checks]
    if passed:
        room = MAX_LINES - 1 - len(results) - len(after)
        body = details(report)[: max(room, 0)] + results + after
    else:  # one line each for the results and the outcome, so the error gets the room
        failed_first = [c["summary"] for c in sorted(checks, key=lambda c: c["ok"])]
        body = [" - ".join(failed_first), *tail[-TAIL_LINES:], "; ".join(after)]
    lines = [header(a.id, report), *[x for x in body if x]]
    if len(lines) > MAX_LINES:  # very many checks: the outcome at the end matters most
        lines = [lines[0], "…", *lines[-(MAX_LINES - 2):]]
    for line in lines:
        print(line.replace("\n", " ")[:WIDTH])
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
