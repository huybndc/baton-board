#!/usr/bin/env python3
"""Wait for Huy's next message, then print it and wake the calling session."""
import argparse
import time
from urllib.error import HTTPError
from mailbox_client import deliver


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("session_id")
    args = parser.parse_args()
    while True:
        try:
            if deliver(args.session_id, "listen", lambda text: print(text, flush=True)):
                return
        except HTTPError as error:
            if error.code < 500:
                parser.exit(1, f"Baton: HTTP {error.code}\n")
        except OSError:
            pass  # Core can restart while a session waits.
        time.sleep(2)


if __name__ == "__main__":
    main()
