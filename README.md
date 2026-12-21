**English** | [Tiếng Việt](README.vi.md)

# Baton

**A local board for running several models[^models] side by side, with quota-aware hand-offs.** The interface is in Vietnamese only for now[^lang].

![Baton - Run multiple coding agents with quota-aware hand-offs](baton-cover.png)

## Background
Every account has its own 5-hour and weekly quota. Baton does the three steps that take more time than the work itself:
- **Pick the agent:** take one that still has quota. When an agent hits its limit, the work moves to the next.
- **Open the session:** in the right folder, in its own git worktree if needed, then keep an eye on it.
- **Check the result:** against your "done when" list before calling it finished.

![Baton overview - quota hand-off from Claude Code to Codex](baton-board.png)

## Features
- **One board for many agents:** chat dialogs or full terminals for `claude`, `codex`, `agy`, `copilot`, plus any open **ACP** CLI (such as OpenCode for DeepSeek, OpenRouter, Ollama, or Gemini CLI) added from Settings.
- **External desktop heads:** shows live local status, last message snippet, and one-click window focus (Linux X11 / macOS) for external Claude or Antigravity sessions coordinating workers on the board.
- **Quota-aware picking:** reads each agent's 5-hour and weekly usage and picks by an order you set per role (worker, review, head). Custom ACP agents run via your own API keys without 5-hour/weekly ceilings.
- **Quota-limited accounts:** give an account a ceiling. Baton stops opening work on it below the ceiling and stops running sessions before it is passed.
- **Head and workers:** a head session plans a job and opens up to 4 worker sessions. Workers report back through a mailbox.
- **Acceptance checks:** each session can carry "done when" items and evidence files. Baton verifies them, and an independent review must come from a different agent than the worker's.
- **Phone-friendly:** works over a weak mobile connection with resumable streams, a compressed API and optional push notices via ntfy.
- **Remote host (optional):** run light jobs on a VM or dev environment over SSH.

## Quick start
- **Requires:** Linux or macOS, Node.js 24+, tmux, git and at least one agent CLI installed.
- **Sign-in:** sign in from Baton's Settings.

```bash
git clone https://github.com/huybndc/baton-board.git
cd baton-board/web && npm ci && npm run build
cd ../core && npm start
```
Open http://127.0.0.1:6856.

## Configuration
- **State folder:** `~/.mulmoterminal/`[^mulmo].
- **Policy:** `baton-policy.json` in that folder, minimal example:

```json
{
  "agents": { "claude": { "threshold": 90 }, "codex": { "threshold": 80 } },
  "accounts": [
    { "agent": "claude", "id": "work", "label": "Work", "home": "~/.claude-work", "quotaLimited": true }
  ],
  "roleOrder": { "worker": ["codex", "claude", "antigravity", "copilot"] }
}
```

| Variable | Use |
|---|---|
| `PORT`, `HOST` | Listen address (default `127.0.0.1:6856`) |
| `BATON_HOME` | State folder (default `~/.mulmoterminal`) |
| `BATON_ALLOWED_HOSTS` | Extra host names allowed to reach the board, for example a Tailscale name |
| `GROQ_API_KEY` | Optional short summaries of session changes |

Full API: [`docs/BATON-API.md`](docs/BATON-API.md) (Vietnamese).

## Mockup review (optional)
- Run [Prompting](https://github.com/huybndc/prompting-ui-mcp#add-studio) on port 3000. For another port, set `BATON_PROMPTING_PORT` in Baton.
- An agent connected to `prompting-studio` saves mockups in `UI_LAB_DIR/<project>/<feature>/` automatically. Set `UI_LAB_DIR` in Prompting only to change the default folder (`~/Desktop/UI Lab`).
- For remote review via `tailscale serve`, add your login to `approvers` and Baton's hostname and port to `allowedHosts` in Prompting's `.studio/mockup-auth.json`.

## Safety
- **Permissions:** Baton runs agents with your user's permissions.
- **Where to run it:** on loopback or behind a private network such as Tailscale. Never expose it to the internet.
- **Access from another device:** through a proxy such as `tailscale serve` it needs a password. The password can only be set on the machine that runs Baton. Each device stays signed in for 30 days, and repeated wrong passwords lock sign-in for a while.
- **Agent accounts:** every agent CLI runs under its provider's own terms; use accounts you are entitled to use.

## Contributing
Issues and pull requests are welcome; sign your commits off (`git commit -s`, DCO).

## Development
```bash
cd core && npm test && npm run typecheck
cd web && npm test
```

## Credits
- [MulmoTerminal](https://github.com/receptron/mulmoterminal) by Receptron (MIT): the project Baton started from.
- [Orca](https://github.com/stablyai/orca) (MIT): chat styling.
- [Lucide](https://lucide.dev) (ISC): icons.
- [Geist](https://github.com/vercel/geist-font) (OFL): fonts.

Details in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Author
Quang Huy Dao at Chung-Ang University - huybndc@gmail.com

## License
[Apache License 2.0](LICENSE)

[^models]: Tested so far with Claude, Codex, Antigravity and Copilot.
[^lang]: An English interface is planned.
[^mulmo]: The name comes from MulmoTerminal, which Baton grew out of.
