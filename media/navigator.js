// Activity Bar navigator. Preview requests carry PR numbers only.
'use strict';
const query = $('input'),
  list = $('.prlist'),
  local = $('.localList');
const filters = ['Open', 'Needs me', 'Resume'];
let prs = [],
  pr,
  localReviews = [],
  saved = [],
  filter = 0,
  historyTab,
  page = 0;
let hasMore = false,
  localOnly = false,
  identified = false,
  loading = false,
  starting = false,
  listError = '';
function receive(m) {
  if (m.type === 'step') step(m.delta);
  if (m.type === 'local') {
    saved = m.saved;
    const back = $('[data-a=return]');
    back.hidden = !m.current;
    back.textContent = '← Return to ' + m.current;
    drawList();
    if (historyTab) showReviews(historyTab);
  }
}
function remember() {
  if (historyTab || loading) return;
  vscode.postMessage({ type: 'navigation', state: { query: query.value, filter, scroll: list.scrollTop, page } });
}
let scrollTimer;
list.addEventListener('scroll', () => {
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(remember, 120);
});
function age(date) {
  const m = Math.floor((Date.now() - Date.parse(date)) / 60000);
  if (!Number.isFinite(m)) return '';
  return m < 1 ? 'now' : m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h' : Math.floor(m / 1440) + 'd';
}
function matches(which = filter) {
  const term = query.value.trim().toLowerCase();
  return prs.filter(
    (p) =>
      (which === 0 || (which === 1 && p.mine) || (which === 2 && saved.includes(p.id))) &&
      [p.title, p.author, p.sourceRef, p.targetRef, '#' + p.id].join(' ').toLowerCase().includes(term),
  );
}
// Keep keyboard focus on the same control when counts or selection redraw the list.
function keepFocus(container) {
  const active = document.activeElement;
  if (!container.contains(active) || !active.dataset.a) return () => {};
  const { a, v } = active.dataset;
  return () => [...container.querySelectorAll('[data-a]')]
    .find((b) => b.dataset.a === a && b.dataset.v === v)?.focus({ preventScroll: true });
}
function drawList() {
  const restore = keepFocus($('.prpane'));
  $('.prpane .query').hidden = $('.filters').hidden = localOnly;
  $('[data-a=pulls]').textContent = localOnly ? '← Local comparisons' : '← Pull requests';
  $('.filters').innerHTML = filters
    .map((name, i) => `<button data-a="filter" ${pressed(i, filter)}>${name} ${badge(matches(i).length)}</button>`)
    .join('');
  const rows = matches();
  let hint = '';
  if (filter === 2) hint = 'Open PRs with a local review you can resume.';
  if (filter === 1) hint = identified ? 'Direct review requests from the loaded PRs.' : 'Could not identify your account.';
  const items = rows
    .map(
      (p) => `<button class="pr" data-a="pr" data-v="${p.id}" aria-current="${pr === p}">
  <span class="line">${p.draft ? 'Draft · ' : ''}${esc(p.title)}${saved.includes(p.id) ? '<span title="Resume local review">' + icon('history') + '</span>' : ''}</span>
  <span class="by">${avatar(p.author)}${esc(p.author)} · #${p.id}<time title="${esc(p.date)}">${age(p.date)}</time></span></button>`,
    )
    .join('');
  const offerLocal = !loading && !prs.length && (localOnly || (!query.value && !filter));
  const start = `<div class="localStart">
    <strong>Review local changes</strong>
    <p>Choose HEAD to see your uncommitted edits and save drafts. No sign-in or agent needed.</p>
    <button class="mainbtn" data-a="working">Review working tree…</button>
  </div>`;
  let status = '';
  if (loading) status = empty('Loading pull requests…');
  else if (listError) status = errorBox(listError);
  else if (!localOnly && !items) status = empty('No matching pull requests.');
  list.innerHTML =
    (hint ? `<div class="resumehint">${hint}</div>` : '') +
    items +
    status +
    (offerLocal ? start : '') +
    (hasMore && !loading ? '<button class="load" data-a="more">Load more PRs</button>' : '');
  restore();
  report();
}

function report() {
  vscode.postMessage({
    type: 'navShown',
    state: {
      selected: pr?.id,
      count: prs.length,
      reviews: all('.localList article').length,
      query: query.value,
      loading,
      error: listError,
      localStart: !!$('.localStart button'),
    },
  });
}
async function load(reset, restore = {}) {
  if (loading) return;
  const previous = restore.id ?? pr?.id;
  if (reset) {
    prs = [];
    pr = undefined;
    page = 0;
    hasMore = false;
  }
  loading = true;
  listError = '';
  drawList();
  try {
    do {
      const result = await request('list', { page: page + 1 });
      localOnly = !!result.localOnly;
      page++;
      saved = result.saved;
      identified = result.identified;
      hasMore = result.hasMore;
      for (const item of result.items) if (!prs.some((p) => p.id === item.id)) prs.push(item);
    } while (hasMore && page < restore.page);
  } catch (e) {
    listError = e.message;
  }
  loading = false;
  const selected = prs.find((p) => p.id === previous);
  if (reset && selected) select(selected, true);
  else {
    drawList();
    if (reset && previous) request('clear').catch(error);
  }
  if (reset) {
    list.scrollTop = restore.scroll || 0;
    remember();
  }
}
function select(item, refresh = false) {
  if (!item) return;
  if (historyTab && !refresh) showReviews();
  pr = item;
  drawList();
  if (!refresh) $('.pr[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  remember();
  request('select', { id: pr.id, refresh }).catch(error);
}
function step(delta) {
  const rows = matches(),
    i = rows.indexOf(pr);
  if (rows.length) select(rows[i < 0 ? 0 : (i + delta + rows.length) % rows.length]);
}
function error(e) {
  $('.notice').textContent = e.message;
}
function drawReviews() {
  const term = $('.localSearch').value.toLowerCase().trim();
  const restore = keepFocus(local);
  const matches = localReviews.filter((r) => (r.name + ' ' + r.detail).toLowerCase().includes(term));
  const archived = historyTab === 'archived';
  $('.localFilters').innerHTML = ['All saved', 'Paused', 'Archived']
    .map((label, i) => {
      const value = ['saved', 'paused', 'archived'][i];
      const count = matches.filter((r) => (value === 'archived' ? r.archived : !r.archived && (i === 0 || r.paused))).length;
      return `<button data-a="${value}" aria-pressed="${value === historyTab}">${label} ${badge(count)}</button>`;
    })
    .join('');
  $('.reviewlist').innerHTML = matches
      .filter((r) => r.archived === archived && (historyTab !== 'paused' || r.paused))
      .map((r) => {
        const button = (action, label, primary = false) =>
          `<button class="${primary ? 'mainbtn' : ''}" data-a="${action}" data-v="${r.id}">${label}</button>`;
        return `<article><strong>${esc(r.name)}</strong><p>${esc(r.detail)}</p>
      ${button('resume', 'Resume', true)}
      ${archived ? button('look', 'View at last commit') + button('delete', 'Delete…') : button('archive', 'Archive')}</article>`;
      })
      .join('') || empty(term ? 'No matching reviews.' : 'No reviews here.');
  restore();
  report();
}
async function showReviews(which) {
  if (!historyTab) remember();
  historyTab = which;
  $('.prpane').hidden = !!which;
  local.hidden = !which;
  if (!which) return query.focus();
  if (!local.contains(document.activeElement)) $('.localSearch').focus();
  $('.reviewlist').innerHTML = empty('Loading reviews…');
  try {
    localReviews = await request('reviews');
    if (historyTab) drawReviews();
  } catch (e) {
    error(e);
  }
}
async function run(type, action, id) {
  if (starting) return;
  starting = true;
  remember();
  try {
    await request(type, { action, id });
  } catch (e) {
    error(e);
  } finally {
    starting = false;
  }
}
root.addEventListener('click', (e) => {
  const button = e.target.closest('button[data-a]');
  if (!button || starting) return;
  const a = button.dataset.a,
    v = Number(button.dataset.v);
  $('.notice').textContent = '';
  switch (a) {
    case 'refresh':
      return historyTab ? showReviews(historyTab) : load(true, { page, scroll: list.scrollTop });
    case 'more':
      return load(false);
    case 'pr':
      return select(prs.find((p) => p.id === v));
    case 'filter':
      filter = v;
      drawList();
      list.scrollTop = 0;
      return remember();
    case 'pulls':
      return showReviews();
    case 'paused':
    case 'saved':
    case 'archived':
      if (button.closest('.localFilters')) {
        historyTab = a;
        return drawReviews();
      }
      return showReviews(a);
    case 'archive':
    case 'delete':
    case 'look':
    case 'resume':
      return run('saved', a, v);
    case 'commits':
    case 'working':
    case 'branches':
      return run('compare', a);
    case 'quick':
    case 'return':
      return run(a);
  }
});
$('.localSearch').addEventListener('input', drawReviews);
query.addEventListener('input', () => {
  drawList();
  list.scrollTop = 0;
  remember();
});
document.addEventListener('keydown', (e) => {
  if (historyTab || localOnly || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.target === query) {
    if (e.key === 'Enter') select(matches()[0]);
    if (e.key === 'Escape') {
      query.value = '';
      drawList();
      remember();
    }
    return;
  }
  if (!e.target.closest('.pr')) return;
  if (e.key === 'j' || e.key === 'k') {
    step(e.key === 'j' ? 1 : -1);
    $('.pr[aria-current=true]')?.focus({ preventScroll: true });
  } else if (e.key === '/') {
    e.preventDefault();
    query.focus();
  }
});
request('init')
  .then((info) => {
    $('.repo').textContent = info.repo;
    query.value = info.query || '';
    filter = info.filter || 0;
    receive({ ...info, type: 'local' });
    load(true, info);
  })
  .catch(error);
