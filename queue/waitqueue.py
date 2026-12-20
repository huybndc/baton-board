"""Thoát khi hàng đợi chạy hết, hoặc có bộ App Kit bị kẹt, hoặc script hàng đợi đã tắt."""
import json
import subprocess
import time
from pathlib import Path

Q = Path(__file__).resolve().parent
end = time.time() + 6 * 3600
msg = "hết giờ chờ"
while time.time() < end:
    try:
        q = json.loads((Q / "queue.json").read_text(encoding="utf-8"))
        s = json.loads((Q / "state.json").read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        time.sleep(30)
        continue
    left = [j["id"] for j in q if j.get("on") and s.get(j["id"], {}).get("status") in (None, "running", "quota")]
    bad = [k for k, v in s.items() if v["status"] in ("attention", "failed") and k.startswith("appkit-")]
    alive = subprocess.run(["tmux", "has-session", "-t", "baton-queue"], stdin=subprocess.DEVNULL, capture_output=True).returncode == 0
    if not left:
        msg = "xong hết"
    elif bad:
        msg = "kẹt: " + ", ".join(bad)
    elif not alive:
        msg = "script hàng đợi đã tắt"
    else:
        time.sleep(150)
        continue
    break
print(msg)
print(subprocess.run(["python3", "run_queue.py", "--list"], cwd=Q, capture_output=True, text=True).stdout)
print("\n".join((Q / "queue.log").read_text(encoding="utf-8").splitlines()[-5:]))

