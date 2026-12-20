#!/usr/bin/env python3
"""Hàng đợi việc cho Baton, chỉ dùng Antigravity. Không tốn token của người điều phối.

  python3 run_queue.py          chạy (giữ trong tmux)
  python3 run_queue.py --list   in danh sách theo ưu tiên và trạng thái

Việc nằm trong queue.json (sửa "on": true để bật thêm, đọc lại mỗi vòng). Trạng thái: state.json.
Kết quả cuối của từng worker: results.md.
"""
import json
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

D = Path(__file__).resolve().parent
B = "http://127.0.0.1:6856"
MAX_PARALLEL = 2
PROMPTING = "/home/dev/projects/Prompting"

MOCKUP = """Repo Prompting (worktree riêng). Đọc AGENTS.md, src/lib/appkit.ts, src/lib/appkit-blocks.ts trước.
Việc: CHỈ làm mockup cho bộ App Kit mới "{name}". Không sửa code giao diện, không sửa src/.
Bộ cần có: 4-6 màn bấm qua lại được; các khối mới cần thêm: {blocks}. Có trạng thái trống, đang tải, lỗi ở chỗ hợp lý. Chọn nền tảng chính (web, điện thoại hoặc iPad) và ghi lý do.
Mockup phải giống phong cách App Kit hiện tại (xem app thật, token trong src/lib/appkit-theme.ts), chữ tiếng Việt có dấu.
Lưu PNG vào "/home/dev/Desktop/UI Lab/App Kit {name} (27-11)/", tên file dạng device-NN-tên tiếng Việt có dấu.png (device = laptop, ipad hoặc phone). Thư mục đó chỉ chứa ảnh hoặc html mockup.
Ghi chú ngắn (màn, khối mới, câu hỏi cho Huy) vào docs/mockups/2026-11-27-appkit-{slug}.md và commit trên nhánh hiện tại.
Không push, không đụng .env*, không tắt tmux -L mulmoterminal, không chiếm cổng 3000. Dừng chờ Huy duyệt. Xong báo ngắn."""


def load(name, default):
    p = D / name
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else default


def api(path, body=None):
    req = urllib.request.Request(B + path, data=None if body is None else json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=90) as r:
        return json.loads(r.read())


def say(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def open_session(job, body):
    """Mở phiên và ký tên, để trên bảng Baton biết phiên do hàng đợi mở cho việc nào."""
    body["openedBy"] = {"agent": "Hàng đợi", "note": job.get("id") or task_name(job)}
    body["kind"] = job.get("kind", "dialog")
    result = api("/api/sessions", body)
    if result.get("fallbackReason"):
        say(f"{job['id']} - Terminal - {result['fallbackReason']}")
    return result["sessionId"]


def spawn(job):
    prompt = job.get("prompt") or MOCKUP.format(**job)
    body = {"agent": "antigravity", "cwd": job.get("cwd", PROMPTING), "prompt": prompt, "run": True, "trust": True}
    if job.get("model"):
        body["model"] = job["model"]  # vd claude-opus-5-5-high: dùng quota Claude/GPT riêng của Antigravity
    if job.get("worktree", True):
        body["worktree"] = {"task": job.get("task") or "appkit-" + job["slug"], "base": job.get("base", "feat/draft-persist")}
    return open_session(job, body)


RESUME_NOTE = ("\n\nViệc này bị ngắt giữa chừng (máy hoặc Baton khởi động lại). Thư mục này có thể đã có phần làm dở: "
               "xem git status, git log và file đã tạo trước, làm tiếp phần còn thiếu, không làm lại từ đầu.")
MAX_RESUMES = 2
MISSING_POLLS = 3  # phiên vắng mặt 3 vòng liền (~1 phút) mới coi là mất, tránh lúc core vừa khởi động


def task_name(job):
    return job.get("task") or "appkit-" + job["slug"]


def find_worktree(job):
    """Đường dẫn worktree của việc (nhánh agent/<task>), None nếu chưa có."""
    out = subprocess.run(["git", "-C", job.get("cwd", PROMPTING), "worktree", "list", "--porcelain"],
                         capture_output=True, text=True, stdin=subprocess.DEVNULL).stdout
    path = None
    for line in out.splitlines():
        if line.startswith("worktree "):
            path = line[9:]
        elif line == f"branch refs/heads/agent/{task_name(job)}":
            return path
    return None


def resume(job, st):
    """Mở lại việc bị ngắt: dùng lại worktree cũ nếu có, không thì mở như mới."""
    prompt = (job.get("prompt") or MOCKUP.format(**job)) + RESUME_NOTE
    wt = find_worktree(job) if job.get("worktree", True) else None
    if wt:
        body = {"agent": "antigravity", "cwd": wt, "prompt": prompt, "run": True, "trust": True}
        if job.get("model"):
            body["model"] = job["model"]
        sid = open_session(job, body)
    elif job.get("worktree", True):
        sid = spawn(job)
    else:
        sid = open_session(job, {"agent": "antigravity", "cwd": job.get("cwd", PROMPTING), "prompt": prompt,
                                 "run": True, "trust": True})
    st.update(status="running", session=sid, quiet=0, seen=False, missing=0, resumes=st.get("resumes", 0) + 1)
    st.pop("quota_until", None)
    return sid


def finish(job, st, kind):
    try:
        r = api(f"/api/session/{st['session']}/report")
    except Exception as e:  # noqa: BLE001
        r = {"final": f"không đọc được báo cáo: {e}"}
    commits = ", ".join(c.get("sha", "")[:7] for c in r.get("commitsAhead") or [])
    with (D / "results.md").open("a", encoding="utf-8") as f:
        f.write(f"\n## {job['id']} — {kind} ({time.strftime('%d/%m %H:%M')})\n"
                f"Phiên {st['session']} - nhánh {r.get('branch')} - commit {commits or '-'}\n\n{r.get('final') or ''}\n")


def main():
    queue = load("queue.json", [])
    state = load("state.json", {})
    if "--list" in sys.argv:
        for n, j in enumerate(queue, 1):
            print(f"{n:2} {'bật ' if j.get('on') else 'chờ '} {state.get(j['id'], {}).get('status', '-'):10} {j['id']}")
        return
    while True:
        queue = load("queue.json", queue)
        try:
            rows = {s["id"]: s for s in api("/api/sessions/active?detail=1")["sessions"]}
        except Exception as e:  # noqa: BLE001
            say(f"không gọi được Baton: {e}")
            time.sleep(30)
            continue
        for job in queue:
            st = state.get(job["id"])
            if not st or st["status"] not in ("running", "attention", "quota"):
                continue
            s = rows.get(st["session"])
            if s is None or s.get("live") is False:
                st["missing"] = st.get("missing", 0) + 1
                if st["missing"] < MISSING_POLLS:
                    continue
                if st["status"] == "quota" and time.time() < st["quota_until"]:
                    continue  # chờ hồi quota rồi mới mở lại
                if st["status"] == "attention" or st.get("resumes", 0) >= MAX_RESUMES:
                    st["status"] = "gone"
                    finish(job, st, "phiên đã mất")
                    say(f"{job['id']}: phiên đã mất, không mở lại")
                    continue
                try:
                    old = st["session"]
                    resume(job, st)
                    say(f"{job['id']}: phiên {old} bị ngắt, đã mở lại {st['session']} (lần {st['resumes']})")
                except Exception as e:  # noqa: BLE001
                    say(f"{job['id']}: mở lại không được, thử lại sau: {e}")
                continue
            st["missing"] = 0
            dialog = s.get("kind") == "dialog"
            if st["status"] == "quota":
                if time.time() >= st["quota_until"]:
                    sid = st["session"]
                    endpoint = f"/api/chat/sessions/{sid}/messages" if dialog else f"/api/terminal/{sid}/reply"
                    try:
                        api(endpoint, {"text": "Quota đã hồi. Tiếp tục việc đang dở tới khi xong."})
                    except Exception as e:  # do not retry an ambiguous submit
                        st["status"] = "attention"
                        say(f"{job['id']}: chưa xác nhận được lượt tiếp tục - {e}")
                        continue
                    st.update(status="running", seen=False, quiet=0, quota_seen=str(s.get("tail"))[-300:])
            elif dialog and s.get("attention") == "quota" and s.get("quotaResetsAt_sec"):
                st.update(status="quota", quota_until=s["quotaResetsAt_sec"])
            elif not dialog and s["state"] != "working" and "quota reached" in str(s.get("tail")) and str(s.get("tail"))[-300:] != st.get("quota_seen"):
                m = re.search(r"Resets in (?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?", str(s.get("tail")))
                h, mi, sec = (int(x or 0) for x in m.groups()) if m else (0, 30, 0)
                st.update(status="quota", quota_until=time.time() + h * 3600 + mi * 60 + sec + 60)
                say(f"{job['id']}: hết quota, chờ {h}h{mi}m rồi chạy tiếp")
            elif s["state"] == "working" or s.get("background"):
                st.update(status="running", seen=True, quiet=0)
            else:
                st["quiet"] = st.get("quiet", 0) + 1
                complete = s.get("turnComplete") if dialog else st.get("seen") and st["quiet"] >= 6
                stuck = s.get("attention") or (not complete and st["quiet"] >= 15)
                if stuck:
                    if st["status"] != "attention":
                        st["status"] = "attention"
                        say(f"{job['id']}: cần xem ({s.get('attention') or 'chưa chạy'}) {st['session']}")
                elif complete:
                    st["status"] = "done"
                    finish(job, st, "xong lượt")
                    say(f"{job['id']}: xong")
                    if job["id"].startswith("appkit-"):
                        urllib.request.urlopen(urllib.request.Request(B + f"/api/sessions/{st['session']}", method="DELETE"), timeout=30).read()
        running = sum(1 for v in state.values() if v["status"] == "running")
        for job in queue:
            if running >= MAX_PARALLEL or any(v["status"] == "quota" for v in state.values()):
                break
            if not job.get("on") or job["id"] in state or (job.get("after") and state.get(job["after"], {}).get("status") != "done"):
                continue
            try:
                agents = {a["agent"]: a for a in api("/api/baton/status")["agents"]}
                if not agents["antigravity"]["verdict"]["ok"]:
                    say("antigravity hết quota, chờ")
                    break
                state[job["id"]] = {"status": "running", "session": spawn(job), "quiet": 0}
                running += 1
                say(f"{job['id']}: đã mở {state[job['id']]['session']}")
            except Exception as e:  # noqa: BLE001
                state[job["id"]] = {"status": "failed", "session": "", "error": str(e)[:200]}
                say(f"{job['id']}: không mở được: {e}")
        (D / "state.json").write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")
        time.sleep(20)


if __name__ == "__main__":
    main()
