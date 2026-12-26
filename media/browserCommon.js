// This page only renders data supplied by the extension. No network requests, checkout paths or commands.
'use strict';
const vscode = acquireVsCodeApi();
const root = document.getElementById('pr-browser');
const $ = (q) => root.querySelector(q),
  all = (q) => Array.from(root.querySelectorAll(q));
const esc = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const errorBox = (e) => `<div class="empty error" role="alert">${esc(e)}</div>`;
const empty = (s) => `<div class="empty">${esc(s)}</div>`;

const shapes = {
  reset: 'M3 3v6h6M3 9a9 9 0 1 1 .8 8',
  refresh: 'M21 4v6h-6M3 20v-6h6M21 10a9 9 0 0 0-17-2M3 14a9 9 0 0 0 17 2',
  pr: 'M6 8v12 M18 16V9a4 4 0 0 0-4-4h-3m3-3-3 3 3 3 M9 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  branch: 'M6 3v13m3 3a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M18 8c0 8-9 5-11 9',
  search: 'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 16l6 6',
  keys: 'M2 5h20v14H2z M5 9h.1M9 9h.1M13 9h.1M17 9h.1M5 12h.1M9 12h.1M13 12h.1M17 12h.1M8 15h8',
  lock: 'M5 10h14v11H5z M8 10V6a4 4 0 0 1 8 0v4m-4 5v2',
  folder: 'M2 5a1 1 0 0 1 1-1h6l3 3h9a1 1 0 0 1 1 1v11H2z',
  history: 'M3 4v6h6M3 10a9 9 0 1 1 1 7m8-10v5l3 2',
  arrow: 'M3 12h18m-6-6 6 6-6 6',
  down: 'M5 9l7 7 7-7',
  right: 'M9 5l7 7-7 7',
  up: 'M5 15l7-7 7 7',
  expand: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  shrink: 'M9 3v6H3m12-6v6h6M3 15h6v6m6 0v-6h6',
  unified: 'M3 4h18v16H3zM3 12h18',
  split: 'M3 4h18v16H3zM12 4v16',
  file: 'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h4',
};
const icon = (k) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${shapes[k]}"/></svg>`;
all('[data-i]').forEach((el) => (el.innerHTML = icon(el.dataset.i)));

const pending = new Map();
let seq = 0;
function request(type, data = {}) {
  return new Promise((resolve, reject) => {
    pending.set(++seq, { resolve, reject });
    vscode.postMessage({ type, seq, ...data });
  });
}
window.addEventListener('message', ({ data: m }) => {
  if (m.type === 'click') {
    $(m.selector)?.click();
    return;
  }
  if (m.type === 'input') {
    const field = $(m.selector);
    field.value = m.value;
    field.dispatchEvent(new Event('input'));
    return;
  }
  if (m.type) return receive(m);
  const call = pending.get(m.seq);
  if (!call) return;
  pending.delete(m.seq);
  if (m.error) call.reject(new Error(m.error));
  else call.resolve(m.data);
});

const badge = (n) => `<span class="num">${n}</span>`;
const pressed = (i, v) => `data-v="${i}" aria-pressed="${i === v}"`;
function avatar(name) {
  return `<span class="avatar" aria-hidden="true">${esc(
    (name || '?')
      .split(/\s+/)
      .slice(0, 2)
      .map((s) => s[0])
      .join('')
      .toUpperCase(),
  )}</span>`;
}
