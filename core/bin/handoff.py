#!/usr/bin/env python3
"""Transfer this conductor to a new agent/account or an existing Baton head."""
import argparse
import json
import os
import sys
import urllib.request
import urllib.error


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--from', dest='source', default=os.environ.get('BATON_SESSION_ID'))
    p.add_argument('--to', required=True, help='agent[:account] or session UUID')
    p.add_argument('--kind', choices=('dialog', 'terminal'), default='dialog', help='Transport for a new head')
    p.add_argument('--cwd', default=os.getcwd())
    p.add_argument('--name', default='Agent', help='Name of the calling agent')
    p.add_argument('--note', help='Additional context known only to this session')
    p.add_argument('--base', default=os.environ.get('BATON_API_URL', 'http://127.0.0.1:6856'))
    args = p.parse_args()
    if not args.source:
        p.error('--from must be your actual session id outside Baton')
    body = {'openedBy': {'agent': args.name, 'sessionId': args.source}, 'cwd': args.cwd}
    agent, sep, account = args.to.partition(':')
    if agent in ('auto', 'claude', 'antigravity', 'codex', 'copilot'):
        body['agent'] = agent
        body['kind'] = args.kind
        if sep:
            body['account'] = account
    else:
        body['sessionId'] = args.to
    if args.note:
        body['note'] = args.note
    req = urllib.request.Request(f'{args.base.rstrip("/")}/api/head/{args.source}/handoff',
                                 data=json.dumps(body).encode(), headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            result = json.load(r)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result.get('briefDelivered') else 2
    except urllib.error.HTTPError as e:
        print(e.read().decode(), file=sys.stderr)
        return 1
    except urllib.error.URLError as e:
        print(str(e), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
