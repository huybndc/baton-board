#!/usr/bin/env python3
"""Xem mốc và quay lại trước một lượt của phiên Baton."""
import argparse
import json
import os
import sys
from datetime import datetime
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("session", help="ID phiên Baton")
    parser.add_argument("--list", action="store_true", help="Xem các mốc còn lại")
    parser.add_argument("--to", type=int, metavar="N", help="Chọn mốc N, mặc định là mốc mới nhất")
    parser.add_argument("--dry-run", action="store_true", help="Xem trước thay đổi")
    args = parser.parse_args()
    if args.list and (args.to is not None or args.dry_run):
        parser.error("Dùng --list riêng.")
    if args.to is not None and args.to < 1:
        parser.error("Số mốc phải lớn hơn 0.")
    base = os.environ.get("BATON_API_URL", "http://127.0.0.1:6856").rstrip("/")
    url = base + "/api/session/" + quote(args.session, safe="") + "/undo"
    body = {"dryRun": args.dry_run}
    if args.to is not None:
        body["to"] = args.to
    request = Request(url, None if args.list else json.dumps(body).encode(),
                      headers={"Content-Type": "application/json"})
    try:
        with urlopen(request, timeout=120) as response:
            result = json.load(response)
    except HTTPError as error:
        text = error.read().decode(errors="replace")
        try:
            text = json.loads(text)["error"]
        except (ValueError, KeyError, TypeError):
            pass
        if "not a git repository" in str(text).lower():
            sys.exit("Thư mục của phiên này không nằm trong kho Git nên không thể quay lại.")
        sys.exit(text or str(error))
    except (URLError, OSError, ValueError) as error:
        sys.exit(f"Không đọc được kết quả từ Baton - {error}")
    if args.list:
        if not result["checkpoints"]:
            print("Phiên chưa có mốc.")
        for point in result["checkpoints"]:
            kind = "Dự phòng" if point["kind"] == "backup" else "Đầu lượt"
            at = datetime.fromtimestamp(point["at"] / 1000).isoformat(timespec="seconds")
            head = (point["head"] or "chưa có commit")[:12]
            print(f'{point["n"]} - {kind} - {at} - HEAD {head}')
        return
    if args.dry_run:
        print(f'Xem trước mốc {result["to"]} - {len(result["files"])} file')
        if result["head"] != result["targetHead"]:
            print(f'HEAD {result["head"]} -> {result["targetHead"]}')
        for item in result["files"]:
            print(item["status"], json.dumps(item["path"], ensure_ascii=False))
    else:
        print(result["message"])
        print(f'Làm lại bằng --to {result["backup"]}')


if __name__ == "__main__":
    main()
