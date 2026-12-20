# Baton watcher: costs no tokens while workers run. Exits (waking the orchestrator) as soon as any
# watched session needs approval, hits an error, or finishes its turn; prints what changed.
import json
import os
import re
import sys
import time
import urllib.request

B = os.environ.get("BATON_API_URL") or os.environ.get("BATON_URL", "http://127.0.0.1:6856")
POLL = float(os.environ.get("BATON_POLL_SECONDS", "20"))
DONE_LINES = 12
UNSEEN_MS = 120_000

ANSI = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])")
# Frames, live widgets and mode footers around an agent's words (same filter as src/screen.ts).
NOISE = [
    re.compile(p, flags)
    for p, flags in (
        (r"^[\s\u2500-\u259f]+$", 0),
        (r"^[-=_\s]+$", 0),
        (r"^\s*[╭╰┌└╔╚][─━═]", 0),
        (r"^\s*[✻✽✶✳✢\u2801-\u28ff]\s", 0),
        (r"^\s*[*·] \S+… \(", 0),
        (r"^\s*○ Thought for ", 0),
        (r"auto mode|shift\+tab to cycle|esc to (cancel|interrupt)|\? for shortcuts|ctrl\+o to expand|Tip: ", re.I),
        (r"^\s*[❯>]\s*$", 0),
        (r"/effort|· Gemini \d|Press up to edit queued|alt\+m to send", 0),
    )
]


def clean(screen):
    """The screen's text without CLI frames; indentation is kept."""
    lines = []
    for line in ANSI.sub("", screen).replace("\r", "").split("\n"):
        line = re.sub(r"\s*[│┃║]\s*$", "", re.sub(r"^(\s*)[│┃║] ?", r"\1", line)).rstrip()
        if line.strip() and not any(p.search(line) for p in NOISE):
            lines.append(line)
    return lines


def get(path):
    with urllib.request.urlopen(B + path, timeout=15) as r:
        return json.loads(r.read())


def closing_words(i, fallback):
    """The end of a finished session's screen, where the agent leaves its short report."""
    try:
        return clean(get(f"/api/terminal/{i}/screen?history=200")["screen"])[-DONE_LINES:] or fallback
    except Exception:  # noqa: BLE001
        return fallback


def settled(s):
    """Old enough that a session never seen working has finished its turn before the watch began."""
    created = s.get("createdAt_ms")
    return created is not None and time.time() * 1000 - created >= UNSEEN_MS


def main(ids, started=False):
    deadline = time.time() + 55 * 60
    seen_working = set(ids) if started else set()
    quiet = {}  # id -> consecutive polls not working; "done" needs 2 in a row (a turn can pause briefly)
    while time.time() < deadline:
        try:
            rows = {s["id"]: s for s in get("/api/sessions/active?detail=1")["sessions"]}
        except Exception as e:  # noqa: BLE001
            print("watcher: core unreachable:", e)
            time.sleep(30)
            continue
        events = []
        for i in ids:
            s = rows.get(i)
            if s is None or s.get("ended") or s.get("live") is False:
                events.append((i, "gone", []))
                continue
            if s["state"] == "working" or (s.get("activity") or {}).get("kind") == "background":
                seen_working.add(i)
                quiet[i] = 0
            else:
                quiet[i] = quiet.get(i, 0) + 1
            if s["attention"]:
                events.append((i, s["attention"], s["tail"]))
            elif s.get("kind") == "dialog":
                if s.get("turnComplete"):
                    events.append((i, "done", s["tail"]))
            elif quiet[i] >= 2 and (i in seen_working or settled(s)):
                events.append((i, "done", closing_words(i, s["tail"])))
        if events:
            for i, kind, tail in events:
                print(f"== {i[:8]} {kind}")
                for line in tail:
                    print("   |", line[:160])
            return
        time.sleep(POLL)
    print("watcher: timeout, all still working")


if __name__ == "__main__":
    main(sys.argv[1:])
