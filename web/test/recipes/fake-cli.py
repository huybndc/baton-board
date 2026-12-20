#!/usr/bin/python3
"""A terminal peer for the disposable Baton core. Never execute the prompt."""
import json
import os
import sys

if not os.environ.get("MULMOTERMINAL_SESSION_ID"):
    sys.exit(0)  # e.g. a quota or installation probe, not a terminal session


def record(event):
    with open(os.environ["RECIPE_CALLS"], "a", encoding="utf-8") as log:
        print(json.dumps({"session": os.environ["MULMOTERMINAL_SESSION_ID"],
                          "event": event}), file=log)


record("started")
if sys.argv[-1].startswith("recipe-permission "):
    action = sys.argv[-1].removeprefix("recipe-permission ")
    print(f"$ {action}\nWaiting for your approval. Enter to confirm.", flush=True)
    if sys.stdin.readline() != "\n":
        sys.exit(1)
    record("approved")
    print("\033[2J\033[HRecipe decision received", flush=True)
else:
    print("Recipe fake ready", flush=True)
for line in sys.stdin:
    print("Recipe fake received", flush=True)
