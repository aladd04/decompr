import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileTree } from './fileTree';
import type { Forge, PrInfo } from './forge';
import { parseRemote } from './remote';
import { prIdentity, sameIdentity } from './model';
import { currentBranch, originUrl } from './git';
import { previewDiff, previewFiles, type PreviewFile } from './prPreview';
import { allSaved, browserReviews, type ReviewSelection, type SavedTarget } from './startReview';

const pageSize = 50;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

interface Request {
  seq: number;
  type:
    | 'init'
    | 'select'
    | 'clear'
    | 'return'
    | 'compare'
    | 'list'
    | 'details'
    | 'files'
    | 'diff'
    | 'threads'
    | 'start'
    | 'quick'
    | 'online'
    | 'reviews'
    | 'saved';
  action: string;
  refresh: boolean;
  id: number;
  page: number;
  index: number;
  more: boolean;
}

/** One editor per repo. The page selects PR numbers and file indices, never Git arguments or URLs. */
export class PrBrowser {
  panel?: vscode.WebviewPanel;
  navigator?: vscode.WebviewView;
  private listener?: vscode.Disposable;
  private navigation: { query?: string; scroll?: number; page?: number; filter?: number } = {};
  private positions = new Map<number, unknown>();
  private layout?: unknown;
  private selected?: number;
  private ready = false;
  private selection?: object;
  private local?: object;
  navShown?: { selected?: number; count: number; reviews: number; loading: boolean; query: string; error: string; localStart: boolean };
  private prs = new Map<number, PrInfo>();
  private snapshots = new Map<number, Promise<PreviewFile[]>>();
  private starting = false;
  private targets = new Map<number, SavedTarget>();
  private nextTarget = 0;
  private reviewer?: Promise<string | undefined>;
  private origin: Promise<string | undefined>;
  private generation = 0;
  // The extension host test observes the actual rendered page, as it does for the guide.
  shown?: { pr?: number; file?: string; rows: number; split: boolean; focus: boolean; entries: number };

  constructor(
    private extension: vscode.Uri,
    readonly root: string,
    private repo: string,
    private forge: Forge | undefined,
    private start: (selection?: ReviewSelection) => Promise<void>,
    private current: () => { current?: string; activePR?: number },
    private returnToReview: () => Promise<void>,
  ) {
    this.origin = originUrl(root);
  }

  attach(view: vscode.WebviewView) {
    if (this.navigator === view) {
      void this.refreshLocal();
      return;
    }
    this.detach();
    this.navigator = view;
    this.listener = this.page(view.webview, 'navigator');
  }

  detach() {
    this.listener?.dispose();
    this.navigator = undefined;
    this.navShown = undefined;
  }

  closePreview() {
    this.panel?.dispose();
    this.panel = undefined;
    this.shown = undefined;
    this.ready = false;
  }

  dispose() {
    this.detach();
    this.closePreview();
  }

  async refreshLocal() {
    const data = { type: 'local', ...this.current(), saved: await this.saved(), branch: await currentBranch(this.root) };
    this.local = data;
    void this.navigator?.webview.postMessage(data);
    void this.panel?.webview.postMessage(data);
    return data;
  }

  private preview(id: number, refresh: boolean) {
    const item = this.prs.get(id);
    if (!item) throw new Error('Refresh the PR list.');
    this.selected = id;
    this.selection = { ...this.local, type: 'select', item, position: this.positions.get(id), layout: this.layout, refresh };
    if (this.panel) {
      this.panel.reveal(undefined, true);
      if (this.ready) void this.panel.webview.postMessage(this.selection);
      return;
    }
    const panel = (this.panel = vscode.window.createWebviewPanel(
      'decompr.browser',
      'Pull Requests',
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: true },
      { retainContextWhenHidden: true },
    ));
    this.page(panel.webview, 'browser');
    panel.onDidDispose(() => {
      if (this.panel === panel) {
        this.ready = false;
        this.shown = undefined;
        this.panel = undefined;
      }
    });
  }

  private page(web: vscode.Webview, name: 'navigator' | 'browser') {
    const media = vscode.Uri.joinPath(this.extension, 'media');
    const src = (file: string) => vscode.Uri.joinPath(media, file);
    web.options = { enableScripts: true, localResourceRoots: [media] };
    const nonce = randomBytes(16).toString('hex');
    const listener = web.onDidReceiveMessage(async (m) => {
      if (m.type === 'ready') {
        this.ready = true;
        return web.postMessage(this.selection);
      }
      if (m.type === 'step') return this.navigator?.webview.postMessage(m);
      if (m.type === 'navigation') {
        this.navigation = m.state;
        return;
      }
      if (m.type === 'navShown') {
        this.navShown = m.state;
        return;
      }
      if (m.type === 'shown') {
        this.shown = m.state;
        if (m.position) this.positions.set(m.state.pr, m.position);
        this.layout = m.layout;
        return;
      }
      const live = () => (name === 'browser' ? this.panel?.webview === web : this.navigator?.webview === web);
      try {
        const data = await this.request(m);
        if (live()) await web.postMessage({ seq: m.seq, data });
      } catch (e) {
        if (live()) void web.postMessage({ seq: m.seq, error: message(e) });
      }
    });
    const script = (file: string) => `<script nonce="${nonce}" src="${web.asWebviewUri(src(file))}"></script>`;
    web.html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${web.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${web.asWebviewUri(src('browser.css'))}"></head>
<body>${readFileSync(src(name + '.html').fsPath, 'utf8')}
${script('browserCommon.js')}${script(name + '.js')}</body></html>`;
    return listener;
  }

  private async saved() {
    const remote = parseRemote((await this.origin) ?? '');
    return (await allSaved(this.root)).flatMap(({ state }) =>
      state.pr && !state.archived && sameIdentity(state.identity, prIdentity(remote, state.pr.id)) ? [state.pr.id] : []);
  }

  private async request(m: Request): Promise<unknown> {
    const { forge, root } = this;
    const { type, id } = m;
    if (type === 'init') return { ...(await this.refreshLocal()), ...this.navigation, id: this.selected, repo: this.repo };
    if (type === 'select') return this.preview(id, m.refresh);
    if (type === 'clear') {
      this.selected = undefined;
      return this.closePreview();
    }
    if (type === 'return') return this.returnToReview();
    if (type === 'reviews') {
      const reviews = await browserReviews(root);
      this.targets.clear();
      return reviews.map(({ name, detail, paused, target }) => {
        const id = ++this.nextTarget;
        this.targets.set(id, target);
        return { name, detail, paused, archived: target.archived, id };
      });
    }
    if (type === 'list' || type === 'start' || type === 'files' || type === 'quick' || type === 'saved' || type === 'compare') {
      if ((await originUrl(root)) !== (await this.origin)) throw new Error('Origin changed. Reload the VS Code window to browse this repository.');
    }
    if (type === 'list') {
      if (!forge) return { localOnly: true, items: [], saved: [], identified: false, hasMore: false };
      if (!Number.isSafeInteger(m.page) || m.page < 1) throw new Error('Invalid page.');
      if (m.page === 1) {
        this.generation++;
        this.prs.clear();
        this.snapshots.clear();
        this.reviewer = undefined;
      }
      const generation = this.generation;
      const list = await forge.listOpenPrs(pageSize, m.page);
      this.reviewer ??= forge.reviewerId().catch(() => undefined);
      const [me, saved, branch] = await Promise.all([this.reviewer, this.saved(), currentBranch(root)]);
      if (generation !== this.generation) return;
      const items = list.map(({ reviewers, description, ...pr }) => {
        // ADO list responses can truncate descriptions. Load the full text on selection.
        if (!this.prs.has(pr.id)) this.prs.set(pr.id, { ...pr, description });
        return { ...pr, mine: !!me && reviewers?.includes(me) };
      });
      return { items, saved, branch, repo: this.repo, hasMore: list.length === pageSize, identified: !!me };
    }
    if (type === 'quick' || type === 'start' || type === 'saved' || type === 'compare') {
      if (this.starting) throw new Error('A review is already starting.');
      this.starting = true;
      try {
        if (type === 'start' && !this.prs.has(id)) throw new Error('Select a PR first.');
        let selected: ReviewSelection | undefined;
        if (type === 'start') {
          if (!forge) throw new Error('No PR provider.');
          if (this.current().activePR === id) return this.returnToReview();
          selected = await forge.getPr(id);
          if (!this.panel || this.selected !== id) return;
        }
        if (type === 'compare') {
          const { action } = m;
          if (action !== 'commits' && action !== 'branches' && action !== 'working') throw new Error('Unknown comparison.');
          selected = { compare: action };
        }
        if (type === 'saved') {
          const saved = this.targets.get(id);
          const { action } = m;
          if (!saved || (action !== 'resume' && action !== 'look' && action !== 'archive' && action !== 'delete')) {
            throw new Error('Reopen saved reviews and select a review.');
          }
          selected = { saved, action };
        }
        await this.start(selected);
        return await this.refreshLocal();
      } finally {
        this.starting = false;
      }
    }
    const pr = this.prs.get(id);
    if (!pr || !forge) throw new Error('Refresh the PR list.');
    if (type === 'online') {
      const url = vscode.Uri.parse(pr.url);
      if (url.scheme === 'https' && url.authority === (forge.kind === 'github' ? 'github.com' : 'dev.azure.com')) {
        await vscode.env.openExternal(url);
      }
      return;
    }
    if (type === 'threads') return forge.listThreads(pr);
    if (type === 'details') {
      const full = await forge.getPr(id);
      if (this.prs.get(id) === pr) this.prs.set(id, full);
      return full;
    }
    if (type === 'files') {
      let files = this.snapshots.get(id);
      if (!files) {
        files = previewFiles(root, forge.kind, pr);
        this.snapshots.set(id, files);
      }
      const rows = (await files).map(({ path, oldPath, status, added, deleted, mode }) => ({
        path,
        oldPath,
        status,
        added,
        deleted,
        mode,
      }));
      return { files: rows, tree: fileTree(rows.map((f) => f.path)) };
    }
    if (type === 'diff') {
      const file = (await this.snapshots.get(id))?.[m.index];
      if (!Number.isSafeInteger(m.index) || !file) throw new Error('Select a changed file.');
      return previewDiff(root, file, m.more === true);
    }
  }
}
