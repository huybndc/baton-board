"""Ngắt phiên Claude hạn chế quota theo từng cửa sổ. Core quyết định ngoại lệ tuần của Capped A."""
import json
import os
import time
import urllib.request

B = os.environ.get("BATON_API_URL") or os.environ.get("BATON_URL") or "http://127.0.0.1:6856"
STOP_AT = 83  # dừng ở 83% để còn khoảng trống trước trần 85% (nâng 2026-12-14; Capped A đình chỉ thì về 68, trần 70)


def get(path):
    with urllib.request.urlopen(B + path, timeout=30) as r:
        return json.loads(r.read())


def post(path, body):
    req = urllib.request.Request(B + path, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as response:
        if not json.load(response).get("ok"):
            raise RuntimeError("Phiên chưa dừng")


def log(msg):
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "queue.log"), "a", encoding="utf-8") as f:
        f.write(time.strftime("%H:%M:%S") + " quota_guard: " + msg + "\n")


def interrupts(rows, sessions):
    for row in rows:
        key = row["key"]
        if key != "claude:capped-2" and not (key.split(":")[0] == "claude" and row.get("quotaLimited")):
            continue
        # usedPercent is the peak of the two windows, or a manual reading without a window.
        week = row.get("sevenDay")
        stop = row.get("sevenDayStop", STOP_AT)
        if isinstance(week, (int, float)) and week >= stop:
            used = week
        else:
            used = row.get("fiveHour")
            if used is None and week is None:
                used = row.get("usedPercent")
            stop = STOP_AT
            if not isinstance(used, (int, float)) or used < stop:
                continue
        for session in sessions:
            account = session.get("accountId")
            login = (session.get("agent") or "") + (":" + account if account else "")
            if login != key or session.get("live") is False:
                continue
            sid = session["id"]
            note = f"{key} {used}% >= {stop}%: đã ngắt phiên {sid}"
            if session.get("kind") == "dialog":
                if session.get("state") in ("working", "waiting") or session.get("background"):
                    yield f"/api/chat/sessions/{sid}/interrupt", {"quotaGuard": True}, note
            elif session.get("state") == "working" or (session.get("activity") or {}).get("kind") == "background":
                yield f"/api/terminal/{sid}/reply", {"key": "escape"}, note


def main():
    while True:
        try:
            rows = get("/api/baton/status")["agents"]
            sessions = get("/api/sessions/active?detail=1&includeArchived=1")["sessions"]
            for path, body, note in interrupts(rows, sessions):
                try:
                    post(path, body)
                    log(note)
                except Exception as error:  # A closed session must not spare the others.
                    log(f"{path}: {error}")
        except Exception as error:
            log(f"lỗi: {error}")
        time.sleep(15)


if __name__ == "__main__":
    main()
