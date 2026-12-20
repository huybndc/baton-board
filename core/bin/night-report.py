#!/usr/bin/env python3
"""Báo cáo đêm của Baton. Ví dụ: night-report.py --since '2026-12-13 22:00'."""
import argparse
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timedelta
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[2]
HOME = Path.home()
LIVE = "http://127.0.0.1:6856"
API = os.environ.get("BATON_API_URL", LIVE).rstrip("/")


def start_time(value, now):
    if not value:
        return now - timedelta(days=1)
    if re.fullmatch(r"\d{1,2}:\d{2}", value):
        start = datetime.combine(now.date(), datetime.strptime(value, "%H:%M").time())
        return start if start <= now else start - timedelta(days=1)
    return datetime.fromisoformat(value).astimezone().replace(tzinfo=None)


def shifts(since, now, all_projects=False):
    rows = []
    for path in (HOME / "agent-notes/logs/shifts").glob("????-??-??-*.md"):
        day = path.name[:10]
        if not since.date().isoformat() <= day <= now.date().isoformat():
            continue
        for line in path.read_text().splitlines():
            fields = line.split(" - ", 3)
            if len(fields) != 4 or (not all_projects and fields[2] != "Baton") or "hook ghi trước khi chạy" in line:
                continue
            hour, agent, proj, text = fields
            if not re.fullmatch(r"- \d\d:\d\d", hour):
                continue
            when = datetime.fromisoformat(f"{day}T{hour[2:]}")
            if since <= when <= now:
                prefix = f"{when:%Y-%m-%d %H:%M} - {agent}"
                rows.append(f"{prefix} - {proj} - {text}" if all_projects else f"{prefix} - {text}")
    return sorted(rows)


def all_repo_commits(since):
    rows = []
    roots = [HOME / "projects", HOME / "projects/work"]
    seen = set()
    for base in roots:
        if not base.is_dir():
            continue
        for repo in sorted(base.iterdir()):
            if not repo.is_dir() or repo.name.startswith(".") or not (repo / ".git").exists():
                continue
            resolved = repo.resolve()
            if resolved in seen:
                continue
            seen.add(resolved)
            try:
                out = subprocess.check_output(
                    ["git", "-c", "core.quotepath=false", "log", f"--since=@{int(since.timestamp())}", "--format=%h - %s"],
                    cwd=resolved, text=True, stderr=subprocess.DEVNULL, timeout=5,
                ).splitlines()
            except (OSError, subprocess.SubprocessError):
                continue
            for line in out[:15]:
                rows.append(f"[{repo.name}] {line}")
    return rows


def recent_reports(since):
    inbox = HOME / "agent-notes/reports/inbox"
    if not inbox.is_dir():
        return []
    rows = []
    for path in sorted(inbox.glob("*.md"), key=lambda p: p.stat().st_mtime, reverse=True):
        if path.stat().st_mtime < since.timestamp() or path.name.endswith("-night.md"):
            continue
        rows.append(f"{path.name}")
    return rows[:20]


def git(*args):
    return subprocess.check_output(["git", "-c", "core.quotepath=false", *args], cwd=ROOT, text=True).splitlines()


def merged(since):
    # Cut the first-parent chain at the start, then include the branches merged
    # since then, even when their individual commits are older than the cutoff.
    base = git("rev-list", "--first-parent", "-1", f"--before=@{int(since.timestamp()) - 1}", "main")
    commits = git("log", "--format=%h - %s", f"{base[0]}..main" if base else "main")
    evidence = (git("diff", "--name-only", "--diff-filter=A", "--no-renames", base[0], "main", "--", "docs/evidence")
                if base else git("ls-tree", "-r", "--name-only", "main", "--", "docs/evidence"))
    local = git("ls-files", "--others", "--exclude-standard", "--", "docs/evidence")
    local += git("diff", "--name-only", "--diff-filter=A", "main", "--", "docs/evidence")
    for path in local:
        if (ROOT / path).is_file() and (ROOT / path).stat().st_mtime >= since.timestamp():
            evidence.append(path)
    return commits, sorted(set(evidence))


def pending():
    lines = []
    inside = False
    for line in (ROOT / "HANDOFF.md").read_text().splitlines():
        if line.startswith("## "):
            inside = bool(re.match(r"## (?:\d+\.\s*)?Chờ Huy\b", line))
        elif inside and line.strip() and not line.startswith("- [x]"):
            lines.append(line.removeprefix("- ").strip())
    return lines


def sessions():
    with urlopen(API + "/api/sessions/active", timeout=10) as response:
        rows = json.load(response)["sessions"]
    if not isinstance(rows, list):
        raise ValueError("sessions")
    return [f"{s['state']} - {s.get('agent', '')} - {s.get('title') or s['id']}" for s in rows]


def verification(since):
    folder = HOME / ".local/state/baton-verify"
    for path in sorted(folder.glob("*/summary.txt"), key=lambda p: p.stat().st_mtime, reverse=True):
        if path.stat().st_mtime < since.timestamp():
            break
        rows = path.read_text().splitlines()
        if any(row.startswith("Build | ") and row.endswith(" | " + LIVE) for row in rows):
            return [str(path), *rows]
    return ["Chưa có kết quả verify trên Baton thật trong kỳ."]


PROJECT_ROOTS = (HOME / "projects", HOME / "projects/work")
CLAUDE = HOME / ".local/bin/claude"
DECIDE = "## Cần bạn quyết định"


def project_dirs():
    seen = set()
    for base in PROJECT_ROOTS:
        if not base.is_dir():
            continue
        for repo in sorted(base.iterdir()):
            if repo.is_dir() and (repo / "HANDOFF.md").is_file() and repo.resolve() not in seen:
                seen.add(repo.resolve())
                yield repo


def absolute_links(text, repo):
    """Turn repo-relative paths into file:// links Beta can open."""
    def target(path):
        full = path if path.startswith("/") else str(repo / path)
        return "file://" + full

    text = re.sub(r"\]\((?!https?://|file://)([^)\s]+)\)", lambda m: "](" + target(m.group(1)) + ")", text)
    return re.sub(r"`((?:docs|web|core|src|beta_old)/[^`\s]+\.(?:md|png|gif|html))`",
                  lambda m: f"[{Path(m.group(1)).name}]({target(m.group(1))})", text)


def waiting_all():
    """Open "Chờ Huy" items of every project, with links made absolute."""
    items = []
    for repo in project_dirs():
        inside = False
        for line in (repo / "HANDOFF.md").read_text(errors="replace").splitlines():
            if line.startswith("## "):
                inside = bool(re.match(r"## (?:\d+\.\s*)?Chờ Huy\b", line))
            elif inside and line.strip() and not line.startswith("- [x]"):
                items.append((repo.name, absolute_links(line.removeprefix("- ").strip(), repo)))
    return items


def link_excerpts(items, limit=1500):
    """Short text of each linked .md note so the writer can say what Huy is choosing."""
    out = {}
    for _, text in items:
        for path in re.findall(r"\(file://([^)]+\.md)\)", text):
            file = Path(path)
            if path not in out and file.is_file():
                out[path] = file.read_text(errors="replace")[:limit]
    return out


JARGON = [
    (r"\b[0-9a-f]{7,40}\b", ""),                       # commit ids
    (r"\b\d+\s*(?:Node|Python|Playwright|E2E|Recipe|recipe|e2e)\b,?", ""),
    (r"(?:~|/home/dev)/\S+", ""),
    (r"\s*-\s*phiên\s+[0-9a-f]{6,}.*$", ""),
    (r"\(\s*[,;]?\s*\)", ""),
    (r"\s{2,}", " "),
]


def test_count(m):
    a, b = int(m.group(1)), int(m.group(2))
    return "" if a == b or a > 31 or b > 12 else m.group(0)  # keep dates like 18/12


def plain_text(text):
    text = re.sub(r"\b(\d+)/(\d+)\b", test_count, text)
    for pattern, repl in JARGON:
        text = re.sub(pattern, repl, text)
    return text.strip(" -;,.")


def done_by_project(shift_rows):
    groups = {}
    for row in shift_rows:
        parts = row.split(" - ", 3)
        if len(parts) != 4:
            continue
        proj, text = parts[2], parts[3]
        task, _, result = text.partition(" - ")
        groups.setdefault(proj, []).append((task.strip(), result.strip()))
    return groups


def fallback_summary(since, now, groups, waiting, working):
    """Readable without a writer model: one line per project, decisions last."""
    lines = [f"# Báo cáo sáng {now:%d/%m}", "",
             f"Đêm qua từ {since:%H:%M} đến {now:%H:%M}. Việc cần bạn quyết định nằm ở cuối.",
             "Tóm tắt: " + (("Có việc xong ở " + ", ".join(groups) + ".") if groups else "Đêm qua không có việc mới xong."), "",
             "## Đêm qua làm được gì"]
    if groups:
        for proj, rows in groups.items():
            tasks = []
            for task, _ in rows:
                task = plain_text(re.sub(r"^Ca đêm(?: \d+/\d+)?:\s*", "", task))
                if task and task not in tasks:
                    tasks.append(task)
            lines.append(f"- **{proj}:** " + "; ".join(tasks[:3]) + ".")
    else:
        lines.append("- Đêm qua không có việc mới xong.")
    lines += ["", "## Còn dở hoặc có vấn đề"]
    lines.append(f"- Baton còn {working} phiên đang chạy." if working else "- Không có.")
    lines += ["", DECIDE]
    if waiting:
        for i, (proj, text) in enumerate(waiting[:6], 1):
            lines.append(f"> **{i}. {proj}:** {text}")
            lines.append(">")
    else:
        lines.append("> Không có việc nào chờ bạn.")
    return "\n".join(lines).rstrip(">\n") + "\n"


WRITER_PROMPT = """Bạn viết báo cáo sáng cho Huy (người Việt, đang học IT, không đọc code). Viết tiếng Việt đời thường, câu ngắn.
Chỉ dùng dữ kiện trong DỮ LIỆU, không bịa. Không ghi mã commit, số test hay tỉ lệ kiểm (kiểu 82/84), tên hàm, tên lệnh trong dấu `, đường dẫn trần, tên nhánh. Không xưng "tôi"; nói "agent" hoặc tên dự án.
Không dùng dấu chấm giữa làm dấu phân cách, dùng " - ".

Đúng khung sau, đúng thứ tự, không thêm mục:

# Báo cáo sáng {day}

Đêm qua từ {start} đến {end}. Việc cần bạn quyết định nằm ở cuối.
Tóm tắt: <một câu nêu 2-3 việc nổi bật nhất đêm qua>

## Đêm qua làm được gì
- **<Dự án>:** 1-2 câu về thứ Huy thấy được trên app hoặc kết quả dùng được. Gộp mọi dòng cùng dự án.

## Còn dở hoặc có vấn đề
- 1 câu mỗi điểm, hoặc "- Không có."

{decide}
> **1. <Tên việc> (<Dự án>)** - Đây là gì (1 câu). Đã làm tới đâu (1 câu). Bạn cần chọn gì (1 câu). [Mở ghi chú](<link giữ nguyên>)
>
> **2. ...**

Mỗi việc chờ là một khối bắt đầu bằng "> ". Giữ nguyên mọi link dạng (file://...) hoặc (https://...) có trong DỮ LIỆU, không tạo link mới. Không có việc chờ thì ghi "> Không có việc nào chờ bạn."

DỮ LIỆU
{data}
"""


def writer_summary(since, now, groups, waiting, working, excerpts):
    """Ask Claude to rewrite in plain words; None when it is missing, slow or breaks the frame."""
    if not CLAUDE.is_file() or os.environ.get("NIGHT_REPORT_WRITER") == "off":
        return None
    data = {
        "việc đã làm theo dự án": {p: [f"{t} - {r}" for t, r in rows] for p, rows in groups.items()},
        "phiên Baton còn chạy": working,
        "việc chờ Huy": [f"{p}: {t}" for p, t in waiting[:6]],
        "nội dung ghi chú được link": excerpts,
    }
    prompt = WRITER_PROMPT.format(day=f"{now:%d/%m}", start=f"{since:%H:%M}", end=f"{now:%H:%M}",
                                  decide=DECIDE, data=json.dumps(data, ensure_ascii=False, indent=1))
    for _ in range(2):  # Haiku sometimes breaks the frame; one more try before the plain fallback
        try:
            out = subprocess.run([str(CLAUDE), "-p", "--model", "haiku", "--tools", "", "--no-session-persistence"],
                                 input=prompt, capture_output=True, text=True, timeout=110)
        except (OSError, subprocess.SubprocessError):
            continue
        text = out.stdout.strip()
        if out.returncode == 0 and valid_summary(text, prompt):
            return text + "\n"
    return None


def valid_summary(text, source):
    heads = re.findall(r"^## .+$", text, re.M)
    if not text.startswith("# Báo cáo sáng") or not re.search(r"^Tóm tắt: \S", text, re.M) or not heads or heads[-1] != DECIDE or len(text) > 8000:
        return False
    if "·" in text:
        return False
    links = re.findall(r"\]\(([^)]+)\)", text)
    return all(link in source for link in links)


def plain_summary(since, now, active, shift_rows, repo_commits, waiting):
    """Morning report for Beta Secretary: plain words, decisions last and highlighted."""
    groups = done_by_project(shift_rows)
    if not groups and repo_commits:
        for item in repo_commits:
            m = re.match(r"^\[([^\]]+)\]\s+[0-9a-f]+\s*-\s*(.+)$", item)
            if m:
                groups.setdefault(m.group(1), []).append((m.group(2), ""))
    working = sum(1 for s in active if s.startswith("working - "))
    return (writer_summary(since, now, groups, waiting, working, link_excerpts(waiting))
            or fallback_summary(since, now, groups, waiting, working))


def report(since, now, all_projects=False):
    commits, evidence = merged(since)
    failed = False
    try:
        active = sessions()
    except (OSError, ValueError, KeyError, TypeError):
        active = ["Không đọc được danh sách phiên từ Baton."]
        failed = True

    wait_items = pending()
    shift_rows = shifts(since, now, all_projects=all_projects)
    repo_commits = all_repo_commits(since) if all_projects else []
    result_rows = [f"Từ {since:%H:%M ngày %d/%m/%Y} đến {now:%H:%M ngày %d/%m/%Y}"]
    if all_projects:
        reps = recent_reports(since)
        result_rows.extend(["Commit các dự án trong kỳ", *(repo_commits or ["Không có commit mới."])])
        if reps:
            result_rows.extend(["Báo cáo phiên mới trong kỳ", *reps])
    else:
        result_rows.extend(["Commit đã vào main", *(commits or ["Không có commit mới."])])

    note_heading = "Nhật ký ca toàn hệ thống" if all_projects else "Nhật ký ca Baton"
    note_empty = "Không tìm thấy nhật ký ca trong kỳ." if all_projects else "Không tìm thấy nhật ký ca Baton trong kỳ."
    sections = {
        "result": result_rows,
        "waiting": wait_items or ["Không có."],
        "checked": [*verification(since), "Bằng chứng mới", *(evidence or ["Không có tệp mới."])],
        "note": [note_heading, *(shift_rows or [note_empty])],
        "cleanup": ["Phiên còn mở trên Baton", *(active or ["Không còn phiên nào mở."])],
    }
    plain = plain_summary(since, now, active, shift_rows, repo_commits, waiting_all()) if all_projects else ""
    return sections, failed, plain


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--since", help="Giờ địa phương HH:MM hoặc ngày giờ ISO, mặc định 24 giờ qua")
    parser.add_argument("--all-projects", action="store_true", help="Gom commit, báo cáo và nhật ký ca của mọi dự án")
    parser.add_argument("--plain-out", help="Ghi thêm bản tóm tắt đời thường gọn nhẹ ra đường dẫn này (ví dụ cho Thư ký Beta)")
    parser.add_argument("--dry-run", action="store_true", help="In nội dung báo cáo ra stdout, không ghi file")
    args = parser.parse_args()
    now = datetime.now()
    try:
        since = start_time(args.since, now)
    except ValueError:
        parser.error("Mốc giờ không hợp lệ.")
    if since > now:
        parser.error("Mốc giờ ở tương lai.")
    sections, failed, plain = report(since, now, all_projects=args.all_projects)
    if args.dry_run:
        print(plain if (args.all_projects and plain) else json.dumps(sections, ensure_ascii=False, indent=2))
        return int(failed)
    if args.plain_out and plain:
        out_path = Path(args.plain_out).expanduser()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(plain, encoding="utf-8")
    cmd = [sys.executable, str(HOME / "agent-notes/tools/session-report.py"),
           "write", "--source", "night", "--project", "Baton", "--agent", "Baton",
           "--slug", "night", "--title", f"Báo cáo đêm {now:%d/%m/%Y}"]
    for section, rows in sections.items():
        cmd.extend(f"--{section}={row}" for row in rows)
    result = subprocess.run(cmd)
    if result.returncode:
        return result.returncode
    if failed:
        print("Báo cáo thiếu trạng thái phiên Baton.", file=sys.stderr)
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
