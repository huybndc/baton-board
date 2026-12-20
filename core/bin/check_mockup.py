#!/usr/bin/env python3
"""Guardrail against bare wireframe HTML mockups in Baton UI Lab.

Usage:
  python3 core/bin/check_mockup.py <path-to-html-or-folder>

Exit 0 when all checked HTML mockups use Baton design tokens (--ln-*/--bt-*)
and theme support; exit 1 with actionable Vietnamese reasons otherwise.
"""
import re
import sys
from pathlib import Path

TOKEN_RE = re.compile(r"--(?:ln|bt)-[a-z0-9-]+", re.I)
STYLESHEET_RE = re.compile(r"(?:linear|tokens|mailbox)\.css", re.I)
THEME_RE = re.compile(r"data-theme\s*=|prefers-color-scheme|--ln-bg|--bt-bg", re.I)
RAW_FILE_INPUT_RE = re.compile(r"<input\b[^>]*type\s*=\s*['\"]?file['\"]?[^>]*>", re.I)


def check_html(path: Path) -> list[str]:
    text = path.read_text(encoding="utf-8", errors="replace")
    errors: list[str] = []
    tokens = set(TOKEN_RE.findall(text))
    has_sheet = bool(STYLESHEET_RE.search(text))
    if len(tokens) < 5 and not has_sheet:
        errors.append(
            f"thiếu token thiết kế Baton (--ln-*/--bt-*): chỉ có {len(tokens)} token và không nạp linear.css/tokens.css (nghi wireframe sơ sài)"
        )
    if not THEME_RE.search(text) and not has_sheet:
        errors.append("thiếu hỗ trợ giao diện sáng/tối (data-theme hoặc biến nền Baton)")
    for m in RAW_FILE_INPUT_RE.finditer(text):
        tag = m.group(0)
        if not re.search(r"\bhidden\b|display\s*:\s*none|sr-only|visually-hidden", tag, re.I):
            errors.append("dùng <input type=\"file\"> thô mặc định của trình duyệt thay vì nút đính kèm đúng chuẩn Baton")
            break
    return errors


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("Cách dùng: python3 core/bin/check_mockup.py <file.html hoặc thư mục>", file=sys.stderr)
        return 2
    target = Path(argv[1])
    if not target.exists():
        print(f"Không tìm thấy đường dẫn: {target}", file=sys.stderr)
        return 2
    files = [target] if target.is_file() else sorted(target.glob("*.html"))
    if not files:
        print(f"OK (không có file .html để kiểm trong {target})")
        return 0
    failed = False
    for f in files:
        errs = check_html(f)
        if errs:
            failed = True
            print(f"CHẶN mockup sơ sài: {f}", file=sys.stderr)
            for e in errs:
                print(f"  - {e}", file=sys.stderr)
    if failed:
        return 1
    print(f"OK ({len(files)} mockup HTML đạt chuẩn tối thiểu Baton)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
