// The Review Guide panel: two web views, by default stacked in the secondary side
// bar. Threads uses the full sidebar. With Whole Guide, the lower view
// follows the editor. They are two
// views so that VS Code does the arranging: drag the line between them, collapse
// one, or move one somewhere else. Both draw the model from panelModel.ts
// (media/guide.js does the drawing) and hand every click back to `act`. Nothing
// is decided in the page.

import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { PanelModel } from './panelModel';

export const GUIDE_VIEW = 'decompr.guidePanel';
export const FILE_VIEW = 'decompr.filePanel';
/** Which of the two views a page is: the whole guide, or what the editor is on. */
export type Pane = 'all' | 'file';

/** What the page can ask for. */
export type PanelMessage =
  | { type: 'ready' | 'guide' | 'reviewSections' | 'agent' | 'replaceAgent' | 'overview' }
  | { type: 'open'; file: string; line?: number }
  | { type: 'viewed'; file: string | string[]; on: boolean }
  /** Open a section's files together, as one diff. */
  | { type: 'section'; id: string }
  | { type: 'step'; tour: string; index: number }
  /** Stop walking the tour. */
  | { type: 'endTour' }
  | { type: 'promote'; review: string; thread: string; comment: string }
  | { type: 'fix' | 'dismiss'; thread: string; comment: string }
  /** Put back an agent comment that was dismissed as fine. */
  | { type: 'restore'; comment: string }
  | { type: 'thread'; thread: string; inline?: boolean }
  | { type: 'reply'; thread: string; review: string; text: string; send: boolean }
  | { type: 'sendDraft'; thread: string; review: string; comment: string }
  | { type: 'read'; thread: string; review: string }
  | { type: 'askFile'; file: string };

/** What the two pages say they are showing, after each time they draw. The end-to-end test reads it. */
export interface Shown {
  results: string | null;
  unread: number;
  conversation: string | null;
  filename: string | null;
  match: string | null;
  overflow: boolean;
  origin: string | null;
  entries: number;
  bubble: string | null;
  replyLength: number;
  filters: string | null;
  /** From "This File": the file it is on, and the folder printed after its name. */
  path: string | null;
  dir: string | null;
  /** From "This File": the name of the tour step in the strip, when a tour is being walked. */
  touring: string | null;
  /** From "This File": how many "On tour" lines the file has. */
  onTour: number;
  /** From "This File": how many files it lists (one, or a section's files that have findings or threads), and its line about the rest. */
  cards: number;
  quiet: string | null;
  /** Recommendation labels visible on findings in the file or section. */
  recommendations: string | null;
  /** From "Whole Guide": its line saying the review is shown as it was at one commit, for a review opened again after its branch was gone. */
  asOf: string | null;
  /** From "Whole Guide": the name of the step ringed on the timeline. */
  ring: string | null;
  /** From "Whole Guide": the title of the section marked as the one the editor is in, the file row marked in it, and whether the mark is drawn. */
  here: string | null;
  cur: string | null;
  /** From "Whole Guide": the folder rows it lists when there is no guide, each as its name and its count, joined by " | ". */
  folders: string | null;
  /** From "Whole Guide": how far in each row of those folders and files is drawn, in pixels, top to bottom. */
  inset: string | null;
  /** From "Whole Guide": the files whose cells are marked in the meter, and the words of the card over the cell the pointer is on. */
  meter: string | null;
  tip: string | null;
  /** From "Whole Guide": whether what it keeps in sight (the ringed step, that row, or that section's top) is on screen, and how far down it is scrolled. */
  seen: boolean;
  y: number;
  /** From "Whole Guide": the card a jump just landed on, while the band of light is crossing it. */
  arrived: string | null;
  glow: boolean;
}

/** What a page sends that the panel handles itself. */
type Internal = ({ type: 'shown' } & Partial<Shown>) | { type: 'toGuide'; anchor: string } | { type: 'threadMode'; active: boolean };

export class GuidePanel {
  private views: Partial<Record<Pane, vscode.WebviewView>> = {};
  /** The last model sent, kept so a view opened later starts with it. Tests read it too. */
  model?: PanelModel;
  shown: Partial<Shown> = {};
  private pending?: { anchor: string; thread?: string };

  constructor(
    private extensionUri: vscode.Uri,
    private act: (m: PanelMessage) => unknown,
  ) {}

  /** The provider for one of the two views. */
  provider(pane: Pane): vscode.WebviewViewProvider {
    return { resolveWebviewView: (view) => this.resolve(pane, view) };
  }

  private resolve(pane: Pane, view: vscode.WebviewView): void {
    this.views[pane] = view;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    const nonce = randomBytes(16).toString('hex');
    const src = (name: string) => view.webview.asWebviewUri(vscode.Uri.joinPath(media, name));
    // Only this extension's own script and style sheet load; the agent's text is escaped by the page before it is shown.
    view.webview.html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${src('guide.css')}">
</head><body data-pane="${pane}"><div id="root"></div><script nonce="${nonce}" src="${src('guide.js')}"></script></body></html>`;
    view.webview.onDidReceiveMessage((m: PanelMessage | Internal) => {
      if (m.type === 'ready') return this.send(pane);
      if (m.type === 'shown') return void Object.assign(this.shown, m);
      if (m.type === 'toGuide') return void this.reveal(m.anchor);
      if (m.type === 'threadMode') {
        if (pane === 'all') return vscode.commands.executeCommand('setContext', 'decompr.threads', m.active);
        return;
      }
      if (m.type === 'sendDraft' || (m.type === 'reply' && m.send)) {
        return Promise.resolve(this.act(m)).finally(() => view.webview.postMessage({ type: 'sent', thread: m.thread, review: m.review }));
      }
      return this.act(m);
    });
    view.onDidChangeVisibility(() => view.visible && this.send(pane));
    view.onDidDispose(() => {
      if (this.views[pane] !== view) return;
      delete this.views[pane];
      if (pane === 'all') void vscode.commands.executeCommand('setContext', 'decompr.threads', false);
    });
    this.name();
  }

  /** Shows a new model. Undefined when no review is open. */
  update(model: PanelModel | undefined): void {
    if (this.model?.review !== model?.review) this.pending = undefined;
    this.model = model;
    this.name();
    this.send('all');
    this.send('file');
  }

  /** The title "This File" has now. It is named for what it shows, so a collapsed view still says where the editor is. */
  get fileTitle(): { title?: string; description?: string } {
    const m = this.model;
    const group = m?.group !== undefined ? m.sections[m.group] : undefined;
    return { title: group ? 'This Section' : 'This File', description: group ? group.title : m?.current?.split('/').pop() };
  }

  private name(): void {
    const view = this.views.file;
    if (view) Object.assign(view, this.fileTitle);
    const all = this.views.all;
    const unread = this.model?.conversations.filter((t) => t.unread).length;
    if (all) all.description = unread ? `${unread} unread` : undefined;
  }

  private send(pane: Pane): void {
    const view = this.views[pane];
    void view?.webview.postMessage({ type: 'state', model: this.model ?? null });
    if (pane === 'all' && view && this.pending !== undefined) {
      void view.webview.postMessage({ type: 'reveal', ...this.pending });
      this.pending = undefined;
    }
  }

  /** Clicks something on whichever page has it, as a person would. For the end-to-end test. */
  click(selector: string): void {
    for (const view of Object.values(this.views)) void view.webview.postMessage({ type: 'click', selector });
  }

  /** Exercise the real search and reply fields in the isolated host test. */
  typeInto(field: 'search' | 'reply', value: string): void {
    void this.views.all?.webview.postMessage({ type: 'input', field, value });
  }

  /** Puts the pointer on something in the whole guide, or takes it off the page when nothing is named. For the end-to-end test. */
  hover(selector?: string): void {
    void this.views.all?.webview.postMessage({ type: 'hover', selector });
  }

  /** Reveal a guide card or expand a thread, leaving focus in the editor. */
  async reveal(anchor = '', thread?: string): Promise<void> {
    this.pending = { anchor, thread };
    if (!thread || !this.views.all?.visible) await vscode.commands.executeCommand(`${GUIDE_VIEW}.focus`, { preserveFocus: true });
    this.send('all');
  }

  get fileVisible(): boolean {
    return !!this.views.file?.visible;
  }

  get visible(): boolean {
    return !!(this.views.all?.visible || this.views.file?.visible);
  }
}
