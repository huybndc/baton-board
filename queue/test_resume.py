"""Thử run_queue nối lại việc sau khi máy khởi động lại, dùng Baton giả (không mở phiên thật).

  python3 test_resume.py
"""
import json
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import run_queue as r

spawned = []


class Fake(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, obj):
        b = json.dumps(obj).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path.startswith("/api/sessions/active"):
            self.reply({"sessions": []})  # như sau khi khởi động lại: không còn phiên nào
        elif self.path == "/api/baton/status":
            self.reply({"agents": [{"agent": "antigravity", "verdict": {"ok": True}}]})
        else:
            self.reply({"final": "", "branch": None})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        spawned.append(body)
        self.reply({"sessionId": f"new-{len(spawned)}"})


def main():
    tmp = Path(tempfile.mkdtemp())
    repo = tmp / "repo"
    sh = lambda *c: subprocess.run(c, check=True, capture_output=True)  # noqa: E731
    sh("git", "init", "-q", "-b", "main", str(repo))
    sh("git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init")
    wt = tmp / "repo.worktrees" / "job-a"
    sh("git", "-C", str(repo), "worktree", "add", "-q", "-b", "agent/job-a", str(wt))

    srv = HTTPServer(("127.0.0.1", 0), Fake)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    r.B = f"http://127.0.0.1:{srv.server_port}"
    r.D = tmp
    queue = [
        {"id": "job-a", "on": True, "cwd": str(repo), "task": "job-a", "prompt": "Làm A."},  # có worktree dở
        {"id": "job-b", "kind": "terminal", "on": True, "cwd": str(repo), "task": "job-b", "prompt": "Làm B."},  # chưa có worktree
        {"id": "job-q", "on": True, "cwd": str(repo), "task": "job-q", "prompt": "Làm Q."},  # đang chờ quota
        {"id": "job-z", "on": True, "cwd": str(repo), "task": "job-z", "prompt": "Làm Z."},  # đã mở lại đủ 2 lần
    ]
    state = {
        "job-a": {"status": "running", "session": "old-a", "quiet": 0, "seen": True},
        "job-b": {"status": "running", "session": "old-b", "quiet": 0, "seen": True},
        "job-q": {"status": "quota", "session": "old-q", "quiet": 0, "quota_until": time.time() + 3600},
        "job-z": {"status": "running", "session": "old-z", "quiet": 0, "resumes": 2},
    }
    (tmp / "queue.json").write_text(json.dumps(queue), encoding="utf-8")
    (tmp / "state.json").write_text(json.dumps(state), encoding="utf-8")

    rounds = {"n": 0}

    def fake_sleep(_):
        rounds["n"] += 1
        if rounds["n"] >= 5:
            raise SystemExit

    r.time.sleep = fake_sleep
    try:
        r.main()
    except SystemExit:
        pass
    s = json.loads((tmp / "state.json").read_text(encoding="utf-8"))

    ok = True

    def check(name, cond):
        nonlocal ok
        print(("ĐẠT " if cond else "LỖI ") + name)
        ok &= bool(cond)

    by_cwd = {b["cwd"]: b for b in spawned}
    a = by_cwd.get(str(wt))
    check("A mở lại trong worktree cũ, có lời nhắc làm tiếp", a and "bị ngắt giữa chừng" in a["prompt"] and "worktree" not in a)
    check("A ghi trạng thái running, lần 1", s["job-a"]["status"] == "running" and s["job-a"]["resumes"] == 1 and s["job-a"]["session"].startswith("new-"))
    b = [x for x in spawned if x.get("worktree", {}).get("task") == "job-b"]
    check("B chưa có worktree thì mở như mới", len(b) == 1 and s["job-b"]["status"] == "running")
    check("Hộp thoại mặc định, terminal khi chọn rõ", a["kind"] == "dialog" and b[0]["kind"] == "terminal")
    check("Q đang chờ quota thì chưa mở lại", s["job-q"]["status"] == "quota" and not any("Làm Q." in x["prompt"] for x in spawned))
    check("Z đã mở lại 2 lần thì thôi, ghi gone", s["job-z"]["status"] == "gone")
    check("không mở trước khi vắng đủ 3 vòng", len(spawned) == 2)
    assert spawned and all(b.get("openedBy", {}).get("agent") == "Hàng đợi" and b["openedBy"].get("note") for b in spawned), "phiên của hàng đợi phải ký tên"
    # A quick reply may finish before the first poll. A failed turn never counts as done.
    def dialog_rows(self):
        self.reply({"sessions": [dict(id=x, kind="dialog", state="idle", turnComplete=x=="quick")
                                 for x in ("quick", "interrupted")]})
    Fake.do_GET = dialog_rows
    (tmp / "queue.json").write_text(json.dumps([{"id": x} for x in ("quick", "interrupted")]))
    (tmp / "state.json").write_text(json.dumps({
        "quick": dict(status="running", session="quick"),
        "interrupted": dict(status="running", session="interrupted", seen=True, quiet=10),
    }))
    try:
        r.main()
    except SystemExit:
        pass
    state = json.loads((tmp / "state.json").read_text())
    check("Nhận đúng lượt ngắn, không chấm xong lượt bị ngắt", state["quick"]["status"] == "done" and state["interrupted"]["status"] != "done")
    srv.shutdown()
    raise SystemExit(0 if ok else 1)


main()
