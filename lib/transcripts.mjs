// Read-only parsing of Claude Code transcripts.
//
// Transcripts live at ~/.claude/projects/<encoded-cwd>/<session-id>.jsonl.
// Each line is a JSON object whose `type` field discriminates the record kind.
// The format is *internal* to Claude Code and changes between releases, so every
// access here is defensive: missing fields are tolerated and unparseable lines
// are skipped rather than throwing.

import fs from 'node:fs';
import path from 'node:path';

// Suffixes that mark files Claude set aside rather than the live transcript.
const SKIP_SUFFIX = /\.(orphaned-|superseded-)/;

export function listSessionFiles(claudeDir) {
  let entries;
  try {
    entries = fs.readdirSync(claudeDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith('.jsonl') && !SKIP_SUFFIX.test(e.name))
    .map((e) => {
      const full = path.join(claudeDir, e.name);
      let mtime = 0;
      try { mtime = fs.statSync(full).mtimeMs; } catch {}
      return {
        id: e.name.replace(/\.jsonl$/, ''),
        file: full,
        mtime,
      };
    })
    .sort((a, b) => b.mtime - a.mtime);
  return files;
}

// Lines of a transcript, read synchronously. Session transcripts are small enough
// (typically < a few MB) that a simple in-memory split is fine.
function readLines(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  return raw.split(/\r?\n/);
}

// Extract the text of a message `content`, which may be a string or an array of
// content blocks (text / thinking / tool_use / image).
function contentToText(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
      else if (typeof block.text === 'string') parts.push(block.text);
    }
    return parts.join('\n');
  }
  return '';
}

function firstTimestamp(rec) {
  if (rec.timestamp) return rec.timestamp;
  if (rec.sentAtMs) return new Date(rec.sentAtMs).toISOString();
  if (rec.createdAt) return rec.createdAt;
  return null;
}

function isToolResultUser(rec) {
  // A `user` record whose content is all tool_result blocks (or which carries a
  // toolUseResult marker) represents tool output, not a human prompt.
  const content = rec?.message?.content;
  if (rec?.toolUseResult) return true;
  if (Array.isArray(content) && content.length > 0) {
    return content.every((b) => b && b.type === 'tool_result');
  }
  if (content && content.type === 'tool_result') return true;
  return false;
}

// ---- Metadata scan (used to list sessions without rendering everything) ----
export function scanSession(file) {
  const meta = {
    title: null,
    startedAt: null,
    lastAt: null,
    model: null,
    turns: 0,          // user prompt count
    tokensIn: 0,
    tokensOut: 0,
    costUSD: null,
    cwd: null,
  };
  let firstUser = null;

  for (const line of readLines(file)) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    const t = rec.type;

    if (t === 'user') {
      if (isToolResultUser(rec)) continue;
      const text = contentToText(rec.message?.content).trim();
      meta.turns += 1;
      const ts = firstTimestamp(rec);
      if (!meta.startedAt && ts) meta.startedAt = ts;
      if (ts) meta.lastAt = ts;
      if (!meta.cwd && rec.cwd) meta.cwd = rec.cwd;
      if (firstUser === null && text) firstUser = text;
    } else if (t === 'assistant') {
      const usage = rec.message?.usage;
      if (usage) {
        meta.tokensIn += usage.input_tokens || 0;
        meta.tokensOut += usage.output_tokens || 0;
      }
      if (rec.message?.model) meta.model = rec.message.model;
      const ts = firstTimestamp(rec);
      if (ts) meta.lastAt = ts;
      if (!meta.cwd && rec.cwd) meta.cwd = rec.cwd;
    } else if (t === 'cost-state') {
      if (rec.totalCostUSD != null) meta.costUSD = rec.totalCostUSD;
      else if (rec.totalCostUsd != null) meta.costUSD = rec.totalCostUsd;
    }
  }

  meta.title = firstUser ? firstUser.replace(/\s+/g, ' ').slice(0, 120) : '(empty session)';
  return meta;
}

// ---- Full render (used by the conversation viewer) ----
const MAX_MESSAGES = 500;
const MAX_BLOCK_CHARS = 200000;

export function renderTranscript(file, { maxMessages = MAX_MESSAGES } = {}) {
  const messages = [];
  let truncated = false;

  for (const line of readLines(file)) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    const t = rec.type;

    if (t === 'user') {
      if (isToolResultUser(rec)) {
        // Attach tool-result summary to the most recent assistant message.
        const resultText = summarizeToolResults(rec.message?.content);
        if (resultText) {
          const last = messages[messages.length - 1];
          if (last && last.role === 'assistant' && last.tools) {
            const lastTool = last.tools[last.tools.length - 1];
            if (lastTool && lastTool.result == null) lastTool.result = resultText;
          }
        }
        continue;
      }
      const text = (contentToText(rec.message?.content) || '').trim();
      if (text) messages.push({ role: 'user', ts: firstTimestamp(rec), text });
    } else if (t === 'assistant') {
      pushAssistant(rec, messages);
    } else if (t === 'summary') {
      const summary = contentToText(rec.summary || rec.text || rec.message?.content);
      messages.push({
        role: 'system',
        ts: firstTimestamp(rec),
        text: 'Conversation compacted. ' + summary,
      });
    }

    if (messages.length > maxMessages) {
      truncated = true;
      messages.splice(0, messages.length - maxMessages);
    }
  }
  return { messages, truncated };
}

function pushAssistant(rec, messages) {
  const content = rec?.message?.content;
  const ts = firstTimestamp(rec);
  if (typeof content === 'string') {
    messages.push({ role: 'assistant', ts, text: content });
    return;
  }
  if (!Array.isArray(content)) return;
  const texts = [];
  const tools = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      texts.push(block.text);
    } else if (block.type === 'tool_use' || block.name) {
      tools.push({ name: block.name || block.type, input: summarize(block.input) });
    }
    // 'thinking' blocks are skipped in the default view.
  }
  const text = texts.join('\n').trim();
  if (!text && tools.length === 0) return;
  messages.push({
    role: 'assistant',
    ts,
    text: text || null,
    tools: tools.length ? tools : undefined,
    model: rec.message?.model,
    usage: rec.message?.usage ? {
      in: rec.message.usage.input_tokens || 0,
      out: rec.message.usage.output_tokens || 0,
    } : undefined,
  });
}

function summarize(input) {
  if (input == null) return '';
  let s;
  try { s = typeof input === 'string' ? input : JSON.stringify(input); }
  catch { s = String(input); }
  return s.length > MAX_BLOCK_CHARS ? s.slice(0, MAX_BLOCK_CHARS) + '\u2026' : s;
}

function summarizeToolResults(content) {
  const parts = [];
  const blocks = Array.isArray(content) ? content : [content];
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    if (b.type !== 'tool_result' && b.content == null) continue;
    let s = (typeof b.content === 'string') ? b.content : summarize(b.content);
    if (b.is_error) s = '[error] ' + s;
    parts.push(s);
  }
  return parts.join('\n').trim().slice(0, MAX_BLOCK_CHARS);
}
