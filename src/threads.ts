// Draws the review's threads with VS Code's Comments API.

import * as vscode from 'vscode';
import * as path from 'node:path';
import type { LineRange } from './anchor';
import { unanswered, type ViewComment, type ViewThread } from './model';
import { DIR, OVERVIEW_SCHEME, describeComment, type Session } from './session';

/** The overview's file name. Its tabs, as text and as a rendered page, end with it. */
export const OVERVIEW_NAME = 'Review Overview.md';
export const overviewUri = vscode.Uri.from({ scheme: OVERVIEW_SCHEME, path: `/${OVERVIEW_NAME}` });

export class RComment implements vscode.Comment {
  mode = vscode.CommentMode.Preview;
  body: string | vscode.MarkdownString;
  author: vscode.CommentAuthorInformation;
  label?: string;
  contextValue?: string;
  timestamp?: Date;
  /** The text as last saved, to restore when an edit is cancelled. */
  saved: string;

  constructor(
    readonly threadId: string,
    c: ViewComment,
    promotable: boolean,
    noReply = false,
    readonly review?: string,
  ) {
    this.id = c.id;
    this.saved = c.body;
    this.body = new vscode.MarkdownString(c.body);
    this.author = { name: c.authorName };
    this.label = describeComment(c, noReply);
    // Drives which icons a comment gets; see "comments/comment/title" in package.json.
    // `agent` or `mine` says whose it is: an agent's comment is dismissed, mine is deleted.
    this.contextValue =
      c.author === 'forge'
        ? 'forge'
        : ['local', c.author === 'agent' ? 'agent' : 'mine', promotable ? 'promotable' : '', c.author === 'me' && !c.sent ? 'unsent' : '']
            .filter(Boolean)
            .join(' ');
    this.timestamp = c.ts ? new Date(c.ts) : undefined;
  }
  readonly id: string;

  get text(): string {
    return typeof this.body === 'string' ? this.body : this.body.value;
  }
}

/**
 * A line at the end of a thread that is waiting on the agent: what the agent is
 * doing and a link to it. It is drawn as a comment but is not one: it is never
 * saved and has no buttons.
 */
export class WaitingComment implements vscode.Comment {
  readonly mode = vscode.CommentMode.Preview;
  readonly author: vscode.CommentAuthorInformation = { name: 'Agent' };
  readonly contextValue = 'waiting';
  readonly body: vscode.MarkdownString;

  constructor(w: { icon: string; text: string; replace?: boolean; action?: string }) {
    const command = w.replace ? 'decompr.replaceAgent' : 'decompr.showAgent';
    const link = w.action ? ` · [${w.action}](command:${command})` : '';
    this.body = new vscode.MarkdownString(`$(${w.icon}) ${w.text}${link}`, true);
    this.body.isTrusted = { enabledCommands: ['decompr.showAgent', 'decompr.replaceAgent'] };
  }
}

const LABEL: Record<ViewThread['kind'], string> = { forge: 'PR thread', draft: 'Draft', agent: 'Agent draft' };

export class ThreadView implements vscode.Disposable {
  readonly controller = vscode.comments.createCommentController('decompr', 'DecomPR');
  private threads = new Map<string, vscode.CommentThread>();
  private ids = new Map<vscode.CommentThread, string>();
  private signature = new Map<string, string>();
  private readonly highlight = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('editor.rangeHighlightBackground'),
  });
  private highlighted?: vscode.TextEditor;
  private clearHighlight?: NodeJS.Timeout;
  private navigation = 0;

  constructor(private session: () => Session | undefined) {
    this.controller.options = { prompt: 'Ask the agent, or write a draft comment…', placeHolder: 'Ask the agent, or write a draft comment…' };
    this.controller.commentingRangeProvider = {
      provideCommentingRanges: (doc) => {
        const s = this.session();
        if (!s) return undefined;
        const whole = [new vscode.Range(0, 0, Math.max(doc.lineCount - 1, 0), 0)];
        if (doc.uri.scheme === OVERVIEW_SCHEME) return { enableFileComments: true, ranges: whole };
        if (doc.uri.scheme !== 'file') return undefined;
        const rel = path.relative(s.root, doc.uri.fsPath);
        if (rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
        if (rel.split(path.sep)[0] === DIR || rel.split(path.sep)[0] === '.git') return undefined;
        return { enableFileComments: true, ranges: whole };
      },
    };
  }

  dispose(): void {
    clearTimeout(this.clearHighlight);
    this.highlight.dispose();
    this.controller.dispose();
  }

  idOf(thread: vscode.CommentThread): string | undefined {
    return this.ids.get(thread);
  }

  /** Takes over a thread VS Code created when the person clicked the gutter. */
  adopt(thread: vscode.CommentThread, id: string): void {
    this.threads.set(id, thread);
    this.ids.set(thread, id);
  }

  /** Where a brand-new thread sits, in the review's own terms. */
  placeOf(thread: vscode.CommentThread, s: Session): { file?: string; range?: LineRange } {
    if (thread.uri.scheme !== 'file') return {};
    const file = path.relative(s.root, thread.uri.fsPath).split(path.sep).join('/');
    const r = thread.range;
    if (!r) return { file };
    // A selection that ends at the start of a line does not include that line.
    const end = r.end.character === 0 && r.end.line > r.start.line ? r.end.line - 1 : r.end.line;
    return { file, range: [r.start.line + 1, end + 1] };
  }

  render(): void {
    const s = this.session();
    const wanted = new Set<string>();
    for (const t of s?.view ?? []) {
      wanted.add(t.id);
      const uri = t.file ? vscode.Uri.file(path.join(s!.root, t.file)) : overviewUri;
      const range = t.file && t.range ? new vscode.Range(t.range[0] - 1, 0, t.range[1] - 1, 0) : undefined;

      let vt = this.threads.get(t.id);
      if (vt && vt.uri.toString() !== uri.toString()) {
        this.forget(t.id);
        vt = undefined;
      }

      const waiting = s!.waitingOn(t);
      // Sent, never answered, and the agent has stopped: say so on the comment itself.
      const noReply = waiting ? undefined : unanswered(t)?.id;
      const sig = JSON.stringify([s!.key, t.range, t.note, t.resolved, s!.canPromote, t.comments, waiting, noReply]);

      if (!vt) {
        vt = this.controller.createCommentThread(uri, range as vscode.Range, []);
        vt.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
        this.adopt(vt, t.id);
      } else if (this.signature.get(t.id) === sig) {
        continue;
      } else {
        const same = (!vt.range && !range) || (vt.range && range && vt.range.isEqual(range));
        if (!same) vt.range = range as vscode.Range;
      }
      this.signature.set(t.id, sig);

      const editing = new Map(
        vt.comments.filter((c) => c instanceof RComment && c.mode === vscode.CommentMode.Editing).map((c) => [(c as RComment).id, c]),
      );
      const drawn: vscode.Comment[] = t.comments.map((c) => editing.get(c.id) ?? new RComment(t.id, c, s!.canPromote, c.id === noReply, s!.key));
      if (waiting) drawn.push(new WaitingComment(waiting));
      vt.comments = drawn;
      // An agent's thread says what kind of finding opened it.
      const kind = t.kind === 'agent' ? t.comments[0]?.kind : undefined;
      vt.label = [LABEL[t.kind] + (kind ? ` · ${kind}` : '') + (t.resolved ? ' (resolved)' : ''), t.note].filter(Boolean).join(' — ');
      vt.contextValue = t.kind;
      vt.canReply = true;
      vt.state = t.resolved ? vscode.CommentThreadState.Resolved : vscode.CommentThreadState.Unresolved;
    }
    for (const id of [...this.threads.keys()]) if (!wanted.has(id)) this.forget(id);
  }

  /** The sidebar owns the conversation. Expand the native widget only on explicit request. */
  async reveal(id: string, inline: boolean): Promise<void> {
    const request = ++this.navigation;
    const vt = this.threads.get(id);
    if (!vt) return;
    if (inline) vt.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    clearTimeout(this.clearHighlight);
    this.highlighted?.setDecorations(this.highlight, []);
    this.highlighted = undefined;
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.toString() !== vt.uri.toString()) return;
    const s = this.session();
    const file = s?.thread(id)?.file;
    const doc = editor.document;
    // A fix can arrive on disk just before the editor reloads. The reload moves the old
    // selection with the text, undoing a jump made while it was still showing the old diff.
    if (file && s && !doc.isDirty) {
      const expected = s.readLines(file)?.join('\n');
      if (expected !== undefined && doc.getText().replace(/\r\n/g, '\n') !== expected) {
        await new Promise<void>((resolve) => {
          const finish = () => { sub.dispose(); clearTimeout(timer); resolve(); };
          const sub = vscode.workspace.onDidChangeTextDocument((e) => {
            if (e.document === doc && (doc.isDirty || doc.getText().replace(/\r\n/g, '\n') === expected)) finish();
          });
          const timer = setTimeout(finish, 1000);
        });
        if (doc.isDirty || request !== this.navigation || s !== this.session() || editor !== vscode.window.activeTextEditor) return;
      }
    }
    const hint = inline ? undefined : s?.thread(id)?.previousLine;
    const at = vt.range?.end ?? editor.document.validatePosition(new vscode.Position((hint ?? 1) - 1, 0));
    editor.selection = new vscode.Selection(at, at);
    editor.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.InCenter);
    if (!vt.range) return;
    editor.setDecorations(this.highlight, [vt.range]);
    this.highlighted = editor;
    this.clearHighlight = setTimeout(() => {
      editor.setDecorations(this.highlight, []);
      this.highlighted = undefined;
    }, 1400);
  }

  /** Redraws one thread after a comment object was changed in place (edit mode). */
  touch(id: string): void {
    const vt = this.threads.get(id);
    if (!vt) return;
    this.signature.delete(id);
    vt.comments = [...vt.comments];
  }

  private forget(id: string): void {
    const vt = this.threads.get(id);
    if (vt) {
      this.ids.delete(vt);
      vt.dispose();
    }
    this.threads.delete(id);
    this.signature.delete(id);
  }
}
