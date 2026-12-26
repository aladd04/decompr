// The page behind both Review Guide views. It draws the model the extension sends
// (src/panelModel.ts), filters the list locally and posts review actions back.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const root = document.getElementById('root');
  /** @type {any} */ let model = null;
  // The same script draws both views. This says which one this page is: the whole guide, or what the editor is on.
  const pane = document.body.dataset.pane === 'file' ? 'file' : 'all';
  // What only the page knows: which sections are open, where the editor last was, and which review that is true of.
  const ui = Object.assign({ open: {}, followed: undefined, review: undefined }, vscode.getState() || {});
  const save = () => vscode.setState(ui);
  const post = (m) => vscode.postMessage(m);
  let selected;
  let threadMode = false;
  let byId = new Map();
  const drafts = new Map();
  const sending = new Set();
  const inThreads = () => pane === 'all' && ui.threads;

  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const base = (p) => String(p).split('/').pop();
  /** A file's name, then its folder in muted text. The name comes first because it is what the eye looks for. */
  const named = (p, after = '') => {
    const cut = String(p).lastIndexOf('/');
    return `<span class="base">${esc(base(p))}</span>${after && ` ${after}`}${cut < 0 ? '' : ` <span class="dir">${esc(String(p).slice(0, cut))}</span>`}`;
  };
  /** Lines added in green and deleted in red, as git prints them. A side with nothing is left out. */
  const plusMinus = (x) => [x.added ? `<span class="add">+${x.added}</span>` : '', x.deleted ? `<span class="del">−${x.deleted}</span>` : ''].filter(Boolean).join(' ');
  /** What git says of a file, to follow its name: a letter when it was added, deleted or renamed, then its lines. */
  const delta = (f) => {
    const kind = FILE[f.status];
    const parts = [kind && `<span class="kind ${kind}" title="${kind}">${f.status}</span>`, f.binary && '<span class="bin" title="binary file">bin</span>', plusMinus(f)].filter(Boolean);
    return parts.length ? `<span class="delta">${parts.join(' ')}</span>` : '';
  };
  /** The kinds of a file's open findings, as badges. */
  const kindsOf = (f) => [...new Set(f.findings.filter((x) => !x.resolved && x.kind).map((x) => x.kind))].map((k) => `<span class="badge ${k}">${k}</span>`).join('');
  /** What else is true of a file, in a few words. */
  const flagsOf = (f) => [f.outside && 'not in the change', f.changedSinceViewed && 'changed since viewed'].filter(Boolean);
  const LEVEL = { focus: 'Focus', glance: 'Glance', skip: 'Skip' };
  const GOAL = { met: 'met', partly: 'partly met', unmet: 'not met', unasked: 'not asked for' };
  const STATUS = { fixed: 'fixed', replied: 'replied', declined: 'declined', acknowledged: 'acknowledged' };
  const RECOMMENDATION = { info: 'FYI', verify: 'Verify', block: 'Resolve before merge' };
  const FILE = { A: 'added', D: 'deleted', R: 'renamed' };

  const unread = (t) => t?.unread ? '<span class="unread">New</span>' : '';
  const messages = (f) => [...f.findings, ...f.threads].map((x) => byId.get(x.threadId));
  function counts(list) {
    if (!list.length) return '';
    const open = list.filter((t) => !t.resolved).length;
    const fresh = list.filter((t) => t.unread).length;
    return `${list.length} ${list.length === 1 ? 'thread' : 'threads'} · ${open} open · ${list.length - open} resolved${fresh ? ` · ${fresh} unread` : ''}`;
  }

  function bubble(f) {
    const list = messages(f);
    if (!list.length) return '';
    const done = list.every((t) => t.resolved);
    const label = esc(`${f.path} · ${counts(list)}`);
    const action = list.length === 1 ? `data-act="thread" data-thread="${esc(list[0].id)}"` : 'data-act="fileThreads"';
    return `<button type="button" class="bubble${done ? ' done' : ''}${list.some((t) => t.unread) ? ' new' : ''}" ${action} data-file="${esc(f.path)}" title="${label}" aria-label="${label}">
      <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M2 2h12v9H7l-4 3v-3H2z"/></svg>${list.length}${done ? ' ✓' : ''}</button>`;
  }

  function tabs() {
    const n = model.conversations.filter((t) => t.unread).length;
    return `<div class="tabs"><button type="button" data-act="whole" aria-pressed="${!ui.threads}">Whole Guide</button>
      <button type="button" data-act="threads" aria-pressed="${!!ui.threads}">Threads <span class="total">${model.conversations.length}</span>${n && !ui.threads ? ` <span class="unread">${n} unread</span>` : ''}</button></div>`;
  }

  const paths = {
    check: 'M4 12l5 5L20 6',
    circle: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
    spark: 'M10 3l2.3 6.6L19 12l-6.7 2.4L10 21l-2.4-6.6L1 12l6.6-2.4z M19 2v6 M16 5h6',
    clock: 'M12 7v5l3 2 M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
    comment: 'M3 4h18v13H9l-5 4v-4H3Z',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
    reply: 'M5 4v8a3 3 0 0 0 3 3h11 M15 10l5 5-5 5',
    up: 'M6 15l6-6 6 6',
    down: 'M6 9l6 6 6-6',
  };
  const icon = (name) => `<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
  const statusStyle = {
    Fixed: ['done', 'check'], Resolved: ['done', 'check'], Answered: ['answered', 'spark'],
    Waiting: ['pending', 'clock'], 'No reply': ['pending', 'clock'], Declined: ['pending', 'circle'],
  };

  function threadLocation(t) {
    if (!t.file) return '<span class="filename">Review overview</span>';
    const parts = t.file.split('/');
    const name = esc(parts.pop()).replace(/([a-z])([A-Z])/g, '$1<wbr>$2').replaceAll('-', '-<wbr>');
    const lines = t.range ? `<span class="range">:${t.range[0]}${t.range[0] === t.range[1] ? '' : '–' + t.range[1]}</span>` : '';
    const dir = (n) => parts.length > 2 * n + 1 ? [...parts.slice(0, n), '…', ...parts.slice(-n)].join('/') : parts.join('/');
    const folder = parts.length ? `<span class="folder"><span class="wide">${esc(dir(2))}</span><span class="narrow">${esc(dir(1))}</span></span>` : '';
    return `<span title="${esc(t.file)}"><span class="filename">${name}${lines}</span>${folder}</span>`;
  }

  const filters = {
    All: () => true,
    'My chats': (t) => t.chat,
    Open: (t) => !t.resolved,
    Fixed: (t) => t.resolved && t.kind !== 'forge',
    Unread: (t) => t.unread,
  };
  // Conversations are immutable for the life of a model. Avoid folding long replies on every keystroke.
  const searchText = new WeakMap();
  function matches(t, query) {
    if (ui.scope && ui.scope !== t.file) return false;
    if (!query) return true;
    if (!searchText.has(t)) {
      const location = (t.file || 'Review overview') + (t.range ? ':' + t.range.join('–') : '');
      searchText.set(t, [location, t.note, ...t.comments.map((c) => c.body)].map((s) => s?.toLowerCase()));
    }
    return searchText.get(t).some((s) => s?.includes(query));
  }

  function preview(t, query) {
    const first = t.comments[0];
    const last = t.comments.at(-1);
    if (query) {
      const reply = t.comments.find((c) => c.body.toLowerCase().includes(query));
      if (reply) {
        const body = reply.body;
        const at = body.toLowerCase().indexOf(query);
        const end = at + query.length;
        // Keep whole words at the edges when a nearby space is available.
        const start = at <= 24 ? 0 : Math.max(at - 36, body.lastIndexOf(' ', at - 24) + 1);
        const space = body.indexOf(' ', end + 28);
        const stop = space < 0 ? end + 36 : Math.min(space, end + 40);
        return `<span class="match"><strong>${esc(reply.authorName)}</strong> · ${start ? '…' : ''}${esc(body.slice(start, at))}<mark>${esc(body.slice(at, end))}</mark>${esc(body.slice(end, stop))}${body.length > stop ? '…' : ''}</span>`;
      }
    }
    return `<span class="excerpt">${inline(first.body)}</span>${last === first ? '' :
      `<span class="latest">${icon('reply')}<span><strong>${esc(last.authorName)}</strong> · ${inline(last.body)}</span></span>`}`;
  }

  function result(t, query) {
    const open = t.id === selected;
    const [style, mark] = statusStyle[t.label] ?? ['open', 'circle'];
    const n = t.comments.length;
    return `<div class="conversation${open ? ' expanded' : ''}">
      <button type="button" class="result" data-act="toggleThread" data-thread="${esc(t.id)}" aria-expanded="${open}"${open ? ' aria-controls="discussion"' : ''}>
        <span class="meta">
          <span class="state ${style}">${icon(mark)}${esc(t.label)}</span>
          ${t.unread ? '<span class="unread-dot">Unread</span>' : ''}
          <span class="age"><span aria-label="${n} ${n === 1 ? 'comment' : 'comments'}">${icon('comment')} ${n}</span>${t.age ? ' · ' + esc(t.age) : ''} ${icon(open ? 'up' : 'down')}</span>
        </span>
        ${threadLocation(t)}
        ${t.note ? `<span class="hint origin">${esc(t.note)}</span>` : ''}
        ${open ? '' : preview(t, query)}
      </button>
      ${open ? discussion(t) : ''}</div>`;
  }

  // Counts and search cover every conversation. Bound the DOM work for long reviews.
  const pageSize = 50;
  let limit = pageSize;
  const status = document.body.appendChild(document.createElement('div'));
  status.className = 'sr';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-atomic', 'true');
  function announce(text) {
    if (status.textContent !== text) status.textContent = text;
  }

  function filteredThreads() {
    const query = (ui.query || '').trim().toLowerCase();
    const hits = model.conversations.filter((t) => matches(t, query));
    const buttons = Object.entries(filters).map(([name, test]) => {
      const n = hits.filter(test).length;
      const dot = name === 'Unread' && n ? '<span class="unread-dot"></span>' : '';
      return `<button type="button" data-act="filter" data-filter="${name}" aria-pressed="${(ui.filter || 'All') === name}">${dot}${name} <span>${n}</span></button>`;
    });
    // Opening an unread result marks it read. Keep it in place until the reviewer closes it or changes filters.
    const list = hits.filter((t) => t.id === selected || (filters[ui.filter] ?? filters.All)(t));
    const empty = model.conversations.length ? 'No matching threads.' : 'No threads yet. Ask about a file or start a conversation in the gutter.';
    if (selected) limit = Math.max(limit, list.findIndex((t) => t.id === selected) + 1);
    const more = list.length > limit ? `<button type="button" class="link more" data-act="more">Show more threads (${list.length - limit} remaining)</button>` : '';
    const unread = model.conversations.filter((t) => t.unread).length;
    announce(`${list.length} matching ${list.length === 1 ? 'thread' : 'threads'}. ${unread} unread.`);
    return {
      filters: buttons.join(''),
      rows: list.length ? list.slice(0, limit).map((t) => result(t, query)).join('') + more : `<div class="hint empty">${empty}</div>`,
    };
  }

  function inbox() {
    const { filters, rows } = filteredThreads();
    return `${attention()}<div class="search">
      <label>${icon('search')}<input type="search" id="search" aria-label="Search threads" placeholder="Search questions, replies, files…" value="${esc(ui.query)}"></label>
      <div class="filters">${filters}</div>
      ${ui.scope ? `<button type="button" class="scope" data-act="clearScope" title="${esc(ui.scope)}" aria-label="Clear file filter"><span>${esc(base(ui.scope))}</span> ×</button>` : ''}</div>
      <div id="results">${rows}</div>`;
  }

  function avatar(c) {
    const initials = c.authorName.trim().split(/\s+/).slice(0, 2).map((s) => Array.from(s)[0]).join('').toUpperCase();
    return `<span class="avatar ${c.author}" aria-hidden="true">${c.author === 'agent' ? icon('spark') : esc(initials)}</span>`;
  }

  function discussion(t) {
    const id = esc(t.id);
    const entries = t.comments.map((c) => {
      const draft = c.author === 'me' && !c.sent;
      const action = (act, label) => `<button type="button" data-thread="${id}" data-comment="${esc(c.id)}" data-act="${act}"${sending.has(t.id) ? ' disabled' : ''}>${label}</button>`;
      const actions = [
        draft ? action('sendDraft', 'Send to Agent') : '',
        c.author !== 'forge' && model.canPromote ? action('promote', 'Post to PR…') : '',
        c.author === 'agent' && !t.resolved ? action('fix', 'Ask agent to edit') : '',
      ].join('');
      return `<div class="entry"><div class="meta">${avatar(c)}<strong>${esc(c.authorName)}</strong>
        ${c.status ? `<span class="badge ${c.status}">${STATUS[c.status]}</span>` : ''}
        ${draft ? '<span class="hint">Draft</span>' : ''}<span class="age">${esc(c.age)}</span></div>${md(c.body)}
        ${actions ? `<div class="acts">${actions}</div>` : ''}</div>`;
    }).join('');
    return `<div id="discussion">
      ${entries}${waiting(t.waiting)}
      <div class="compose">
        <textarea id="reply" rows="2" aria-label="Reply to thread" placeholder="Ask a follow-up or write a draft…">${esc(drafts.get(t.id))}</textarea>
        <div class="acts"><button type="button" class="pri" data-act="send">Send to Agent</button><button type="button" data-act="draft">Save local draft</button>
          ${t.unread ? `<button type="button" data-act="read" data-thread="${id}">Mark read</button>` : ''}
          <button type="button" class="inline" data-act="inline" data-thread="${id}">Show inline</button></div>
      </div></div>`;
  }

  function enableReply() {
    const input = document.getElementById('reply');
    if (!input) return;
    const empty = !input.value.trim();
    root.querySelector('[data-act="send"]').disabled = empty || sending.has(selected);
    root.querySelector('[data-act="draft"]').disabled = empty;
  }

  /** The agent's text is a small Markdown subset. Everything is escaped first; nothing it writes runs as HTML. */
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  function md(src) {
    const out = [];
    let list = null;
    let para = [];
    const flush = () => {
      if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
      para = [];
      if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`);
      list = null;
    };
    const lines = String(src ?? '').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        flush();
        const code = [];
        for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
        out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
        continue;
      }
      const item = /^\s*(?:[-*]|(\d+)[.)])\s+(.*)$/.exec(line);
      if (item) {
        const tag = item[1] ? 'ol' : 'ul';
        if (para.length || (list && list.tag !== tag)) flush();
        (list ??= { tag, items: [] }).items.push(item[2]);
      } else if (!line.trim()) {
        flush();
      } else {
        if (list) flush();
        para.push(line.trim());
      }
    }
    flush();
    return `<div class="md">${out.join('')}</div>`;
  }

  const ref = (file, line) =>
    file ? `<button type="button" class="link ref" data-act="open" data-file="${esc(file)}"${line ? ` data-line="${line}"` : ''} title="${esc(file)}">${esc(base(file))}${line ? ':' + line : ''}</button>` : '';
  const waiting = (text) => (text ? `<div class="waiting"><span class="spin"></span><span>${esc(text)}</span></div>` : '');
  const replies = (n, id) => (n ? `<button type="button" class="link" data-act="thread" data-thread="${esc(id)}">${n} ${n === 1 ? 'reply' : 'replies'}</button>` : '');

  function finding(f) {
    const next = !f.resolved && RECOMMENDATION[f.recommendation];
    const ids = `data-thread="${esc(f.threadId)}" data-comment="${esc(f.commentId)}"`;
    const acts = f.resolved
      ? `<button type="button" data-act="thread" data-thread="${esc(f.threadId)}">Open thread</button>`
      : [
          `<button type="button" class="pri" data-act="thread" data-thread="${esc(f.threadId)}">Ask about this…</button>`,
          `<button type="button" data-act="fix" ${ids}>Ask agent to edit</button>`,
          model.canPromote ? `<button type="button" data-act="promote" ${ids}>Post to PR…</button>` : '',
          `<button type="button" data-act="dismiss" ${ids}>Dismiss</button>`,
        ].join('');
    return `<div class="item${f.resolved ? ' settled' : ''}">
      <div class="top"><span class="left">
        ${f.kind ? `<span class="badge ${f.kind}">${f.kind}</span>` : ''}
        ${next ? `<span class="hint recommendation">${next}</span>` : ''}
        ${f.status ? `<span class="badge ${f.status}">${STATUS[f.status]}</span>` : ''}
        ${unread(byId.get(f.threadId))}${replies(f.replies, f.threadId)}
      </span>${ref(f.file, f.line)}</div>
      ${md(f.text)}${f.fix ? `<div class="fix"><strong>Proposed fix:</strong> ${md(f.fix)}</div>` : ''}${waiting(f.waiting)}
      <div class="acts">${acts}</div></div>`;
  }

  /** What I dismissed as fine, folded away until asked for. Each can be put back. */
  function dismissed(list, title) {
    if (!list.length) return '';
    const open = !!ui.open['(dismissed)'];
    const items = list
      .map(
        (d) => `<div class="item settled">
      <div class="top"><span class="left">${d.kind ? `<span class="badge ${d.kind}">${d.kind}</span>` : ''}</span>${ref(d.file, d.line)}</div>
      ${md(d.text)}${d.fix ? `<div class="fix"><strong>Proposed fix:</strong> ${md(d.fix)}</div>` : ''}
      <div class="acts"><button type="button" data-act="restore" data-comment="${esc(d.commentId)}">Restore</button></div></div>`,
      )
      .join('');
    return `<div class="sec" id="dismissed"><button type="button" data-act="sec" data-sec="(dismissed)" aria-expanded="${open}">
      <div class="h"><strong>${title}</strong><span class="n">${list.length}</span></div></button>${open ? `<div class="in">${items}</div>` : ''}</div>`;
  }
  const dismissedIn = (paths) => model.dismissed.filter((d) => paths.includes(d.file));

  function thread(t) {
    return `<div class="item${t.resolved ? ' settled' : ''}">
      <div class="top"><span class="left">${unread(byId.get(t.threadId))}<span class="badge">${t.kind === 'forge' ? 'on the PR' : 'draft'}</span><span class="hint">${esc(t.author)}</span>${replies(t.replies, t.threadId)}</span>${ref(t.file, t.line)}</div>
      ${md(t.text)}${waiting(t.waiting)}
      <div class="acts"><button type="button" data-act="thread" data-thread="${esc(t.threadId)}">Open thread</button></div></div>`;
  }

  function agentStatus() {
    const a = model.agent;
    return a
      ? `<div class="agent${a.attention ? ' attention' : ''}">${a.icon === 'loading~spin' ? '<span class="spin"></span>' : '<span class="pip"></span>'}<span>${esc(a.cli)}: ${esc(a.text)}</span>${a.action ? `<button type="button" class="link" data-act="${a.replace ? 'replaceAgent' : 'agent'}">${esc(a.action)}</button>` : ''}</div>`
      : model.guide.state === 'none' ? '' : '<div class="agent">No agent <button type="button" class="link" data-act="guide">Start a guided review</button></div>';
  }

  function attention() {
    return model.agent?.attention ? `<div class="recovery">${agentStatus()}<span class="hint">Drafts stay local.</span></div>` : '';
  }

  let meterFile;
  function head() {
    const p = model.progress;
    const agent = agentStatus();
    // One cell for each changed file, in reading order. A cell opens its file, and the editor's place is marked:
    // the open file's cell, or every cell of a section that is open as one diff.
    const at = (path) => (model.group !== undefined ? model.sections[model.group].files.includes(path) : path === model.current);
    const stop = model.order.includes(meterFile) ? meterFile : model.order.find(at) ?? model.order[0];
    const cells = model.order
      .map((path) => `<button type="button" tabindex="${path === stop ? 0 : -1}" aria-label="${esc(path)}${model.files[path].viewed ? ', viewed' : ', not viewed'}" data-act="open" data-file="${esc(path)}"${at(path) ? ' class="cur"' : ''}><i class="${model.files[path].viewed ? 'done' : (model.sections[model.files[path].section]?.level ?? '')}"></i></button>`)
      .join('');
    const levels = [p.focus && `${p.focus} focus`, p.glance && `${p.glance} glance`, p.skip && `${p.skip} skip`].filter(Boolean).join(' · ');
    return `${agent}${p.total ? `<div class="meter" role="group" aria-label="File progress. Use arrow keys to move between files.">${cells}</div>` : ''}
      <div class="stat"><span>Viewed ${p.viewed} of ${p.total} files</span>${levels ? `<span>${levels}</span>` : ''}</div>`;
  }

  // What a cell of the meter stands for, shown while the pointer is on it: the file as its row in the reading
  // order has it, and the section it is in. One card for the page, outside what a draw replaces.
  const tip = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'tip', hidden: true }));
  let tipFile;
  function showTip(cell) {
    const path = cell.dataset.file;
    const f = model && model.files[path];
    if (!f) return hideTip();
    tipFile = path;
    const s = model.sections[f.section];
    const n = model.order.indexOf(path);
    const flags = [!f.outside && (f.viewed ? 'viewed' : 'not viewed'), ...flagsOf(f), counts(messages(f))].filter(Boolean).join(' · ');
    const kinds = kindsOf(f);
    tip.innerHTML = `<div class="path">${named(path, delta(f))}</div>
      <div class="hint">${s ? `${s.level ? `${f.section + 1}. ` : ''}${esc(s.title)}${s.level ? ` <span class="badge ${s.level}">${LEVEL[s.level]}</span>` : ''} · ` : ''}file ${n + 1} of ${model.order.length}</div>
      <div class="hint">${esc(flags)}</div>${f.note ? md(f.note) : ''}${kinds ? `<div class="kinds">${kinds}</div>` : ''}`;
    tip.hidden = false;
    // Under the cell, kept inside the view; above it when there is no room below. It is measured from the corner,
    // where nothing squeezes it.
    tip.style.left = tip.style.top = '0';
    const r = cell.getBoundingClientRect();
    const below = r.bottom;
    tip.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - tip.offsetWidth - 8))}px`;
    const above = r.top - tip.offsetHeight;
    tip.style.top = `${below + tip.offsetHeight <= innerHeight ? below : Math.max(0, above)}px`;
    post({ type: 'shown', tip: tip.textContent.replace(/\s+/g, ' ').trim() });
  }
  function hideTip() {
    if (tip.hidden) return;
    tip.hidden = true;
    tipFile = undefined;
    post({ type: 'shown', tip: null });
  }

  function guideState() {
    const g = model.guide;
    if (g.state === 'none') {
      if (!model.agent) return `<div class="card"><header><span>Review manually</span></header><div class="in">
        <div>Use <strong>+</strong> beside a changed line to save a local draft.</div>
        <div><button type="button" class="link" data-act="guide">Start a guided review</button> <span class="hint">with an agent</span></div></div></div>`;
      return `<div class="card"><header><span>No guide yet</span></header><div class="in"><div>A guide sorts the change into a reading order, says why each part matters, and lists what to check.</div>
        <div class="acts"><button type="button" class="pri" data-act="guide">Ask the agent for a guide</button></div></div></div>`;
    }
    if (g.state === 'stale') {
      return `<div class="card warn"><header><span>${esc(g.text)}</span></header><div class="in"><div class="hint">${esc(g.detail.replace(/ · click.*$/, ''))}. The code has moved on since.</div>
        <div class="acts"><button type="button" class="pri" data-act="guide">Ask for an update</button></div></div></div>`;
    }
    if (g.state === 'writing') return `<div class="waiting"><span class="spin"></span><span>The guide is still being written: ${esc(g.detail)}.</span></div>`;
    return '';
  }

  /** Previous and next in reading order, with the place in it. `act` and the two targets are what the arrows post. */
  function stepper(what, at, total, act, prev, next, how = ' in reading order') {
    const arrow = (to, label, mark) =>
      `<button type="button" data-act="${act}" data-to="${esc(to ?? '')}" title="${label}" aria-label="${label}"${to === undefined ? ' disabled' : ''}>${mark}</button>`;
    return `<span class="seq">${arrow(prev, `Previous ${what}${how}`, '‹')}<small>${at + 1} of ${total}</small>${arrow(next, `Next ${what}${how}`, '›')}</span>`;
  }

  /** What a tour step's code is to the change, or that its name was not found in the file. */
  const stepTag = (s) =>
    !s.found ? '<span class="badge notfound" title="This name is not in the file">not found</span>' : s.status ? `<span class="badge ${s.status === 'untouched' ? '' : s.status}">${s.status}</span>` : '';

  /** Whether the editor is on a tour step: on the step's file, and not on a section open as one diff. */
  const onStep = (s) => !!s.file && model.group === undefined && s.file === model.current;

  /**
   * The tour being walked, as a strip: the step it is on, arrows to the steps either side, and a way out.
   * It shows whatever file the editor is on, so a tour is never lost by looking somewhere else.
   */
  function tourStrip() {
    const t = model.tourAt && model.tours.find((x) => x.id === model.tourAt.id);
    const at = t ? model.tourAt.index : -1;
    const s = t && t.steps[at];
    if (!s) return '';
    const n = t.steps.length;
    const away = !s.file ? 'This step names no file.' : onStep(s) ? '' : 'The editor is not on this step. Click its name to go to it.';
    return `<div class="card touring${!away && s.found ? ' current' : ''}"><header><button type="button" class="link" data-act="toTour" data-tour="${esc(t.id)}" title="Show tour: ${esc(t.title)}" aria-label="Show tour: ${esc(t.title)}">Tour<span>: ${esc(t.title)}</span></button>
        <span class="tools">${stepper('step', at, n, 'tourTo', at > 0 ? at - 1 : undefined, at < n - 1 ? at + 1 : undefined, ' of the tour')}<span class="seq"><button type="button" data-act="endTour" title="Leave the tour" aria-label="Leave the tour">✕</button></span></span></header>
      <div class="in"><div>${s.label ? `<span class="layer">${esc(s.label)}</span> ` : ''}<button type="button" class="link sym" data-act="step" data-tour="${esc(t.id)}" data-index="${at}" title="${esc([s.label, s.name, s.status].filter(Boolean).join(' · '))}">${esc(s.name)}</button> ${stepTag(s)}</div>
        ${away ? `<div class="hint">${away}</div>` : ''}</div></div>`;
  }

  /**
   * One line for each tour that passes through these files (one file, or a section's), other than the one being
   * walked. Clicking it walks that tour from its first step in them.
   */
  function tourLines(paths) {
    return model.tours
      .map((t) => {
        const first = t.steps.findIndex((s) => paths.includes(s.file));
        if (first < 0 || (model.tourAt && model.tourAt.id === t.id)) return '';
        const here = t.steps.filter((s) => paths.includes(s.file)).length;
        const where = paths.length > 1 && here > 1 ? `${here} of its ${t.steps.length} steps are here` : `step ${first + 1} of ${t.steps.length}`;
        return `<div class="chip ontour"><span class="hint">On tour:</span><button type="button" class="link" data-act="step" data-tour="${esc(t.id)}" data-index="${first}" title="Walk this tour from here">${esc(t.title)}</button><span class="hint">${where}</span></div>`;
      })
      .join('');
  }

  /** How many of a section's files are part of the change. */
  const changedIn = (s) => s.files.filter((p) => !model.files[p].outside);

  // "This File" and "This Section" sit under the whole guide, which already gives a section's reason and each file's
  // folder, note and Viewed box. So they show only what the guide does not: the findings and threads where the editor is.

  /** A section open as one diff: the files that have findings or threads, each with them, and a count of the rest. */
  function sectionTab() {
    const n = model.group;
    const s = model.sections[n];
    const changed = changedIn(s);
    const viewed = changed.filter((p) => model.files[p].viewed).length;
    const next = model.sections.findIndex((x, i) => i > n && changedIn(x).length);
    // Sections that can be opened as a diff, in reading order.
    const seq = model.sections.filter((x) => changedIn(x).length).map((x) => x.id);
    const here = seq.indexOf(s.id);
    const busy = s.files.filter((p) => model.files[p].findings.length || model.files[p].threads.length);
    const cards = busy
      .map((p) => {
        const f = model.files[p];
        // The name alone is enough, unless two files here share it.
        const twin = busy.some((q) => q !== p && base(q) === base(p));
        return `<div class="card"><header><button type="button" class="link path" data-act="open" data-file="${esc(p)}" title="Open this file by itself">${twin ? named(p, delta(f)) : `<span class="base">${esc(base(p))}</span> ${delta(f)}`}</button></header>
          <div class="in">${[...f.findings.map(finding), ...f.threads.map(thread)].join('')}</div></div>`;
      })
      .join('');
    const quiet = s.files.length - busy.length;
    const tours = tourLines(s.files);
    const rest = !busy.length ? 'No findings or threads in this section.' : quiet ? `${quiet} other ${quiet === 1 ? 'file has' : 'files have'} no findings or threads.` : '';
    return `${tourStrip()}
      <div class="bar"><span class="hint">${changed.length} ${changed.length === 1 ? 'file' : 'files'} · ${viewed} of ${changed.length} viewed</span>${stepper('section', here, seq.length, 'goSec', seq[here - 1], seq[here + 1])}</div>
      ${tours ? `<div class="lines">${tours}</div>` : ''}
      ${cards}
      ${rest ? `<div class="hint quiet">${rest}</div>` : ''}
      ${dismissed(dismissedIn(s.files), 'Dismissed in this section')}
      <div class="next"><span></span><div class="acts"><button type="button" class="pri" data-act="nextSec" data-sec="${n}" data-next="${next}">${next >= 0 ? 'Mark all viewed, next section →' : 'Mark all viewed'}</button></div></div>`;
  }

  function fileTab() {
    if (model.group !== undefined) return sectionTab();
    const f = model.current && model.files[model.current];
    if (!f) return `${tourStrip()}<div class="hint">Open a file from the list or from the whole guide. This view then shows that file’s findings and threads.</div>`;
    const at = model.order.indexOf(f.path);
    const next = at >= 0 ? model.order[at + 1] : undefined;
    const flags = [f.outside && 'not in the change', f.changedSinceViewed && 'changed since you viewed it', f.uncommitted && 'has uncommitted edits'].filter(Boolean);
    const open = f.findings.filter((x) => !x.resolved).length;
    return `${tourStrip()}
      <div class="card"><header><button type="button" class="link path" data-act="open" data-file="${esc(f.path)}">${named(f.path, delta(f))}</button>${at >= 0 ? stepper('file', at, model.order.length, 'goFile', model.order[at - 1], next) : ''}</header><div class="in">
        ${tourLines([f.path])}
        ${flags.length ? `<div class="hint">${esc(flags.join(' · '))}</div>` : ''}
        <div class="acts"><button type="button" data-act="askFile" data-file="${esc(f.path)}">Ask about this file…</button></div>
      </div></div>
      ${f.findings.length ? `<div class="card"><header><span>Findings in this file</span><small>${open} open</small></header><div class="in">${f.findings.map(finding).join('')}</div></div>` : ''}
      ${f.threads.length ? `<div class="card"><header><span>Other threads here</span><small>${f.threads.length}</small></header><div class="in">${f.threads.map(thread).join('')}</div></div>` : ''}
      ${!f.findings.length && !f.threads.length ? '<div class="hint">No findings or threads on this file.</div>' : ''}
      ${dismissed(dismissedIn([f.path]), 'Dismissed in this file')}
      <div class="next">${f.outside ? '<span></span>' : `<label><input type="checkbox" id="viewed-current" aria-label="Viewed ${esc(f.path)}" data-view="${esc(f.path)}"${f.viewed ? ' checked' : ''}> Viewed</label>`}
        ${next ? `<div class="acts"><button type="button" class="pri" data-act="next" data-file="${esc(f.path)}" data-next="${esc(next)}">${f.outside ? 'Next file' : 'Mark viewed, next file'} →</button></div>` : ''}</div>`;
  }

  // Where the editor is, as one string: a section open as one diff, or else the file.
  const place = () => (!model ? undefined : model.group !== undefined ? `section ${model.sections[model.group].id}` : model.current);
  // The section the editor is in gets a glow. A band of light crosses its border once, when the editor arrives.
  const LAND_MS = 1100;
  let landed = { at: undefined, when: 0 };
  // A card jumped to by name (Goals, a tour, Questions) gets the same band once, and no glow: the glow means the editor is there.
  let jumped = { id: undefined, when: 0 };

  function section(s, n) {
    const here = model.group !== undefined ? model.group === n : !!model.current && s.files.includes(model.current);
    const since = Date.now() - landed.when;
    const changed = s.files.filter((p) => !model.files[p].outside);
    const viewed = changed.filter((p) => model.files[p].viewed).length;
    const isOpen = ui.open[s.id] ?? (!s.tree && (s.level === 'focus' || !s.level || (model.current && s.files.includes(model.current))));
    let j = 0;
    // `depth` is how far in the row sits. Under its folder a file is shown by name alone: the folder's row says where it is.
    const fileRow = (p, depth, inFolder) => {
      const f = model.files[p];
      const kinds = kindsOf(f);
      const flags = flagsOf(f).join(' · ');
      return `<div class="f${model.group === undefined && p === model.current ? ' cur' : ''}"${depth ? ` style="--depth: ${depth}"` : ''}>${f.outside ? '<span></span>' : `<input type="checkbox" id="v-${n}-${j++}" aria-label="Viewed ${esc(p)}" data-view="${esc(p)}"${f.viewed ? ' checked' : ''}>`}
        <div><button type="button" class="link name" data-act="open" data-file="${esc(p)}">${named(inFolder ? base(p) : p, delta(f))}</button>${flags ? ` <span class="flags">${esc(flags)}</span>` : ''}${f.note ? md(f.note) : ''}${kinds ? `<div class="kinds">${kinds}</div>` : ''}</div>${bubble(f)}</div>`;
    };
    // With no guide the files are listed under their folders. A folder is open until it is shut by hand.
    const treeRows = (entries, depth) =>
      entries
        .map((e) => {
          if (e.file !== undefined) return fileRow(e.file, depth, depth > 0);
          const open = ui.open[`dir:${e.dir}`] ?? true;
          const seen = e.files.filter((p) => model.files[p].viewed).length;
          return `<button type="button" class="d" data-act="dir" data-dir="${esc(e.dir)}" aria-expanded="${open}" title="${esc(e.dir)}"${depth ? ` style="--depth: ${depth}"` : ''}><span class="tw"></span><span class="base">${esc(e.name)}</span><span class="n">${seen} of ${e.files.length}</span></button>${open ? treeRows(e.children, depth + 1) : ''}`;
        })
        .join('');
    const rows = s.tree ? treeRows(s.tree, 0) : s.files.map((p) => fileRow(p, 0, false)).join('');
    const together = changed.length > 1 ? `<div class="all"><button type="button" class="link" data-act="section" data-sec="${esc(s.id)}">Open these ${changed.length} files as one diff</button></div>` : '';
    const fresh = here && since < LAND_MS;
    return `<div class="sec ${s.level ?? ''}${here ? ' here' : ''}${fresh ? ' fresh' : ''}"${fresh ? ` style="--since: -${since}ms"` : ''} id="sec-${n}"><button type="button" data-act="sec" data-sec="${esc(s.id)}" aria-expanded="${!!isOpen}">
      <div class="h"><strong>${s.level ? `${n + 1}. ` : ''}${esc(s.title)}</strong>${s.level ? `<span class="badge ${s.level}">${LEVEL[s.level]}</span>` : ''}<span class="n">${plusMinus(s) && `<span class="delta">${plusMinus(s)}</span> `}${viewed} of ${changed.length} viewed</span></div>
      ${s.reason ? `<div class="why">${md(s.reason)}</div>` : ''}</button>${isOpen ? `<div class="files">${together}${rows}</div>` : ''}</div>`;
  }

  function allTab() {
    // A redraw while the band is still crossing picks it up where it was. The whole guide first being drawn counts as arriving.
    if (place() !== landed.at) landed = { at: place(), when: Date.now() };
    const sum = model.summary;
    const out = [`<div class="title">${esc(sum?.title ?? model.title)}</div>`];
    if (sum?.title) out.push(`<div class="hint">${model.prUrl ? `<a href="${esc(model.prUrl)}">${esc(model.title)}</a>` : esc(model.title)}</div>`);
    if (sum) out.push(md(sum.summary));
    if (model.asOf) {
      out.push(`<div class="card warn" id="asof"><header><span>Shown as it was at ${esc(model.asOf.slice(0, 7))}</span></header><div class="in"><div class="hint">This review was opened again at the commit it was last seen at. It follows no new commits.${model.archived ? ' It is archived, and stays so: End Review puts it away again.' : ''}${model.agent ? '' :' The agent it had is not attached: one started here starts fresh.'}</div></div></div>`);
    }
    out.push(head(), guideState());

    if (model.goals?.items.length) {
      const asked = model.goals.items.filter((i) => i.status !== 'unasked');
      const met = asked.filter((i) => i.status === 'met').length;
      out.push(`<div class="card" id="goals"><header><span>Goals</span><small>${met} of ${asked.length} met</small></header><div class="in">
        ${model.goals.items.map((i) => `<div class="item"><div class="top"><span class="badge ${i.status}">${GOAL[i.status]}</span>${ref(i.file, i.line)}</div>${md(i.text)}${i.note ? `<div class="hint">${md(i.note)}</div>` : ''}</div>`).join('')}
        ${model.goals.against ? `<div class="hint">Compared with: ${esc(model.goals.against)}.</div>` : ''}</div></div>`);
    }
    if (sum?.checklist.length) {
      out.push(`<div class="card warn"><header><span>Merge checklist</span><small>${sum.checklist.length}</small></header><div class="in">
        ${sum.checklist.map((b) => `<div class="item"><div class="top"><span></span>${ref(b.file, b.line)}</div>${md(b.text)}</div>`).join('')}</div></div>`);
    }
    if (model.sections.length) {
      if (model.guide.state !== 'none') out.push('<div class="label" id="order">Reading order</div>');
      if (model.guide.state === 'ready' && model.agent) {
        out.push('<div class="hint"><button type="button" class="link" data-act="reviewSections">Review sections in depth</button>: the agent reads every file of the sections you tick.</div>');
      }
      model.sections.forEach((s, n) => out.push(section(s, n)));
    }
    for (const t of model.tours) {
      out.push(`<div class="card" id="tour-${esc(t.id)}"><header><span>Tour: ${esc(t.title)}</span><small>${t.steps.length} ${t.steps.length === 1 ? 'step' : 'steps'}</small></header><div class="in">
        ${t.start ? `<div class="hint">${esc(t.start.replace(/[.\s]+$/, ''))}. Click a step to open it in the editor.</div>` : ''}
        ${model.tourAt && model.tourAt.id === t.id ? '<div class="hint"><button type="button" class="link" data-act="endTour">Leave the tour</button></div>' : ''}<div>
        ${t.steps
          .map((s, i) => {
            const on = model.tourAt && model.tourAt.id === t.id && model.tourAt.index === i;
            const tag = stepTag(s);
            return `<div class="step${s.status === 'untouched' ? ' untouched' : ''}${on ? ' on' : ''}"><span class="layer">${esc(s.label ?? '')}</span><span class="rail"></span>
              <div class="txt"><button type="button" class="link sym" data-act="step" data-tour="${esc(t.id)}" data-index="${i}">${esc(s.name)}</button> ${tag}${s.note ? md(s.note) : ''}</div></div>`;
          })
          .join('')}</div></div></div>`);
    }
    if (model.questions.length) {
      const all = Object.values(model.files).flatMap((f) => f.findings);
      const qs = model.questions.map((id) => all.find((f) => f.threadId === id)).filter(Boolean);
      if (qs.length) out.push(`<div class="card" id="questions"><header><span>Questions for the author</span><small>${qs.length}</small></header><div class="in">${qs.map(finding).join('')}</div></div>`);
    }
    if (sum?.untested.length) {
      out.push(`<div class="card"><header><span>Not tested</span><small>${sum.untested.length}</small></header><div class="in">${sum.untested.map((g) => md(g)).join('')}</div></div>`);
    }
    out.push(dismissed(model.dismissed, 'Dismissed'));
    out.push(`<div class="hint">${model.general ? `${model.general} ${model.general === 1 ? 'thread' : 'threads'} about the review as a whole. ` : ''}<button type="button" class="link" data-act="overview">Open the overview page</button> to comment on the review as a whole.</div>`);
    return out.join('');
  }

  /** The tour step the editor is on, as one string. While it is on one, the tour is what is being read. */
  const stepOn = () => {
    const t = model.tourAt && model.tours.find((x) => x.id === model.tourAt.id);
    const s = t && t.steps[model.tourAt.index];
    return s && onStep(s) ? `${t.id} ${model.tourAt.index}` : undefined;
  };
  // The whole guide keeps the editor's place in sight: the ringed step while the editor is on a tour step, or
  // else the open file's row, or the section that is open as one diff.
  const marked = () => (stepOn() && document.querySelector('.step.on')) || document.querySelector('.f.cur') || document.querySelector('.sec.here');
  /** Whether a row or a step is wholly on screen, or a section's top is (a section can be taller than the view). */
  const inView = (el) => {
    const r = el.getBoundingClientRect();
    return r.top >= (root.querySelector('.tabs')?.offsetHeight ?? 0) && (el.classList.contains('sec') ? r.top <= window.innerHeight - 80 : r.bottom <= window.innerHeight);
  };
  let followed = {};
  // The file a click in the whole guide asked for. Its row may be far from what was clicked, and is not gone to.
  let asking;
  /**
   * Scrolls to the editor's place, once for each place and only when it is out of sight, so a place clicked in
   * the guide itself moves nothing: a row in the reading order, a cell of the meter, a file named on a card, or
   * a step on a timeline. `asked` is true when this draw was a jump to somewhere named: that place wins. A view
   * that is folded away waits until it can be seen.
   */
  function follow(asked) {
    const at = place();
    if (!at || document.hidden || !window.innerHeight) return;
    const step = stepOn();
    // Another step in the same file is a new place. Leaving a tour is not: the editor has not moved.
    const same = at === followed.at && (!step || step === followed.step);
    const mine = at === asking;
    if (at !== followed.at) asking = undefined;
    followed = { at, step };
    const el = marked();
    if (same || mine || asked || !el) return;
    // Include the heading when it and the active row fit below the tabs.
    const section = el.closest('.sec');
    const top = root.querySelector('.tabs')?.offsetHeight ?? 0;
    if (section && section !== el) {
      const start = section.getBoundingClientRect().top;
      if (el.getBoundingClientRect().bottom - start <= innerHeight - top - 8) {
        if (start < top || !inView(el)) section.scrollIntoView({ block: 'start' });
        return;
      }
    }
    if (inView(el)) return;
    // A row that is cut off at an edge moves just enough to show; one that is out of sight goes to the middle.
    const r = el.getBoundingClientRect();
    const partly = r.bottom > 0 && r.top < window.innerHeight;
    el.scrollIntoView({ block: el.classList.contains('sec') ? 'start' : partly ? 'nearest' : 'center' });
  }

  function switchTab(threads, anchor = 'resume') {
    if (ui.threads) ui.threadY = document.getElementById('results')?.scrollTop ?? 0;
    else ui.guideY = document.scrollingElement.scrollTop;
    ui.threads = threads;
    save();
    draw(anchor);
  }

  function reportResults() {
    const expanded = root.querySelector('.result[aria-expanded=true]');
    const results = document.getElementById('results');
    post({ type: 'shown', conversation: expanded?.dataset.thread ?? null, origin: expanded?.querySelector('.origin')?.textContent ?? null,
      match: root.querySelector('.match mark')?.textContent ?? null,
      filename: root.querySelector('.result .filename')?.textContent ?? null,
      overflow: !!results && results.scrollWidth > results.clientWidth,
      entries: root.querySelectorAll('.entry').length, replyLength: document.getElementById('reply')?.value.length ?? 0,
      filters: root.querySelector('.filters')?.textContent ?? null,
      results: inThreads() ? [...root.querySelectorAll('.result')].map((el) => el.dataset.thread).join(' ') : null,
      unread: model.conversations.filter((t) => t.unread).length, bubble: root.querySelector('.f.cur .bubble')?.textContent.trim() ?? null });
  }

  function draw(anchor) {
    const threads = !!model && !!inThreads();
    if (anchor === 'top') limit = pageSize;
    if (threads !== threadMode) {
      threadMode = threads;
      root.classList.toggle('thread-mode', threads);
      post({ type: 'threadMode', active: threads });
    }
    if (!model) {
      root.innerHTML = '<div class="body"><div class="hint">No review is open.</div></div>';
      return hideTip();
    }
    const scroller = document.getElementById('results') ?? document.scrollingElement;
    const y = anchor === 'resume' ? (ui[ui.threads ? 'threadY' : 'guideY'] ?? 0) : scroller.scrollTop;
    const active = document.activeElement;
    // Distinguish the same file in a meter cell, a file row and a line reference.
    const identity = (el) => JSON.stringify([el.closest('.meter, .files, .touring')?.className, el.dataset]);
    const key = root.contains(active) && active.matches('button, [data-view]') ? identity(active) : undefined;
    const typing = active?.matches('#search, #reply') && !anchor;
    const previous = root.querySelector('.expanded');
    const oldTop = previous?.getBoundingClientRect().top;
    const oldCursor = typing && active.selectionStart;
    const oldEnd = typing && active.selectionEnd;
    const body = pane === 'file' ? attention() + fileTab() : threads ? inbox() : allTab();
    root.innerHTML = `${pane === 'all' ? tabs() : ''}<div class="body">${body}</div>`;
    enableReply();
    document.documentElement.style.setProperty('--tab-height', `${root.querySelector('.tabs')?.offsetHeight ?? 0}px`);
    document.documentElement.style.setProperty('--recovery-height', `${root.querySelector('.recovery')?.offsetHeight ?? 0}px`);
    if (typing) {
      const input = document.getElementById(active.id);
      input?.focus({ preventScroll: true });
      input?.setSelectionRange(oldCursor, oldEnd);
      if (input) input.scrollTop = active.scrollTop;
    }
    if (key && anchor !== 'expand') {
      const next = [...root.querySelectorAll('button, [data-view]')].find((el) => identity(el) === key);
      if (next && !next.disabled) next.focus({ preventScroll: true });
      else if (threads) (root.querySelector('#reply') ?? root.querySelector('#search'))?.focus({ preventScroll: true });
    }
    const target = anchor && document.getElementById(anchor);
    if (threads) {
      const list = document.getElementById('results');
      const expanded = root.querySelector('.expanded');
      list.scrollTop = anchor === 'top' ? 0 : y;
      if (expanded && anchor === 'expand') {
        expanded.querySelector('.result').focus({ preventScroll: true });
        list.scrollTop += expanded.getBoundingClientRect().top - list.getBoundingClientRect().top;
      } else if (expanded && !anchor && oldTop !== undefined) {
        // A new reply can reorder the list. Keep the open conversation at the same height.
        list.scrollTop += expanded.getBoundingClientRect().top - oldTop;
      }
    } else if (target) target.scrollIntoView({ block: 'start' });
    else document.scrollingElement.scrollTop = anchor === 'top' ? 0 : y;
    if (target && target.matches('.card, .sec')) jumped = { id: anchor, when: Date.now() };
    // A redraw while the band is still crossing picks it up where it was.
    const arrived = Date.now() - jumped.when < LAND_MS && jumped.id && document.getElementById(jumped.id);
    if (arrived) {
      arrived.classList.add('arrived');
      arrived.style.setProperty('--since', `-${Date.now() - jumped.when}ms`);
    }
    if (pane === 'all' && !inThreads()) follow(!!anchor);
    if (pane === 'all') reportResults();
    // A card that is up says what is true now: a click on its cell has just changed the file it describes.
    const hovered = tipFile !== undefined && [...document.querySelectorAll('.meter button')].find((c) => c.dataset.file === tipFile);
    if (hovered) showTip(hovered);
    else hideTip();
    // What is on screen now, said back so the end-to-end test can check the page itself and not only the model.
    const text = (selector) => document.querySelector(selector)?.textContent ?? null;
    const file = (selector) => document.querySelector(selector)?.dataset.file ?? null;
    if (pane === 'file') post({
      type: 'shown',
      path: file('.card .path'), dir: text('.card .path .dir'), touring: text('.touring .sym'),
      onTour: document.querySelectorAll('.ontour').length, cards: document.querySelectorAll('.card .path').length, quiet: text('.quiet'),
      recommendations: [...document.querySelectorAll('.recommendation')].map((el) => el.textContent).join(' | ') || null,
    });
    else post({ type: 'shown', asOf: text('#asof header span'), ring: text('.step.on .sym'), here: text('.sec.here strong'), cur: file('.f.cur .name'), folders: [...document.querySelectorAll('.sec .d')].map((d) => `${d.querySelector('.base').textContent} ${d.querySelector('.n').textContent}`).join(' | ') || null, inset: document.querySelector('.sec .d') ? [...document.querySelectorAll('.files .d, .files .f')].map((r) => parseFloat(getComputedStyle(r).paddingLeft)).join(' ') : null, meter: [...document.querySelectorAll('.meter .cur')].map((c) => c.dataset.file).join(' ') || null, arrived: document.querySelector('.arrived')?.id ?? null, seen: !!marked() && inView(marked()), y: Math.round(document.scrollingElement.scrollTop), glow: !!document.querySelector('.sec.here') && getComputedStyle(document.querySelector('.sec.here')).boxShadow !== 'none' });
  }

  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const d = t.dataset;
    switch (d.act) {
      case 'whole':
        return switchTab(false);
      case 'threads':
        if (ui.threads && ui.scope) {
          ui.scope = undefined;
          return switchTab(true, 'top');
        }
        return switchTab(true);
      case 'fileThreads':
        selected = undefined;
        Object.assign(ui, { filter: 'All', query: '', scope: d.file });
        return switchTab(true, 'top');
      case 'clearScope':
        ui.scope = undefined;
        return switchTab(true, 'top');
      case 'more': {
        const shown = root.querySelectorAll('.result').length;
        limit = shown + pageSize;
        draw();
        return root.querySelectorAll('.result')[shown]?.focus();
      }
      case 'filter':
        selected = undefined;
        ui.filter = d.filter;
        switchTab(true, 'top');
        return root.querySelector('.filters [aria-pressed=true]')?.focus({ preventScroll: true });
      case 'toggleThread':
        if (selected !== d.thread) return post({ type: 'thread', thread: d.thread });
        selected = undefined;
        draw();
        return [...root.querySelectorAll('.result')].find((row) => row.dataset.thread === d.thread)?.focus({ preventScroll: true });
      case 'inline':
        return post({ type: 'thread', thread: d.thread, inline: true });
      case 'read':
        return post({ type: 'read', thread: d.thread, review: model.review });
      case 'sendDraft':
        if (sending.has(selected)) return;
        sending.add(selected);
        post({ type: 'sendDraft', thread: selected, review: model.review, comment: d.comment });
        return draw();
      case 'draft':
      case 'send': {
        const input = document.getElementById('reply');
        if (!input.value.trim()) return input.focus();
        const send = d.act === 'send';
        if (send && sending.has(selected)) return;
        if (send) sending.add(selected);
        post({ type: 'reply', review: model.review, thread: selected, text: input.value, send });
        drafts.delete(selected);
        return draw();
      }
      case 'goFile':
        return post({ type: 'open', file: d.to });
      case 'goSec':
        return post({ type: 'section', id: d.to });
      case 'sec': {
        const now = t.getAttribute('aria-expanded') === 'true';
        ui.open[d.sec] = !now;
        save();
        return draw();
      }
      case 'dir': {
        ui.open[`dir:${d.dir}`] = t.getAttribute('aria-expanded') !== 'true';
        save();
        return draw();
      }
      case 'section':
        return post({ type: 'section', id: d.sec });
      case 'nextSec': {
        post({ type: 'viewed', file: changedIn(model.sections[Number(d.sec)]), on: true });
        return Number(d.next) >= 0 ? post({ type: 'section', id: model.sections[Number(d.next)].id }) : undefined;
      }
      case 'open':
        if (pane === 'all') asking = d.file;
        return post({ type: 'open', file: d.file, line: d.line ? Number(d.line) : undefined });
      case 'next':
        if (!model.files[d.file].outside) post({ type: 'viewed', file: d.file, on: true });
        return post({ type: 'open', file: d.next });
      case 'step':
        return post({ type: 'step', tour: d.tour, index: Number(d.index) });
      case 'tourTo':
        return model.tourAt ? post({ type: 'step', tour: model.tourAt.id, index: Number(d.to) }) : undefined;
      case 'toTour':
        return post({ type: 'toGuide', anchor: `tour-${d.tour}` });
      case 'promote':
        return post({ type: d.act, review: model.review, thread: d.thread, comment: d.comment });
      case 'fix':
      case 'dismiss':
        return post({ type: d.act, thread: d.thread, comment: d.comment });
      case 'restore':
        return post({ type: 'restore', comment: d.comment });
      case 'thread':
        return post({ type: 'thread', thread: d.thread });
      case 'askFile':
        return post({ type: 'askFile', file: d.file });
      default:
        return post({ type: d.act }); // guide, agent, overview, endTour
    }
  });
  root.addEventListener('input', (e) => {
    if (e.target.id === 'reply') {
      drafts.set(selected, e.target.value);
      enableReply();
    }
    if (e.target.id !== 'search') return;
    selected = undefined;
    limit = pageSize;
    ui.query = e.target.value;
    save();
    // Keep the search field and its selection intact while typing.
    const { filters, rows } = filteredThreads();
    root.querySelector('.filters').innerHTML = filters;
    const list = document.getElementById('results');
    list.innerHTML = rows;
    list.scrollTop = 0;
    reportResults();
  });
  const cellOf = (el) => (el && el.closest ? el.closest('.meter button') : null);
  root.addEventListener('focusin', (e) => {
    const cell = cellOf(e.target);
    if (!cell) return;
    meterFile = cell.dataset.file;
    root.querySelector('.meter [tabindex="0"]').tabIndex = -1;
    cell.tabIndex = 0;
    showTip(cell);
  });
  root.addEventListener('focusout', (e) => {
    if (cellOf(e.target)) hideTip();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !tip.hidden) {
      e.preventDefault();
      return hideTip();
    }
    const cell = cellOf(e.target);
    if (!cell) return;
    const meter = cell.parentElement;
    const next = { ArrowLeft: cell.previousElementSibling, ArrowRight: cell.nextElementSibling,
      Home: meter.firstElementChild, End: meter.lastElementChild }[e.key];
    if (next instanceof HTMLElement) {
      e.preventDefault();
      next.focus();
    }
  });
  root.addEventListener('mouseover', (e) => {
    const cell = cellOf(e.target);
    if (cell) showTip(cell);
  });
  root.addEventListener('mouseout', (e) => {
    if (cellOf(e.target) && !cellOf(e.relatedTarget) && !tip.contains(e.relatedTarget)) hideTip();
  });
  tip.addEventListener('mouseleave', (e) => {
    if (!cellOf(e.relatedTarget)) hideTip();
  });
  window.addEventListener('scroll', hideTip, { passive: true });
  window.addEventListener('blur', hideTip);
  root.addEventListener('change', (e) => {
    const file = e.target.dataset && e.target.dataset.view;
    if (file) post({ type: 'viewed', file, on: e.target.checked });
  });

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m.type === 'state') {
      const oldThreads = byId;
      const sameReview = model && model.review === m.model?.review;
      model = m.model;
      byId = new Map((model?.conversations ?? []).map((t) => [t.id, t]));
      if (!byId.has(selected)) selected = undefined;
      // Which sections are open is remembered by section id, and another review can use the same ids.
      if (model && model.review !== ui.review) {
        selected = undefined;
        Object.assign(ui, { review: model.review, open: {}, followed: undefined, scope: undefined, filter: 'All', query: '', threads: false, guideY: 0, threadY: 0 });
        limit = pageSize;
        meterFile = undefined;
        announce('');
        drafts.clear();
        sending.clear();
        followed = {};
        save();
      }
      // "This File" follows the editor, and starts at its top for a newly opened file or section. The whole guide
      // stays where it was scrolled to, unless the editor's place is out of sight (see follow).
      const at = place();
      const moved = !!at && at !== ui.followed;
      if (moved) {
        ui.followed = at;
        save();
      }
      draw(moved && pane === 'file' ? 'top' : undefined);
      if (pane === 'all' && sameReview) {
        const reply = model.conversations.find((t) => t.unread && t.comments.at(-1).id !== oldThreads.get(t.id)?.comments.at(-1).id);
        if (reply) announce(`New reply in ${reply.file || 'review overview'}.`);
      }
    } else if (m.type === 'sent' && model?.review === m.review) {
      sending.delete(m.thread);
      draw();
    } else if (m.type === 'input') {
      const input = document.getElementById(m.field);
      if (input) {
        input.value = m.value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    } else if (m.type === 'click') {
      // The end-to-end test clicking something on the page.
      root.querySelector(m.selector)?.click();
    } else if (m.type === 'hover') {
      // The end-to-end test putting the pointer on something, or taking it off the page.
      if (m.selector) root.querySelector(m.selector)?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      else hideTip();
    } else if (m.type === 'reveal' && pane === 'all' && model) {
      if (m.anchor === 'threads') {
        if (m.thread && byId.has(m.thread)) {
          if (!ui.threads || !matches(byId.get(m.thread), (ui.query || '').trim().toLowerCase())) {
            Object.assign(ui, { scope: undefined, filter: 'All', query: '' });
          }
          selected = m.thread;
          return switchTab(true, 'expand');
        }
        ui.scope = undefined;
        return switchTab(true);
      }
      if (ui.threads) switchTab(false);
      draw(m.anchor || 'top');
    }
  });
  draw();
  post({ type: 'ready' });
})();
