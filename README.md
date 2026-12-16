# Claude Harness

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

A local, Bionic-style project & session manager for [Claude Code](https://code.claude.com/),
with **separate, per-project conversation histories**.

It wraps the `claude` CLI (read-only) and gives you a browser UI to:

- **Browse projects** — everything Claude Code has on disk, plus folders you register yourself.
- **Read every conversation** — each project keeps its own separate history, rendered as a
  clean chat (markdown, tool calls, cost/model).
- **Resume / fork / continue** — reopen any past session, or start fresh, in a real
  interactive terminal (node-pty + xterm.js).
- **Search** past prompts across all projects.
- **Export** any session as Markdown.

## Screenshots

Projects and their separate, per-project conversation histories:

![Claude Harness projects and conversations](screenshots/overview.png)

Reading a full conversation — markdown, model + token usage, and collapsible tool-call cards:

![Claude Harness transcript](screenshots/transcript.png)

## Install

There are no prebuilt installers; it runs from source on Node.js.

```bash
git clone https://github.com/VanguardArts/claude-harness.git
cd claude-harness
npm install
npm start          # -> http://127.0.0.1:4123
```

Then open http://127.0.0.1:4123 in your browser.

> Requires Node 22+ and the `claude` CLI on your `PATH`.

## How it works

Claude Code already stores every session as a JSONL transcript at:

```
~/.claude/projects/<encoded-cwd>/<session-id>.jsonl
```

The harness **reads** those files — it never writes to `~/.claude/`, so it can't corrupt
your history. The only thing it persists itself is `~/.claude-harness/config.json`, which
holds lightweight annotations (registered projects, friendly names, pins, renamed titles).

When you click **Resume**, the harness launches `claude --resume <session-id>` in that
project's directory inside an embedded terminal. Because it's the real Claude Code TUI,
you get full interactivity: permissions, tool approvals, slash commands, everything.

## Features

| Pane | What it does |
| --- | --- |
| **Projects** | Pinned/active projects, session counts, `+ Add project` to register a folder with a friendly name. Removing a project only unregisters it — transcripts are untouched. |
| **Conversations** | Session list per project (model, token estimate, last activity). Click to read the full transcript. |
| **Transcript** | User/assistant messages with markdown, collapsible tool-call cards, model + token usage. **Export .md** / **Resume** / **Fork** actions. |
| **Terminal** | Interactive PTY. Buttons to open a plain shell, a new Claude session, or resume/continue the selected conversation. |

## Configuration

Environment variables (all optional):

| Var | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4123` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address (keep on localhost) |
| `CLAUDE_BIN` | `claude` | Path/name of the Claude Code binary |

## Notes & limitations

- **Transcript format is internal** to Claude Code and changes between releases. The parser
  is intentionally defensive: unrecognized or missing fields are skipped, never fatal. If
  Anthropic changes the format, the viewer degrades gracefully rather than crashing.
- **Search** currently runs over `~/.claude/history.jsonl` (your typed prompts). Full-text
  search across transcript bodies is a planned enhancement.
- **Flags don't persist across resume.** When you resume, pass non-persisted flags again in
  the "Extra flags" field (e.g. `--add-dir ../shared`, `--mcp-config`, `--settings`). This
  mirrors Claude Code's own behavior.
- **Fork** adds `--fork-session`, creating a new session ID instead of reusing the original.
- Long sessions are truncated in the viewer to the most recent ~500 messages (the full file
  is still used for export and for Claude itself).

## Uninstall

Stop the server (<kbd>Ctrl</kbd>+<kbd>C</kbd>) and delete the `claude-harness`
folder. To also remove your registered projects, friendly names, pins and
renamed titles, delete `~/.claude-harness`.

Your Claude Code conversations live in `~/.claude/` and are not affected. Do
not delete that folder unless you want to lose them.

## License

[MIT](LICENSE) © 2026 [Vanguard Arts SRL](https://vanguardarts.vip/).

## Vanguard Arts

Claude Harness is made by **Vanguard Arts SRL**.

- **Website:** https://vanguardarts.vip/
- **Contact and support:** https://vanguardarts.vip/contact
