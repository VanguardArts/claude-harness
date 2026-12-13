// Project discovery: reconcile the harness's managed registry with what Claude
// Code actually has on disk under ~/.claude/projects/.

import fs from 'node:fs';
import path from 'node:path';
import {
  CLAUDE_PROJECTS_DIR,
  loadConfig,
} from './config.mjs';
import {
  listSessionFiles,
  scanSession,
} from './transcripts.mjs';

// Claude Code encodes a project directory as its absolute path with every
// non-alphanumeric character replaced by '-'. This mirrors that encoding so the
// harness can locate (and, in the future, create) the right transcript folder.
export function encodeProjectPath(cwd) {
  let s = String(cwd).replace(/[^a-zA-Z0-9]/g, '-');
  if (s.length > 200) {
    // Claude truncates to 200 chars and appends a hash of the full path. The hash
    // algorithm is internal, but we rarely need it: transcript `cwd` fields and
    // the registry give us the authoritative path, so we simply note truncation.
    s = s.slice(0, 200);
  }
  return s;
}

function guessName(cwd) {
  const base = path.basename(cwd);
  return base || cwd || 'project';
}

// Read the authoritative cwd from the newest transcript in a project folder.
function deriveCwd(claudeDir) {
  const dir = path.join(CLAUDE_PROJECTS_DIR, claudeDir);
  const files = listSessionFiles(dir);
  for (const f of files) {
    const meta = scanSession(f.file);
    if (meta.cwd) return meta.cwd;
  }
  return null;
}

export function discoverProjects() {
  const cfg = loadConfig();
  const map = new Map(); // claudeDir -> project entry

  // 1. Managed projects from the registry (may have zero transcripts yet).
  for (const p of cfg.projects || []) {
    if (!p || !p.claudeDir) continue;
    map.set(p.claudeDir, {
      claudeDir: p.claudeDir,
      cwd: p.cwd || null,
      name: p.name || (p.cwd ? guessName(p.cwd) : p.claudeDir),
      managed: true,
      pinned: !!p.pinned,
    });
  }

  // 2. Everything Claude Code has on disk.
  let dirs = [];
  try {
    dirs = fs.readdirSync(CLAUDE_PROJECTS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    dirs = [];
  }

  for (const claudeDir of dirs) {
    const files = listSessionFiles(path.join(CLAUDE_PROJECTS_DIR, claudeDir));
    if (files.length === 0) continue;
    const existing = map.get(claudeDir);
    const cwd = existing?.cwd || deriveCwd(claudeDir);
    if (!cwd) continue;
    map.set(claudeDir, {
      claudeDir,
      cwd,
      name: existing?.name || guessName(cwd),
      managed: existing?.managed || false,
      pinned: existing?.pinned || false,
    });
  }

  // Annotate with live info.
  const projects = [];
  for (const [claudeDir, entry] of map) {
    const files = listSessionFiles(path.join(CLAUDE_PROJECTS_DIR, claudeDir));
    let lastAt = null;
    if (files.length) {
      const latest = scanSession(files[0].file);
      lastAt = latest.lastAt || null;
    }
    projects.push({
      ...entry,
      exists: entry.cwd ? fs.existsSync(entry.cwd) : false,
      sessionCount: files.length,
      lastAt,
    });
  }

  // Pinned first, then by recent activity, then name.
  projects.sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    const ta = a.lastAt ? new Date(a.lastAt).getTime() : 0;
    const tb = b.lastAt ? new Date(b.lastAt).getTime() : 0;
    if (tb !== ta) return tb - ta;
    return a.name.localeCompare(b.name);
  });
  return projects;
}

export function listSessions(claudeDir) {
  const dir = path.join(CLAUDE_PROJECTS_DIR, claudeDir);
  const files = listSessionFiles(dir);
  return files.map((f) => {
    const meta = scanSession(f.file);
    return {
      id: f.id,
      file: f.file,
      mtime: f.mtime,
      title: meta.title,
      startedAt: meta.startedAt,
      lastAt: meta.lastAt,
      model: meta.model,
      turns: meta.turns,
      tokensIn: meta.tokensIn,
      tokensOut: meta.tokensOut,
      costUSD: meta.costUSD,
      size: (() => { try { return fs.statSync(f.file).size; } catch { return 0; } })(),
    };
  });
}

export function getSessionFilePath(claudeDir, sessionId) {
  if (!/^[a-zA-Z0-9-]+$/.test(sessionId)) return null; // guard path traversal
  const p = path.join(CLAUDE_PROJECTS_DIR, claudeDir, sessionId + '.jsonl');
  return fs.existsSync(p) ? p : null;
}

export function resolveProject(claudeDir) {
  const all = discoverProjects();
  return all.find((p) => p.claudeDir === claudeDir) || null;
}
