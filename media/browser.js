// The editor owns only the selected PR, file tree and read-only diff.
'use strict';
const finder = $('.filepane input'),
  tree = $('.tree'),
  panel = $('.detail');
let pr,
  tab = 1,
  starting = false,
  split = false,
  focus = false,
  moreInfo;
const prs = new Map();
const sizes = { files: null, filesHeight: null };
function saveLayout() {
  report();
}
const handles = all('.divider');
const clamp = (n, min, max) => Math.min(max, Math.max(min, Math.round(n)));
const mobile = () => root.clientWidth <= 690;
let drag = null;
function sizePanes() {
  const w = root.clientWidth;
  const vertical = mobile();
  const dmin = Math.min(394, Math.max(312, Math.round(w * 0.45)));
  const available = w - dmin;
  const width = clamp(sizes.files ?? Math.min(320, w * 0.29), 157, available);
  const height = clamp(sizes.filesHeight ?? 148, 76, 360);
  root.style.setProperty('--file-width', width + 'px');
  root.style.setProperty('--file-height', height + 'px');
  handles.forEach((el) => {
    const [min, max, current] = vertical ? [76, 360, height] : [157, available, width];
    el.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical');
    el.setAttribute('aria-valuemin', min);
    el.setAttribute('aria-valuemax', max);
    el.setAttribute('aria-valuenow', current);
    el.setAttribute('aria-valuetext', current + ' pixels');
  });
  $('[data-a=resetwidths]').hidden = !Object.values(sizes).some(Number.isFinite);
}
function resetSizes() {
  for (const key of Object.keys(sizes)) sizes[key] = null;
  sizePanes();
  reveal();
  saveLayout();
}
function adjust(handle, px) {
  const key = handle.dataset.edge + (mobile() ? 'Height' : '');
  sizes[key] = clamp(px, +handle.getAttribute('aria-valuemin'), +handle.getAttribute('aria-valuemax'));
  sizePanes();
}
function finishDrag(e) {
  if (!drag || drag.id !== e.pointerId) return;
  if (e.type === 'pointerup' && e[drag.axis] !== drag.offset) adjust(drag.el, drag.size + e[drag.axis] - drag.offset);
  drag.el.classList.remove('dragging');
  drag = null;
  root.removeAttribute('data-resizing');
  saveLayout();
}
for (const el of handles) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag) return;
    e.preventDefault();
    el.focus({ preventScroll: true });
    const axis = mobile() ? 'clientY' : 'clientX';
    drag = { id: e.pointerId, el, axis, offset: e[axis], size: +el.getAttribute('aria-valuenow') };
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    root.setAttribute('data-resizing', '');
  });
  el.addEventListener('pointermove', (e) => {
    if (drag?.id !== e.pointerId) return;
    const delta = e[drag.axis] - drag.offset;
    if (delta || drag.moved) {
      drag.moved = true;
      adjust(el, drag.size + delta);
    }
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(name, finishDrag);
  el.addEventListener('dblclick', resetSizes);
  el.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 40 : 12;
    const now = +el.getAttribute('aria-valuenow');
    const values = {
      Home: 0,
      End: Infinity,
      ArrowLeft: now - step,
      ArrowRight: now + step,
      ArrowUp: now - step,
      ArrowDown: now + step,
    };
    if (e.key === 'Enter') {
      e.preventDefault();
      resetSizes();
      return;
    }
    if (!Object.hasOwn(values, e.key)) return;
    e.preventDefault();
    adjust(el, values[e.key]);
    saveLayout();
  });
}
new ResizeObserver(sizePanes).observe(root);

const counts = (files) =>
  `<span class="counts"><span class="plus">+${files.reduce((n, f) => n + f.added, 0)}</span><span class="minus">−${files.reduce((n, f) => n + f.deleted, 0)}</span></span>`;
const tabs = ['Overview', 'Files', 'Discussion'];

function receive(m) {
  if (m.type === 'local') {
    moreInfo = m;
    $('.branch-name').innerHTML = icon('branch') + esc(m.branch || 'Detached HEAD');
    if ($('[data-a=start]')) $('[data-a=start]').innerHTML = startLabel();
    return;
  }
  if (m.type !== 'select') return;
  if (m.refresh) prs.clear();
  if (pr) {
    pr.scroll = tree.scrollTop;
    pr.query = finder.value;
    pr.diffScroll = panel.scrollTop;
  }
  const { item, position, layout } = m;
  if (!pr && layout) {
    Object.assign(sizes, layout.sizes);
    split = layout.split;
  }
  if (!prs.has(item.id)) {
    prs.set(item.id, { ...item, files: [], dirs: [], opened: new Set(), index: 0, ...position });
  }
  pr = prs.get(item.id);
  moreInfo = m;
  $('.branch-name').innerHTML = icon('branch') + esc(m.branch || 'Detached HEAD');
  finder.value = pr.query || '';
  tab = pr.tab ?? 1;
  panel.scrollTop = 0;
  clearTimeout(debounce);
  draw();
  tree.scrollTop = pr.scroll || 0;
  panel.scrollTop = pr.diffScroll || 0;
  reveal();
  const selected = pr;
  if (!pr.started) debounce = setTimeout(() => readPr(selected, selected.path), 120);
  else ensurePreview();
}
let debounce;
function startLabel() {
  if (pr.id === moreInfo.activePR) return 'Return to review ' + icon('arrow');
  return (moreInfo.saved.includes(pr.id) ? 'Resume' : 'Start') + ' review ' + icon('arrow');
}
async function readPr(p, path) {
  p.started = true;
  const id = p.id;
  try {
    Object.assign(p, await request('details', { id }));
    if (pr === p) {
      draw();
      ensurePreview();
    }
    if (prs.get(p.id) !== p) return;
    const snapshot = await request('files', { id });
    p.files = snapshot.files;
    p.tree = snapshot.tree;
    for (const [index, f] of p.files.entries()) {
      f.index = index;
      const slash = f.path.lastIndexOf('/');
      f.name = f.path.slice(slash + 1);
      f.dir = f.path.slice(0, Math.max(0, slash));
    }
    // Use the same compact folder hierarchy as the active review. Only explicit folds hide files.
    function indexFolders(entries) {
      for (const entry of entries) {
        if (!entry.children) continue;
        entry.index = p.dirs.push(entry.dir) - 1;
        indexFolders(entry.children);
      }
    }
    indexFolders(p.tree);
    p.index = Math.max(
      0,
      p.files.findIndex((f) => f.path === path),
    );
    p.opened = new Set(p.dirs.filter((dir) => !p.folded?.includes(dir)));
  } catch (e) {
    p.error = e.message;
  }
  p.loaded = true;
  if (pr === p) {
    draw();
    tree.scrollTop = p.scroll || 0;
    reveal();
    panel.scrollTop = p.diffScroll || 0;
    ensurePreview();
  }
}
function currentFile() {
  return pr?.files[pr.index];
}
function filtered() {
  const term = finder.value.trim().toLowerCase();
  return pr?.files.filter((f) => f.path.toLowerCase().includes(term) || f.oldPath?.toLowerCase().includes(term)) ?? [];
}
function reveal() {
  const active = $('.entry[aria-current=true]');
  if (!active || focus) return;
  const box = tree.getBoundingClientRect(),
    item = active.getBoundingClientRect();
  if (item.top < box.top || item.bottom > box.bottom) tree.scrollTop += item.top - box.top - box.height / 3;
}
function drawTree() {
  if (!pr?.files.length) {
    $('.treehead').textContent = 'Changed files';
    tree.innerHTML = !pr ? '' : pr.error ? errorBox(pr.error) : empty(pr.loaded ? 'No changed files.' : 'Loading files…');
    return;
  }
  const list = filtered(),
    search = !!finder.value.trim();
  const visible = new Map(list.map((f) => [f.path, f]));
  const folders = pr.dirs.length;
  $('.treehead').innerHTML = `<span>${search ? list.length + ' of ' : ''}${pr.files.length} file${pr.files.length === 1 ? '' : 's'}
 ${!search && folders ? `<span class="folders-label"> · ${folders} folder${folders === 1 ? '' : 's'}</span>` : ''}</span>
 ${search ? '<button data-a="clearfiles">Clear filter</button>' : folders ? `<button data-a="foldall">${pr.opened.size ? 'Collapse all' : 'Expand all'}</button>` : ''}`;
  function render(entry) {
    if (entry.children) {
      const count = search ? entry.files.filter((path) => visible.has(path)).length : entry.files.length;
      if (!count) return '';
      const open = search || pr.opened.has(entry.dir);
      const heading = `<button class="folder" data-a="folder" data-v="${entry.index}" aria-expanded="${open}"
        title="${esc(entry.dir)}" ${search ? 'disabled' : ''}>${icon(open ? 'down' : 'right')}${icon('folder')}
        <span>${esc(entry.name)}</span><small>${count}</small></button>`;
      return (
        heading +
        (open ? `<div class="children" role="group" aria-label="${esc(entry.dir)}">${entry.children.map(render).join('')}</div>` : '')
      );
    }
    const f = visible.get(entry.file);
    if (!f) return '';
    const status = f.status === 'A' ? 'plus' : f.status === 'D' ? 'minus' : 'gold';
    return `<button class="entry" data-a="file" data-v="${f.index}" aria-current="${currentFile() === f}"
      title="${esc(f.path)}">${icon('file')}<span>${esc(f.name)}</span><b class="${status}">${esc(f.status)}</b></button>`;
  }
  const active = document.activeElement;
  tree.innerHTML = pr.tree.map(render).join('') || empty('No files match this path.');
  if (!active.isConnected) restoreFocus(active.dataset);
}
function showParents(f) {
  if (!f) return;
  for (const dir of pr.dirs) if (f.path.startsWith(dir + '/')) pr.opened.add(dir);
}
function selectFile(f) {
  if (!f) return;
  tab = 1;
  pr.index = f.index;
  pr.diffScroll = 0;
  showParents(f);
  if (!filtered().includes(f)) finder.value = '';
  panel.scrollTop = 0;
  drawTree();
  drawDetail();
  reveal();
  ensurePreview();
}
function step(delta) {
  const list = filtered(),
    i = list.indexOf(currentFile());
  if (list.length) selectFile(list[i < 0 ? (delta > 0 ? 0 : list.length - 1) : (i + delta + list.length) % list.length]);
}
function syntax(s) {
  if (s.trim().startsWith('//')) return `<span class="dir">${esc(s)}</span>`;
  return s
    .split(
      /('[^']*'|\b(?:import|from|type|export|function|const|let|while|if|return|undefined|async|await|new)\b|\b\d+\b|\b\w+(?=\())/g,
    )
    .map((v, i) =>
      i % 2
        ? `<span class="${v.startsWith("'") || /^\d/.test(v) ? 'str' : /^(import|from|type|export|function|const|let|while|if|return|undefined|async|await|new)$/.test(v) ? 'kw' : 'fn'}">${esc(v)}</span>`
        : esc(v),
    )
    .join('');
}
function hunkHtml(hunk) {
  let old = hunk.old,
    now = hunk.now;
  const rows = hunk.lines.map((line) => {
    const op = line[0];
    if (op === '\\') return { op: '', old: '', now: '', code: esc(line) };
    return {
      op: op === ' ' ? '' : op,
      old: op === '+' ? '' : old++,
      now: op === '-' ? '' : now++,
      code: syntax(line.slice(1)) || '&nbsp;',
    };
  });
  function cell(r, side) {
    if (!r) return '<div class="cell blank"></div>';
    return `<div class="cell ${r.op === '+' ? 'add' : r.op === '-' ? 'del' : ''}">${side === 'r' ? '' : '<span>' + r.old + '</span>'}${side === 'l' ? '' : '<span>' + r.now + '</span>'}<span class="sign">${r.op}</span><code>${r.code}</code></div>`;
  }
  let html = '';
  for (let i = 0; i < rows.length; ) {
    const r = rows[i];
    if (!split) {
      html += '<div class="row">' + cell(r) + '</div>';
      i++;
      continue;
    }
    const a = [],
      b = [];
    if (!r.op) {
      a.push(r);
      b.push(r);
      i++;
    } else
      while (rows[i]?.op) {
        (rows[i].op === '+' ? b : a).push(rows[i++]);
      }
    for (let j = 0; j < Math.max(a.length, b.length); j++) html += '<div class="row">' + cell(a[j], 'l') + cell(b[j], 'r') + '</div>';
  }
  return html;
}

function renderDiff(f) {
  const data = pr.preview;
  if (!data || data.file !== f) return empty('Loading diff…');
  if (data.error) return errorBox(data.error);
  if (data.note) return empty(data.note);
  const digits = Math.max(3, ...data.hunks.map((h) => String(Math.max(h.old, h.now) + h.lines.length).length + 1));
  const html = data.hunks.map((h) => `<div class="context">@@ −${h.old} +${h.now} @@</div>${hunkHtml(h)}`).join('');
  return (
    (split ? `<div class="compare"><span>Before · merge base</span><span>After · #${pr.id}</span></div>` : '') +
    `<div class="code ${split ? 'split' : ''}" data-digits="${digits}">${html}</div>`
  );
}
function fileView() {
  if (!pr.loaded) return empty('Loading committed changes…');
  if (pr.error) return errorBox(pr.error);
  const f = currentFile();
  if (!f) return empty('No files changed.');
  const list = filtered(),
    i = list.indexOf(f);
  const nav = (a, label, ic) =>
    `<button class="ico" data-a="${a}" aria-label="${label}" title="${label}" ${!list.length ? 'disabled' : ''}>${icon(ic)}</button>`;
  return `<div class="tools">
 <div class="stepper">${nav('previous', 'Previous file (P)', 'up')}<span>${i < 0 ? '–' : i + 1} / ${list.length}</span>${nav('next', 'Next file (N)', 'down')}</div>
 ${f.status === 'M' && pr.preview?.file === f && pr.preview.hunks ? `<button class="link" data-a="context">${pr.more ? 'Less context' : 'More context'}</button>` : ''}
 <div class="switch"><button data-a="view" ${pressed(0, +split)}>${icon('unified')}Unified</button><button data-a="view" ${pressed(1, +split)}>${icon('split')}Split</button></div>
 <button class="ico" data-a="focus" aria-label="${focus ? 'Restore panes' : 'Expand diff'}" title="${focus ? 'Restore panes' : 'Expand diff'} (F)">${icon(focus ? 'shrink' : 'expand')}<span class="expand-label">${focus ? 'Restore panes' : 'Expand diff'} (F)</span></button></div>
 <div class="files" tabindex="0" role="region" aria-label="File diff"><div class="file"><div class="filebar">${icon('file')}
 <span class="fname">${f.oldPath ? esc(f.oldPath) + ' → ' : ''}${esc(f.path)}${f.mode ? ' · ' + esc(f.mode) : ''}</span>${counts([f])}</div>${renderDiff(f)}</div></div>`;
}
function overview() {
  const folders = new Map();
  for (const f of pr.files) {
    if (!folders.has(f.dir)) folders.set(f.dir, []);
    folders.get(f.dir).push(f);
  }
  return `<div class="textpanel"><h2>Description</h2><p class="prose">${esc(pr.description || 'No description provided.')}</p>
 ${!folders.size ? '' : `<h2>Changes by folder</h2><div class="overviewdirs">${[...folders].map(([dir, files]) => `<button class="filelink" data-a="file" data-v="${files[0].index}">${icon('folder')}${esc(dir || 'Repository root')} ${badge(files.length)}${counts(files)}</button>`).join('')}</div>`}</div>`;
}
function discussion() {
  if (pr.threadError) return errorBox(pr.threadError);
  if (!pr.threads) return empty('Loading discussion…');
  return `<div class="textpanel">${
    pr.threads
      .map((t) => {
        const file = t.file && pr.files.find((f) => f.path === t.file || f.oldPath === t.file);
        const label = esc(t.file) + (t.range ? ':' + Number(t.range[0]) : '');
        return `<div class="comment">${file ? `<button class="link" data-a="file" data-v="${file.index}">${label}${icon('arrow')}</button>` : label}
   ${t.resolved ? ' · Resolved' : ''}${t.note ? ' · ' + esc(t.note) : ''}
   ${t.comments
     .map(
       (
         c,
       ) => `<div class="threadhead">${avatar(c.author)}<strong>${esc(c.author)}</strong><time>${esc(new Date(c.ts).toLocaleString())}</time></div>
   <p class="prose">${esc(c.body)}</p>`,
     )
     .join('')}</div>`;
      })
      .join('') || empty('No comments yet.')
  }</div>`;
}
async function ensurePreview() {
  const p = pr,
    f = currentFile();
  if (!p) return;
  const id = p.id;
  if (tab === 2 && !p.readingThreads) {
    p.readingThreads = true;
    try {
      p.threads = await request('threads', { id });
    } catch (e) {
      p.threadError = e.message;
    }
    if (pr === p && tab === 2) drawDetail();
  }
  if (tab !== 1 || !f || p !== pr || f !== currentFile()) return;
  const more = !!p.more;
  if (p.preview?.file === f && p.preview.more === more) return;
  // Hold one rendered file per PR. Replacing this object invalidates any older response.
  const preview = (p.preview = { file: f, more });
  try {
    Object.assign(preview, await request('diff', { id, index: f.index, more }));
  } catch (e) {
    preview.error = e.message;
  }
  if (pr === p && p.preview === preview && tab === 1) {
    drawDetail();
    if (p.diffScroll) panel.scrollTop = p.diffScroll;
    p.diffScroll = 0;
  }
}
function drawDetail() {
  const active = document.activeElement;
  const previous = panel.contains(active) ? active.dataset : null;
  if (!pr) return;
  panel.innerHTML = `<div class="summary">
 <div class="headline"><h1>${pr.draft ? 'Draft · ' : ''}${esc(pr.title)} <span class="id">#${pr.id}</span></h1>
 <button class="mainbtn" data-a="start" ${starting ? 'disabled' : ''}>${startLabel()}</button></div>
 <div class="person">${avatar(pr.author)}${esc(pr.author)} <span class="branch">${pr.fork ? 'Fork ' : ''}<b>${esc(pr.sourceRef)}</b>${icon('arrow')}<b>${esc(pr.targetRef)}</b></span>
 <button class="link" data-a="online">Open online ↗</button></div>
 </div><nav class="tabs" aria-label="Pull request details">${tabs.map((t, i) => `<button data-a="tab" ${pressed(i, tab)}>${t}${i === 1 && pr.loaded && !pr.error ? badge(pr.files.length) : i === 2 && pr.threads ? badge(pr.threads.length) : ''}</button>`).join('')}${pr.files.length ? counts(pr.files) : ''}</nav>
 ${tab === 0 ? overview() : tab === 1 ? fileView() : discussion()}`;
  const code = $('.code');
  if (code) code.style.setProperty('--digits', code.dataset.digits + 'ch');
  const file = currentFile()?.path;
  $('.sr').textContent = pr.title + ', ' + tabs[tab] + (file && tab === 1 ? ', ' + file : '');
  if (previous?.a) restoreFocus(previous);
  else if (active.matches('.files')) $('.files')?.focus({ preventScroll: true });
  report();
}

function report() {
  if (!pr) return;
  pr.tab = tab;
  const state = { pr: pr.id, file: currentFile()?.path, rows: all('.row').length, split, focus, entries: all('.tree .entry').length };
  const position =
    pr.loaded && !pr.error
      ? {
          path: state.file,
          query: finder.value,
          tab,
          scroll: tree.scrollTop,
          diffScroll: panel.scrollTop,
          folded: pr.dirs.filter((dir) => !pr.opened.has(dir)),
        }
      : undefined;
  vscode.postMessage({ type: 'shown', state, position, layout: { split, sizes } });
}
let scrollTimer;
for (const el of [tree, panel])
  el.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(report, 150);
  });
function draw() {
  root.toggleAttribute('data-focus', focus);
  sizePanes();
  drawTree();
  drawDetail();
}
async function start() {
  if (starting || !pr) return;
  starting = true;
  report();
  drawDetail();
  try {
    await request('start', { id: pr.id });
  } catch (e) {
    showError(e);
  } finally {
    starting = false;
    drawDetail();
  }
}
function showError(e) {
  $('.notice').textContent = e.message;
}
function restoreFocus({ a, v }) {
  const el = all('[data-a]').find((b) => b.dataset.a === a && b.dataset.v === v);
  el?.focus({ preventScroll: true });
}
function act(a, v) {
  switch (a) {
    case 'start':
      return start();
    case 'online':
      return request('online', { id: pr.id }).catch(showError);
    case 'help':
      return $('.help').showModal();
    case 'resetwidths':
      return resetSizes();
    case 'folder': {
      const dir = pr.dirs[v];
      if (pr.opened.has(dir)) pr.opened.delete(dir);
      else pr.opened.add(dir);
      drawTree();
      return report();
    }
    case 'foldall':
      if (pr.opened.size) pr.opened.clear();
      else pr.opened = new Set(pr.dirs);
      drawTree();
      return report();
    case 'file':
      return selectFile(pr.files[v]);
    case 'next':
      return step(1);
    case 'previous':
      return step(-1);
    case 'clearfiles':
      finder.value = '';
      showParents(currentFile());
      break;
    case 'focus':
      if (!pr || tab !== 1) return;
      focus = !focus;
      break;
    case 'tab':
      tab = v;
      focus = false;
      panel.scrollTop = 0;
      break;
    case 'context':
      pr.more = !pr.more;
      pr.preview = undefined;
      break;
    case 'view':
      split = !!v;
      break;
    default:
      return;
  }
  saveLayout();
  draw();
  reveal();
  ensurePreview();
}
root.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-a]');
  if (!b) return;
  act(b.dataset.a, Number(b.dataset.v));
  if (e.detail === 0 && !b.isConnected) restoreFocus(b.dataset);
});
finder.addEventListener('input', () => {
  drawTree();
  tree.scrollTop = 0;
  if (tab === 1) drawDetail();
});
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented || $('dialog[open]')) return;
  const k = e.key.toLowerCase();
  if (e.target === finder) {
    if (k === 'escape') {
      e.target.value = '';
      e.target.blur();
      act('clearfiles');
    }
    if (k === 'enter') {
      e.target.blur();
      selectFile(filtered()[0]);
    }
    return;
  }
  if (k !== 'escape' && !e.target.closest('.tree, .tools, .files')) return;
  if (k === 'f') {
    act('focus');
    $('[data-a=focus]')?.focus({ preventScroll: true });
  }
  if (k === '/') {
    e.preventDefault();
    if (focus) act('focus');
    finder.focus();
    finder.select();
  }
  if (k === 'escape') {
    if (focus) act('focus');
    else if (finder.value) act('clearfiles');
  }
  if (k === 'j' || k === 'k') {
    vscode.postMessage({ type: 'step', delta: k === 'j' ? 1 : -1 });
  }
  if (k === 'n' || k === 'p') {
    step(k === 'n' ? 1 : -1);
    if (e.target.closest('.tree')) $('.entry[aria-current=true]')?.focus({ preventScroll: true });
  }
});
vscode.postMessage({ type: 'ready' });
