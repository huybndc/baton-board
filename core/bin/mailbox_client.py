"""Local Baton mailbox transport for listen.py and mailbox-hook.py."""
import json
import os
from urllib.parse import quote
from urllib.request import Request, urlopen


def post(session_id, action, body):
    base = os.environ.get("BATON_API_URL") or os.environ.get("BATON_URL") or "http://127.0.0.1:6856"
    url = f"{base.rstrip('/')}/api/mailbox/{quote(session_id, safe='')}/{action}"
    req = Request(url, json.dumps(body).encode(), {"Content-Type": "application/json"})
    with urlopen(req, timeout=0.65) as response:
        return json.load(response)


def deliver(session_id, via, emit):
    batch = post(session_id, "receive", {"via": via})
    if not batch["messages"]:
        return False
    text = "\n\n".join(f'Tin của Huy gửi qua Baton:\n{m["text"]}' for m in batch["messages"])
    emit(text)
    post(session_id, "ack", {"receipt": batch["receipt"]})
    return True
