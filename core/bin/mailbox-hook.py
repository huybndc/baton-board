#!/usr/bin/env python3
"""Claude Code command hook. No pending mail or no Baton: no output."""
import json
import signal
import sys
from mailbox_client import deliver


def timed_out(*_):
    raise TimeoutError()


def main():
    signal.signal(signal.SIGALRM, timed_out)
    signal.setitimer(signal.ITIMER_REAL, 0.85)
    try:
        event = json.load(sys.stdin)
        name = event.get("hook_event_name")
        session = event.get("session_id")
        if name not in ("SessionStart", "UserPromptSubmit", "PostToolUse", "Stop") or not isinstance(session, str) or not session:
            return

        def emit(text):
            if name == "Stop":
                result = {"decision": "block", "reason": text}
            else:
                result = {"hookSpecificOutput": {"hookEventName": name, "additionalContext": text}}
            print(json.dumps(result, ensure_ascii=False), flush=True)

        deliver(session, "hook", emit)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        pass
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)


if __name__ == "__main__":
    main()
