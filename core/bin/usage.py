#!/usr/bin/env python3
"""Token usage of agent conversations, from the agents' own local records (no API calls).

  usage.py agy <conversation-id>        Antigravity: sums gen_metadata usage (fields 1.4.*)
  usage.py agy-since <epoch-seconds>    every Antigravity conversation created after that time
  usage.py claude <session-id> <cwd>    Claude Code: sums message.usage in the transcript JSONL
"""
import glob
import json
import os
import re
import sqlite3
import sys

AGY = os.path.expanduser("~/.gemini/antigravity-cli/conversations")


def varint(b, i):
    r = s = 0
    while True:
        x = b[i]
        i += 1
        r |= (x & 0x7F) << s
        s += 7
        if not x & 0x80:
            return r, i


def fields(b, path=(), depth=0, out=None):
    out = [] if out is None else out
    i = 0
    try:
        while i < len(b):
            key, i = varint(b, i)
            f, wt = key >> 3, key & 7
            if f == 0:
                return out
            if wt == 0:
                v, i = varint(b, i)
                out.append((path + (f,), v))
            elif wt == 2:
                n, i = varint(b, i)
                if depth < 6:
                    fields(b[i:i + n], path + (f,), depth + 1, out)
                i += n
            elif wt == 1:
                i += 8
            elif wt == 5:
                i += 4
            else:
                return out
    except Exception:
        pass
    return out


def agy(conv):
    tot = {"input": 0, "output": 0, "thinking": 0, "cache_read": 0, "generations": 0}
    db = sqlite3.connect(f"{AGY}/{conv}.db")
    for (data,) in db.execute("select data from gen_metadata"):
        f = dict((p, v) for p, v in fields(data) if p[:2] == (1, 4))
        if not f:
            continue
        tot["generations"] += 1
        tot["input"] += f.get((1, 4, 2), 0)
        tot["output"] += f.get((1, 4, 3), 0)
        tot["thinking"] += f.get((1, 4, 9), 0)
        tot["cache_read"] += f.get((1, 4, 5), 0)
    tot["total"] = tot["input"] + tot["output"] + tot["thinking"]
    return tot


def claude(sid, cwd):
    path = os.path.join(os.path.expanduser("~/.claude/projects"), re.sub(r"[^A-Za-z0-9]", "-", cwd), f"{sid}.jsonl")
    tot = {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "messages": 0}
    seen = set()
    for line in open(path, encoding="utf-8"):
        try:
            e = json.loads(line)
        except ValueError:
            continue
        m = e.get("message") or {}
        u = m.get("usage")
        if e.get("type") != "assistant" or not u or m.get("id") in seen:
            continue
        seen.add(m.get("id"))
        tot["messages"] += 1
        tot["input"] += u.get("input_tokens", 0)
        tot["output"] += u.get("output_tokens", 0)
        tot["cache_read"] += u.get("cache_read_input_tokens", 0)
        tot["cache_write"] += u.get("cache_creation_input_tokens", 0)
    tot["total"] = tot["input"] + tot["output"] + tot["cache_read"] + tot["cache_write"]
    return tot


if __name__ == "__main__":
    kind = sys.argv[1]
    if kind == "agy":
        print(json.dumps(agy(sys.argv[2])))
    elif kind == "agy-since":
        since = float(sys.argv[2])
        for p in sorted(glob.glob(f"{AGY}/*.db"), key=os.path.getmtime):
            st = os.stat(p)
            if st.st_mtime >= since:
                cid = os.path.basename(p)[:-3]
                print(cid, json.dumps(agy(cid)))
    elif kind == "claude":
        print(json.dumps(claude(sys.argv[2], sys.argv[3])))
