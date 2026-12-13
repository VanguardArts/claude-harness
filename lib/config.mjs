// Registry for the harness's *own* lightweight state.
//
// The harness never writes to Claude Code's storage (~/.claude/...). It only
// READS transcripts. Persisted state here is limited to:
//   - which projects the user wants to track (with friendly names / pin order)
//   - sidecar session titles/pins keyed by session id (Claude's JSONL is left untouched)
//
// This keeps Claude Code's files the single source of truth for history, while
// giving the UI a place to keep human-friendly annotations.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HOME = os.homedir();

export const CLAUDE_DIR = path.join(HOME, '.claude');
export const CLAUDE_PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects');
export const CLAUDE_HISTORY = path.join(CLAUDE_DIR, 'history.jsonl');
export const HARNESS_DIR = path.join(HOME, '.claude-harness');
export const CONFIG_PATH = path.join(HARNESS_DIR, 'config.json');

const DEFAULT_CONFIG = () => ({ projects: [], sessions: {} });

export function ensureHarnessDir() {
  fs.mkdirSync(HARNESS_DIR, { recursive: true });
}

export function loadConfig() {
  const cfg = DEFAULT_CONFIG();
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      Object.assign(cfg, raw);
    }
  } catch (e) {
    // Corrupt config: fall back to defaults rather than crashing.
    console.error('[config] failed to load config.json, using defaults:', e.message);
  }
  if (!Array.isArray(cfg.projects)) cfg.projects = [];
  if (typeof cfg.sessions !== 'object' || cfg.sessions === null) cfg.sessions = {};
  return cfg;
}

export function saveConfig(cfg) {
  ensureHarnessDir();
  fs.writeFileSync(
    CONFIG_PATH,
    JSON.stringify(cfg, null, 2),
    { mode: 0o600 },
  );
}
