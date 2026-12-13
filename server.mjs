import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';
import { WebSocketServer } from 'ws';
import pty from 'node-pty';
import readline from 'node:readline';

import {
  CLAUDE_HISTORY,
  loadConfig,
  saveConfig,
} from './lib/config.mjs';
import {
  discoverProjects,
  listSessions,
  getSessionFilePath,
  resolveProject,
  encodeProjectPath,
} from './lib/projects.mjs';
import { renderTranscript } from './lib/transcripts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const NODE_MODULES = path.join(__dirname, 'node_modules');

const PORT = process.env.PORT || 4123;
const HOST = process.env.HOST || '127.0.0.1';

const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';

const app = express();
app.use(express.json());

// ---- Vendor xterm.js bundles (served from node_modules so the app works offline) ----
function vendor(route, file) {
  app.get(route, (req, res) => res.sendFile(path.join(NODE_MODULES, file)));
}
vendor('/vendor/xterm.js', '@xterm/xterm/lib/xterm.js');
vendor('/vendor/xterm.css', '@xterm/xterm/css/xterm.css');
vendor('/vendor/fit.js', '@xterm/addon-fit/lib/addon-fit.js');

app.use(express.static(PUBLIC_DIR));

// ---- API: projects ----
app.get('/api/projects', (req, res) => {
  res.json(discoverProjects());
});

app.post('/api/projects', (req, res) => {
  const cwd = (req.body?.cwd || '').trim();
  const name = (req.body?.name || '').trim();
  if (!path.isAbsolute(cwd)) return res.status(400).json({ error: 'cwd must be an absolute path' });
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    return res.status(400).json({ error: 'directory does not exist: ' + cwd });
  }
  const cfg = loadConfig();
  const claudeDir = encodeProjectPath(cwd);
  const existing = (cfg.projects || []).find((p) => p.claudeDir === claudeDir);
  const entry = existing || { claudeDir, cwd };
  entry.cwd = cwd;
  if (name) entry.name = name;
  if (!existing) cfg.projects.push(entry);
  saveConfig(cfg);
  res.json(resolveProject(claudeDir));
});

app.delete('/api/projects/:claudeDir', (req, res) => {
  const cfg = loadConfig();
  cfg.projects = (cfg.projects || []).filter((p) => p.claudeDir !== req.params.claudeDir);
  saveConfig(cfg);
  res.json({ ok: true });
  // Note: this only unregisters the project; Claude Code transcripts are untouched.
});

app.post('/api/projects/:claudeDir/pin', (req, res) => {
  const cfg = loadConfig();
  let p = (cfg.projects || []).find((x) => x.claudeDir === req.params.claudeDir);
  if (!p) {
    const entry = resolveProject(req.params.claudeDir);
    if (!entry) return res.status(404).json({ error: 'project not found' });
    p = { claudeDir: entry.claudeDir, cwd: entry.cwd, name: entry.name };
    cfg.projects.push(p);
  }
  p.pinned = !p.pinned;
  saveConfig(cfg);
  res.json({ ok: true, pinned: p.pinned });
});

// ---- API: sessions ----
app.get('/api/projects/:claudeDir/sessions', (req, res) => {
  const cfg = loadConfig();
  const sessions = listSessions(req.params.claudeDir);
  for (const s of sessions) {
    const side = cfg.sessions?.[s.id] || {};
    if (side.title) s.title = side.title;
    s.pinned = !!side.pinned;
  }
  sessions.sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    return (b.lastAt || '').localeCompare(a.lastAt || '');
  });
  res.json(sessions);
});

app.get('/api/projects/:claudeDir/sessions/:sessionId', (req, res) => {
  const file = getSessionFilePath(req.params.claudeDir, req.params.sessionId);
  if (!file) return res.status(404).json({ error: 'session not found' });
  const { messages, truncated } = renderTranscript(file);
  res.json({ id: req.params.sessionId, messages, truncated });
});

app.get('/api/projects/:claudeDir/sessions/:sessionId/export', (req, res) => {
  const file = getSessionFilePath(req.params.claudeDir, req.params.sessionId);
  if (!file) return res.status(404).json({ error: 'session not found' });
  const { messages } = renderTranscript(file, { maxMessages: 100000 });
  const lines = [];
  for (const m of messages) {
    if (m.role === 'user') lines.push('## You\n' + m.text);
    else if (m.role === 'assistant') {
      lines.push('## Claude' + (m.model ? ' (' + m.model + ')' : ''));
      if (m.text) lines.push(m.text);
      for (const t of (m.tools || [])) lines.push('[tool] ' + t.name + ': ' + t.input);
    } else if (m.role === 'system') lines.push('## ' + m.text);
    lines.push('');
  }
  const text = lines.join('\n');
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.sessionId}.md"`);
  res.send(text);
});

app.post('/api/sessions/:sessionId/title', (req, res) => {
  const cfg = loadConfig();
  const title = (req.body?.title || '').trim().slice(0, 200);
  if (!cfg.sessions[req.params.sessionId]) cfg.sessions[req.params.sessionId] = {};
  cfg.sessions[req.params.sessionId].title = title || undefined;
  saveConfig(cfg);
  res.json({ ok: true });
});

app.post('/api/sessions/:sessionId/pin', (req, res) => {
  const cfg = loadConfig();
  if (!cfg.sessions[req.params.sessionId]) cfg.sessions[req.params.sessionId] = {};
  cfg.sessions[req.params.sessionId].pinned = !cfg.sessions[req.params.sessionId].pinned;
  saveConfig(cfg);
  res.json({ ok: true, pinned: cfg.sessions[req.params.sessionId].pinned });
});

// ---- API: cross-project search (fast path over ~/.claude/history.jsonl) ----
app.get('/api/search', (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json({ results: [] });
  const needle = q.toLowerCase();
  const results = [];
  let count = 0;
  if (fs.existsSync(CLAUDE_HISTORY)) {
    const stream = fs.createReadStream(CLAUDE_HISTORY, { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (count >= 500) { rl.close(); return; }
      if (!line.trim()) return;
      let rec; try { rec = JSON.parse(line); } catch { return; }
      const text = (rec.display || '').toLowerCase();
      if (!text.includes(needle)) return;
      const project = rec.project || '';
      results.push({
        display: rec.display,
        project,
        claudeDir: encodeProjectPath(project),
        sessionId: rec.sessionId,
        timestamp: rec.timestamp,
      });
      count++;
    });
    rl.on('close', () => res.json({ results }));
  } else {
    res.json({ results });
  }
});

// ---- Terminal over WebSocket (node-pty + xterm.js) ----
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  let proc = null;
  let alive = true;

  const send = (obj) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj)); };

  const kill = () => { if (proc) { try { proc.kill(); } catch {} proc = null; } };

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === 'spawn') {
      if (proc) return kill(); // one terminal per connection
      const mode = msg.mode || 'shell';
      const claudeDir = msg.claudeDir;
      const sessionId = msg.sessionId;
      const extraArgs = Array.isArray(msg.extraArgs) ? msg.extraArgs.filter(Boolean) : [];

      const project = claudeDir ? resolveProject(claudeDir) : null;
      const cwd = msg.cwd || project?.cwd;
      if (!cwd || !fs.existsSync(cwd)) {
        return send({ type: 'error', error: 'Project directory not found: ' + (cwd || '(none)') });
      }

      let cmd, args;
      if (mode === 'shell') {
        cmd = process.env.SHELL || '/bin/bash';
        args = ['-l'];
      } else {
        cmd = CLAUDE_BIN;
        if (mode === 'resume' && sessionId) args = ['--resume', sessionId, ...extraArgs];
        else if (mode === 'continue') args = ['--continue', ...extraArgs];
        else args = [...extraArgs];
      }

      try {
        proc = pty.spawn(cmd, args, {
          name: 'xterm-256color',
          cols: msg.cols || 120,
          rows: msg.rows || 30,
          cwd,
          env: { ...process.env, TERM: 'xterm-256color' },
        });
        proc.onData((data) => { if (alive) send({ type: 'output', data }); });
        proc.onExit(({ exitCode }) => { send({ type: 'exit', exitCode }); kill(); });
        send({ type: 'spawned', cwd, prompt: `$ ${cmd} ${args.join(' ')}` });
      } catch (e) {
        kill();
        send({ type: 'error', error: 'Failed to spawn: ' + e.message });
      }
    } else if (msg.type === 'input') {
      if (proc) proc.write(String(msg.data || ''));
    } else if (msg.type === 'resize') {
      if (proc) { try { proc.resize(msg.cols || 120, msg.rows || 30); } catch {} }
    }
  });

  ws.on('close', () => { alive = false; kill(); });
  ws.on('error', () => { alive = false; kill(); });
});

server.listen(PORT, HOST, () => {
  console.log(`Claude Harness running at http://${HOST}:${PORT}`);
  console.log('  claude binary:', CLAUDE_BIN);
});
