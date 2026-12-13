/* Claude Harness frontend — Bionic-style project & conversation manager. */
(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);

  const state = {
    projects: [],
    sessions: [],
    project: null,      // selected project entry
    session: null,      // selected session id
  };

  /* ---------------- Markdown (mini renderer, HTML-escaped) ---------------- */
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function inlineMd(s) {
    s = escapeHtml(s);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) => {
      if (/^https?:\/\//i.test(u)) return '<a href="' + u + '" target="_blank" rel="noopener">' + t + '</a>';
      return m;
    });
    return s;
  }

  function mdToHtml(src) {
    const lines = String(src || '').split('\n');
    const out = [];
    let i = 0;
    let inCode = false, codeBuf = [], codeLang = '';
    let listType = null;

    const flushList = () => { if (listType) { out.push('</' + listType + '>'); listType = null; } };

    const closeCode = () => {
      out.push('<pre><code>' + escapeHtml(codeBuf.join('\n')) + '</code></pre>');
      codeBuf = []; inCode = false; codeLang = '';
    };

    while (i < lines.length) {
      const line = lines[i];
      const fence = line.match(/^\s*```(.*)$/);
      if (fence) {
        if (!inCode) { inCode = true; codeLang = fence[1].trim(); }
        else closeCode();
        i++; continue;
      }
      if (inCode) { codeBuf.push(line); i++; continue; }

      const h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) { flushList(); const n = h[1].length; out.push('<h' + n + '>' + inlineMd(h[2]) + '</h' + n + '>'); i++; continue; }

      if (/^\s*([-*])\s+/.test(line)) {
        if (listType !== 'ul') { flushList(); out.push('<ul>'); listType = 'ul'; }
        out.push('<li>' + inlineMd(line.replace(/^\s*[-*]\s+/, '')) + '</li>'); i++; continue;
      }
      if (/^\s*\d+\.\s+/.test(line)) {
        if (listType !== 'ol') { flushList(); out.push('<ol>'); listType = 'ol'; }
        out.push('<li>' + inlineMd(line.replace(/^\s*\d+\.\s+/, '')) + '</li>'); i++; continue;
      }
      if (/^\s*>\s?/.test(line)) {
        flushList(); out.push('<blockquote>' + inlineMd(line.replace(/^\s*>\s?/, '')) + '</blockquote>'); i++; continue;
      }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { flushList(); out.push('<hr/>'); i++; continue; }

      if (line.trim() === '') { flushList(); i++; continue; }
      flushList();
      out.push('<p>' + inlineMd(line) + '</p>');
      i++;
    }
    if (inCode) closeCode();
    flushList();
    return out.join('\n');
  }

  /* ---------------- Utils ---------------- */
  function fmtDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d)) return '';
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function fmtTokens(n) {
    if (!n) return null;
    return n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n);
  }

  /* ---------------- Projects ---------------- */
  async function loadProjects() {
    const res = await fetch('/api/projects');
    state.projects = await res.json();
    renderProjects();
  }

  function renderProjects() {
    const el = $('#projects');
    el.innerHTML = '';
    for (const p of state.projects) {
      const item = document.createElement('div');
      item.className = 'project-item' + (state.project && state.project.claudeDir === p.claudeDir ? ' active' : '');
      const pin = p.pinned ? '<span class="pin">&#9679;</span>' : '';
      const del = p.managed ? '<button class="del" title="Remove (keeps Claude data)">&times;</button>' : '';
      item.innerHTML = '<span class="name">' + escapeHtml(p.name) + pin + '</span>' +
        '<span class="badge">' + p.sessionCount + '</span>' +
        '<div class="path">' + escapeHtml(p.cwd || '') + (!p.exists ? ' (missing)' : '') + '</div>';
      item.querySelector('.name')?.addEventListener('click', (e) => {
        e.stopPropagation();
        selectProject(p);
      });
      item.addEventListener('click', () => selectProject(p));
      item.querySelector('.del')?.addEventListener('click', (e) => {
        e.stopPropagation();
        removeProject(p);
      });
      el.appendChild(item);
    }
  }

  async function selectProject(p) {
    state.project = p;
    state.session = null;
    renderProjects();
    $('#btn-new-session').disabled = false;
    $('#btn-continue').disabled = false;
    $('#btn-resume').disabled = true;
    $('#btn-fork').disabled = true;
    $('#btn-export').disabled = true;
    $('#conv-title').textContent = 'Loading…';
    $('#messages').innerHTML = '<div class="empty-state">Loading conversations…</div>';
    const res = await fetch('/api/projects/' + encodeURIComponent(p.claudeDir) + '/sessions');
    state.sessions = await res.json();
    renderSessions();
    $('#conv-title').textContent = p.name;
    $('#messages').innerHTML = '<div class="empty-state">Select a conversation to read its full history.<br/>Each project keeps its own separate history.</div>';
  }

  function renderSessions() {
    const el = $('#sessions');
    el.innerHTML = '';
    $('#session-count').textContent = state.sessions.length ? '(' + state.sessions.length + ')' : '';
    for (const s of state.sessions) {
      const item = document.createElement('div');
      item.className = 'session-item' + (state.session === s.id ? ' active' : '');
      const pin = s.pinned ? '<span class="pin">&#9679;</span>' : '';
      const metaBits = [];
      if (s.model) metaBits.push(s.model);
      if (fmtTokens(s.tokensIn + s.tokensOut)) metaBits.push('~' + fmtTokens(s.tokensIn + s.tokensOut) + ' tok');
      if (s.lastAt) metaBits.push(fmtDate(s.lastAt));
      item.innerHTML = '<div class="title">' + escapeHtml(s.title) + pin + '</div>' +
        '<div class="meta"><span>' + metaBits.join(' · ') + '</span></div>';
      item.addEventListener('click', () => selectSession(s));
      el.appendChild(item);
    }
  }

  async function selectSession(s) {
    state.session = s.id;
    renderSessions();
    $('#conv-title').textContent = s.title;
    $('#btn-export').disabled = false;
    $('#btn-resume').disabled = false;
    $('#btn-fork').disabled = false;
    $('#btn-term-resume').disabled = false;
    $('#btn-term-continue').disabled = false;
    $('#messages').innerHTML = '<div class="empty-state">Loading transcript…</div>';
    const res = await fetch(
      '/api/projects/' + encodeURIComponent(state.project.claudeDir) +
      '/sessions/' + encodeURIComponent(s.id)
    );
    const data = await res.json();
    renderMessages(data.messages, data.truncated);
  }

  function renderMessages(messages, truncated) {
    const el = $('#messages');
    el.innerHTML = '';
    if (!messages.length) {
      el.innerHTML = '<div class="empty-state">No messages in this conversation.</div>';
      return;
    }
    for (const m of messages) {
      const wrap = document.createElement('div');
      if (m.role === 'user') {
        wrap.className = 'msg user';
        wrap.innerHTML = '<div class="role">You</div><div class="body">' + escapeHtml(m.text) + '</div>';
      } else if (m.role === 'assistant') {
        wrap.className = 'msg assistant';
        let html = '<div class="role">Claude' + (m.model ? ' · ' + escapeHtml(m.model) : '') + '</div>';
        if (m.text) html += '<div class="body md">' + mdToHtml(m.text) + '</div>';
        for (const t of (m.tools || [])) {
          html += '<details class="tool-card"><summary>' + escapeHtml(t.name) + '</summary>';
          html += '<pre>' + escapeHtml(String(t.input || '')) + '</pre>';
          if (t.result) html += '<div class="result"><pre>' + escapeHtml(String(t.result)) + '</pre></div>';
          html += '</details>';
        }
        wrap.innerHTML = html;
      } else if (m.role === 'system') {
        wrap.className = 'msg system';
        wrap.innerHTML = '<div class="body">' + escapeHtml(m.text) + '</div>';
      }
      el.appendChild(wrap);
    }
    if (truncated) {
      const note = document.createElement('div');
      note.className = 'msg system';
      note.innerHTML = '<div class="body">(Older messages omitted — showing the most recent window.)</div>';
      el.prepend(note);
    }
    el.scrollTop = 0;
  }

  async function removeProject(p) {
    if (!confirm('Remove "' + p.name + '" from the harness? (Claude Code transcripts are left untouched.)')) return;
    await fetch('/api/projects/' + encodeURIComponent(p.claudeDir), { method: 'DELETE' });
    if (state.project && state.project.claudeDir === p.claudeDir) {
      state.project = null; state.sessions = []; state.session = null;
      renderSessions(); renderProjects();
      $('#messages').innerHTML = '<div class="empty-state">Pick a project, then a conversation.</div>';
    }
    loadProjects();
  }

  /* ---------------- Search ---------------- */
  let searchTimer = null;
  $('#search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = $('#search').value.trim();
    if (!q) { $('#search-results').classList.add('hidden'); return; }
    searchTimer = setTimeout(() => runSearch(q), 220);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== $('#search')) {
      e.preventDefault(); $('#search').focus();
    }
    if (e.key === 'Escape') $('#search-results').classList.add('hidden');
  });

  async function runSearch(q) {
    const res = await fetch('/api/search?q=' + encodeURIComponent(q));
    const data = await res.json();
    const box = $('#search-results');
    box.innerHTML = '';
    if (!data.results.length) {
      box.innerHTML = '<div class="search-result"><div class="muted">No matches.</div></div>';
    } else {
      for (const r of data.results) {
        const item = document.createElement('div');
        item.className = 'search-result';
        item.innerHTML = '<div class="txt">' + escapeHtml(r.display) + '</div>' +
          '<div class="meta">' + escapeHtml(r.project) + ' · ' + fmtDate(r.timestamp ? new Date(r.timestamp).toISOString() : null) + '</div>';
        item.addEventListener('click', async () => {
          box.classList.add('hidden');
          const proj = state.projects.find((p) => p.claudeDir === r.claudeDir);
          if (proj) {
            await selectProject(proj);
            const sess = state.sessions.find((s) => s.id === r.sessionId);
            if (sess) selectSession(sess);
          } else {
            alert('That conversation belongs to a project not yet imported. Add its directory in Projects.');
          }
        });
        box.appendChild(item);
      }
    }
    box.classList.remove('hidden');
  }

  /* ---------------- Terminal ---------------- */
  let term = null, fit = null, ws = null;

  function ensureTerminal() {
    if (term) return;
    if (typeof window.Terminal === 'undefined') {
      $('#term').innerHTML = '<div class="empty-state">xterm.js failed to load — run <code>npm install</code> and reload.</div>';
      return;
    }
    term = new window.Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: 'JetBrains Mono, Menlo, monospace',
      theme: { background: '#000000' },
    });
    const FitClass = window.FitAddon && (window.FitAddon.FitAddon || window.FitAddon);
    if (FitClass) { fit = new FitClass(); term.loadAddon(fit); }
    term.open(document.getElementById('term'));
    if (fit) { fit.fit(); window.addEventListener('resize', () => fit.fit()); }
    term.onResize(({ cols, rows }) => {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    });
    term.onData((data) => {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'input', data }));
    });
  }

  function connectTerminal() {
    return new Promise((resolve) => {
      if (ws && ws.readyState === 1) { resolve(ws); return; }
      ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
      ws.onopen = () => resolve(ws);
      ws.onmessage = (ev) => {
        let msg; try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.type === 'output') term.write(msg.data);
        else if (msg.type === 'error') term.write('\r\n\x1b[31m' + msg.error + '\x1b[0m\r\n');
        else if (msg.type === 'exit') term.write('\r\n\x1b[2m[process exited ' + msg.exitCode + ']\x1b[0m\r\n');
      };
      ws.onclose = () => { ws = null; };
      ws.onerror = () => { term.write('\r\n\x1b[31m[connection error]\x1b[0m\r\n'); };
    });
  }

  async function spawnTerminal(payload) {
    ensureTerminal();
    await connectTerminal();
    if (fit) fit.fit();
    if (term) term.focus();
    ws.send(JSON.stringify({ type: 'spawn', cols: term.cols, rows: term.rows, ...payload }));
  }

  function currentProject() { return state.project; }

  $('#btn-term-shell').addEventListener('click', () => {
    const p = currentProject();
    spawnTerminal({ mode: 'shell', claudeDir: p && p.claudeDir, cwd: p && p.cwd });
  });
  $('#btn-term-new').addEventListener('click', () => {
    const p = currentProject();
    if (!p) return alert('Select a project first.');
    spawnTerminal({ mode: 'claude', claudeDir: p.claudeDir, cwd: p.cwd });
  });
  $('#btn-new-session').addEventListener('click', () => {
    const p = currentProject();
    if (!p) return;
    openTab('terminal');
    spawnTerminal({ mode: 'claude', claudeDir: p.claudeDir, cwd: p.cwd });
  });
  $('#btn-continue').addEventListener('click', () => {
    const p = currentProject();
    if (!p) return;
    openTab('terminal');
    spawnTerminal({ mode: 'continue', claudeDir: p.claudeDir, cwd: p.cwd });
  });
  $('#btn-term-continue').addEventListener('click', () => {
    const p = currentProject();
    if (!p) return;
    spawnTerminal({ mode: 'continue', claudeDir: p.claudeDir, cwd: p.cwd });
  });

  function doResume(fork) {
    const p = currentProject();
    if (!p || !state.session) return alert('Select a conversation first.');
    const s = state.sessions.find((x) => x.id === state.session);
    const extra = (($('#rf-args').value || '').trim()).split(/\s+/).filter(Boolean);
    if (fork) extra.push('--fork-session');
    openTab('terminal');
    spawnTerminal({ mode: 'resume', claudeDir: p.claudeDir, cwd: p.cwd, sessionId: s.id, extraArgs: extra });
  }
  $('#btn-resume').addEventListener('click', () => $('#resume-dialog').showModal());
  $('#btn-term-resume').addEventListener('click', () => $('#resume-dialog').showModal());
  $('#btn-fork').addEventListener('click', () => doResume(true));
  $('#rf-submit').addEventListener('click', (e) => { e.preventDefault(); $('#resume-dialog').close(); doResume(false); });

  /* ---------------- Export ---------------- */
  $('#btn-export').addEventListener('click', () => {
    if (!state.project || !state.session) return;
    const url = '/api/projects/' + encodeURIComponent(state.project.claudeDir) +
      '/sessions/' + encodeURIComponent(state.session) + '/export';
    window.open(url, '_blank');
  });

  /* ---------------- Tabs ---------------- */
  function openTab(name) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === name));
    if (name === 'terminal') { ensureTerminal(); setTimeout(() => fit && fit.fit(), 0); }
  }
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => openTab(t.dataset.tab)));

  /* ---------------- Add project dialog ---------------- */
  $('#btn-add-project').addEventListener('click', () => $('#add-project-dialog').showModal());
  $('#pf-submit').addEventListener('click', async (e) => {
    e.preventDefault();
    const cwd = $('#pf-cwd').value.trim();
    const name = $('#pf-name').value.trim();
    if (!cwd) return;
    const res = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cwd, name }),
    });
    if (res.ok) {
      $('#add-project-dialog').close();
      $('#pf-cwd').value = $('#pf-name').value = '';
      await loadProjects();
    } else {
      const err = await res.json();
      alert(err.error || 'Failed to add project');
    }
  });

  /* ---------------- Boot & deep-linking ---------------- */
  // Support deep links: ?project=<claudeDir>&session=<sessionId>
  async function boot() {
    await loadProjects();
    const params = new URLSearchParams(location.search);
    const project = params.get('project');
    const session = params.get('session');
    if (project) {
      const p = state.projects.find((x) => x.claudeDir === project);
      if (p) {
        await selectProject(p);
        if (session) {
          const s = state.sessions.find((x) => x.id === session);
          if (s) selectSession(s);
        }
      }
    }
  }
  boot();
})();
