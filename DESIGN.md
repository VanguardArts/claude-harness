# Claude Harness — Design

A local-first harness that gives Claude Code a Bionic-style project/conversation manager
with separate, per-project histories. This document describes the architecture and the
decisions behind it.

## Goals

1. **Manage projects**, not just sessions — grouped, named, pinnable folders.
2. **Separate conversation histories per project** — browse, read, search, resume.
3. **Never corrupt Claude Code's data** — the harness is strictly read-only over
   `~/.claude/`; its own state lives elsewhere.
4. **Full interactive Claude** — reuse the real CLI/TUI rather than reimplementing it.

## Architecture

```
┌────────────────────────────  Browser (localhost)  ────────────────────────────┐
│  index.html + app.js + styles.css                                             │
│   · three panes: Projects │ Conversations │ Transcript / Terminal (tabs)       │
│   · xterm.js (vendored from node_modules) renders the embedded PTY             │
└───────────────▲──────────────────────────────▲────────────────────────────────┘
                │ fetch JSON API                 │ WebSocket (terminal bytes)
┌───────────────┴──────────────────────────────┴────────────────────────────────┐
│  server.mjs   (Express + ws)                                                  │
│   · REST: /api/projects, /api/projects/:id/sessions, .../, /api/search        │
│   · WS  : /ws  — spawn/resize/write a node-pty, stream output                 │
└───────┬──────────────────────────────┬────────────────────────────────────────┘
        │ read-only                    │ spawn
┌───────▼───────────────────────┐   ┌──▼──────────────────────────────┐
│  ~/.claude/projects/*/*.jsonl │   │  claude [--resume id | --continue]│
│  ~/.claude/history.jsonl      │   │  (interactive TUI in the PTY)    │
└───────────────────────────────┘   └──────────────────────────────────┘
        ▲
┌───────┴───────────────────────┐
│ ~/.claude-harness/config.json │   (harness's own annotations: names,
└───────────────────────────────┘    pins, registered projects, titles)
```

## Components

| File | Responsibility |
| --- | --- |
| `server.mjs` | HTTP + WebSocket server, CLI spawn orchestration, vendor routes. |
| `lib/config.mjs` | Load/save the harness registry (`~/.claude-harness/config.json`). |
| `lib/projects.mjs` | Discover projects from disk + registry, session listing, path mapping. |
| `lib/transcripts.mjs` | Read-only JSONL parsing: metadata scan and full message render. |
| `public/*` | Vanilla-JS frontend (no build step); xterm bundled from `node_modules`. |

## Data model

### Single source of truth: Claude Code's transcripts

Conversation history is **not duplicated**. The harness maps Claude's layout directly:

- Project folder: `cwd` with every non-alphanumeric character replaced by `-`
  (e.g. `/home/user/my-app` → `-home-user-my-app`). Implemented in `encodeProjectPath()`.
- Session: one `<session-id>.jsonl` file per project folder.
- Each transcript line is a JSON object discriminated by `type`:
  - `user` → human message (`message.content` is text or content blocks)
  - `assistant` → model reply (`message.content` is an array of `text`/`tool_use` blocks,
    plus `usage` tokens and `model`)
  - `cost-state`, `api-request`, `session-owner`, etc. → internal records, ignored.

Because the encoded folder name is **lossy** (can't be reversed unambiguously), the
authoritative `cwd` is read from the transcript itself. We use the **first** `cwd` seen
(the launch directory), because Claude Code updates `cwd` if you `cd` mid-session — the
last value can be a transient scratch directory.

### Harness sidecar (`config.json`)

Only human-friendly state that Claude doesn't need to know about:

```jsonc
{
  "projects": [ { "claudeDir": "-home-user-my-app", "cwd": "/home/user/my-app",
                  "name": "My App", "pinned": true } ],
  "sessions": { "<session-id>": { "title": "…", "pinned": false } }
}
```

This keeps title/pin edits and project registration from ever touching Claude's files.

## Decoded transcript format

`renderTranscript()` returns a normalized, version-agnostic message list:

```js
{ id, messages: [
    { role: 'user',      ts, text },
    { role: 'assistant', ts, text, tools: [{ name, input, result? }], model, usage },
    { role: 'system',    ts, text }            // compaction note
  ], truncated }
```

Tool results are folded onto their originating `tool_use` card so the timeline stays
readable; oversized blocks are capped to keep responses small.

## Terminal / resume flow

1. Client opens a WebSocket to `/ws` and sends `{ type:'spawn', mode, claudeDir, sessionId, extraArgs }`.
2. Server resolves the project's `cwd` (from the registry or transcript), then spawns a
   `node-pty`:
   - `shell` → `$SHELL -l` (user's shell, landed in the project dir)
   - `claude` → `claude` (new session)
   - `resume` → `claude --resume <id> [extraArgs]`
   - `continue` → `claude --continue [extraArgs]`
3. `pty.onData` is forwarded to the browser as `{ type:'output', data }`; keystrokes and
   resizes flow back over the same socket.

Resuming reuses Claude Code's own session resolution (`--resume <id>` searches the project,
its git worktrees, then every project on the machine), so the harness doesn't need to
reimplement session identity.

## Security

- Binds to `127.0.0.1` by default — not exposed to the network.
- The terminal executes `claude` (or `$SHELL`) *as the local user*; this is intentionally
  equivalent to running the CLI from your own terminal.
- `getSessionFilePath()` validates the session id against a strict character class to
  prevent path traversal.
- The markdown renderer HTML-escapes everything before applying lightweight inline
  formatting, so model output cannot inject scripts.

## Design decisions & trade-offs

- **Read Claude's JSONL instead of maintaining a parallel DB** → no drift, no double
  sources of truth; cost is coupling to an unstable format, mitigated by defensive parsing.
- **Reuse the CLI via PTY instead of reimplementing the agent** → full fidelity (permissions,
  tools, slash commands) and zero duplication of Claude Code's logic.
- **Synchronous line reads vs. streaming** → transcripts are small enough (typically < a
  few MB) that `readFileSync` + split is simpler and avoids an async cascade; revisit if
  sessions grow into tens of MB.
- **Vendored xterm.js via npm** rather than a CDN → the app works offline and pins versions.

## Future work

- Full-text search across transcript bodies (indexed), not just `history.jsonl` prompts.
- File watching (chokidar) to live-update project/session lists.
- A native chat mode using `claude -p --output-format stream-json` for non-interactive
  sessions without a full terminal.
- Cost dashboards aggregated from `cost-state` records.
- Session branching/renaming driven through the CLI's `/rename` and `/branch`.
