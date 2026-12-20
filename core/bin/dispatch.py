#!/usr/bin/env python3
"""Giao việc từ phiên Baton hiện tại và in ID khi worker bắt đầu chạy."""
import argparse
import os
from pathlib import Path
import sys
import time
from urllib.parse import quote

from finish import api, why
import watch


def active(session_id):
    rows = api("GET", "/api/sessions/active?detail=1")["sessions"]
    return next((row for row in rows if row["id"] == session_id), None)


def wait_for_start(sid, kind):
    # Use the same startup grace as watch.py for a CLI that hasn't shown activity yet.
    deadline = time.monotonic() + watch.UNSEEN_MS / 1000
    while time.monotonic() < deadline:
        if kind == "dialog":
            row = active(sid)
            if row:
                if row.get("attention") or row.get("ended") or row.get("live") is False:
                    raise RuntimeError(row.get("attention") or "phiên đã dừng")
                if row.get("turnComplete"):
                    raise RuntimeError("lượt đã kết thúc trước khi thấy phiên chạy")
                if row["state"] == "working" and not row.get("terminalId") and not row.get("background"):
                    return
        else:
            # /activity uses the core's busy footer classifier, excluding menus and approvals.
            status = api("GET", "/api/activity?ids=" + quote(sid, safe="")).get(sid, {})
            if status.get("waiting") or status.get("event"):
                raise RuntimeError(status.get("event") or "đang chờ duyệt")
            if status.get("working"):
                return
        time.sleep(float(os.environ.get("BATON_POLL_SECONDS", "1")))
    raise RuntimeError("chưa thấy worker chạy, kiểm tra phiên trước khi giao lại")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("brief", type=Path)
    parser.add_argument("--title", required=True)
    parser.add_argument("--worktree", required=True, help="Tên việc cho worktree mới")
    parser.add_argument("--evidence", required=True, help="File kết luận trong worktree mới")
    parser.add_argument("--agent", default="auto")
    parser.add_argument("--watch", action="store_true")
    args = parser.parse_args()
    parent = os.environ.get("BATON_SESSION_ID")
    if not parent:
        parser.error("Cần BATON_SESSION_ID của phiên gọi.")
    sid = None
    try:
        prompt = args.brief.read_text(encoding="utf-8").strip()
        if not all(x.strip() for x in (prompt, args.title, args.worktree, args.evidence)):
            parser.error("Đề bài, tiêu đề, tên việc và đường dẫn kết luận không được để trống.")
        caller = active(parent)
        if not caller or not caller.get("agent"):
            parser.error("Không tìm thấy phiên gọi trong Baton.")
        agent = caller["agent"].capitalize()
        name = f'{agent} - phiên "{(caller.get("title") or parent)[:47-len(agent)]}"'
        result = api("POST", "/api/sessions", {
            "openedBy": {"agent": agent, "sessionId": parent, "name": name},
            "agent": args.agent, "role": "worker", "run": True,
            "cwd": os.getcwd(), "worktree": args.worktree, "title": args.title, "prompt": prompt,
            "accept": {"doneWhen": [args.title, "Phiên kiểm độc lập ghi kết luận ĐẠT"],
                       "evidence": [args.evidence], "review": False},
        })
        sid = result["sessionId"]
        if result.get("seedRuns") is False:
            raise RuntimeError("Baton chưa gửi đề bài")
        wait_for_start(sid, result["kind"])
        print(sid, flush=True)
        if args.watch:
            watch.main([sid], started=True)
    except (OSError, ValueError, KeyError, RuntimeError) as error:
        sys.exit(f"dispatch - {sid or parent} - {why(error)}")


if __name__ == "__main__":
    main()
