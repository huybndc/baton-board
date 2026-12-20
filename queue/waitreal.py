"""Thoát khi một worker xong thật (không còn gate/e2e chạy trong worktree) hoặc cần duyệt."""
import json
import os
import sys
import time
import urllib.request

B = "http://127.0.0.1:6856"
ids = sys.argv[1:]


def get(p):
    with urllib.request.urlopen(B + p, timeout=30) as r:
        return json.loads(r.read())


def busy(cwd):
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            if not os.readlink(f"/proc/{pid}/cwd").startswith(cwd):
                continue
            cmd = open(f"/proc/{pid}/cmdline", "rb").read()
        except OSError:
            continue
        if b"gate.mjs" in cmd or (b"playwright" in cmd and b"test" in cmd) or b"vitest" in cmd:
            return True
    return False


quiet = {}
end = time.time() + 55 * 60
while time.time() < end:
    try:
        rows = {s["id"]: s for s in get("/api/sessions/active?detail=1")["sessions"]}
    except Exception:  # noqa: BLE001
        time.sleep(30)
        continue
    hits = []
    for i in ids:
        s = rows.get(i)
        if s is None or s.get("ended") or s.get("live") is False:
            hits.append((i, "gone"))
        elif s["attention"]:
            hits.append((i, s["attention"]))
        elif s["state"] == "working" or busy(s["cwd"]):
            quiet[i] = 0
        elif s.get("kind") == "dialog":
            if s.get("turnComplete") and not s.get("background"):
                hits.append((i, "xong"))
        else:
            quiet[i] = quiet.get(i, 0) + 1
            if quiet[i] >= 7:
                hits.append((i, "xong"))
    if hits:
        for i, kind in hits:
            print(f"== {i} {kind}")
            try:
                r = get(f"/api/session/{i}/report")
                print("commits:", [c["sha"][:7] for c in r.get("commitsAhead") or []], "dirty:", len(r.get("dirty") or []))
                print(r.get("final") or "")
            except Exception as e:  # noqa: BLE001
                print("report:", e)
        sys.exit(0)
    time.sleep(20)
print("timeout")
