// The review tree in the DecomPR sidebar. It is for finding your
// way, not for reading: a row is a name and a count. Without a guide it is the
// overview, the agent and the changed files, as folders and files. With one, the
// files are grouped into the agent's sections in reading order. What the guide
// says is in the Review Guide panel (guidePanel.ts), which the guide's rows here open.

import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileTree, isDir, type TreeDir, type TreeEntry } from './fileTree';
import type { ChangedFile } from './git';
import { LEVEL_LABEL, type GuideSection } from './guide';
import { isWorking, type ViewThread } from './model';
import type { Level, GoalStatus, TourEntry } from './reviewTypes';

/** Opens the Review Guide panel at one of its cards. */
const showGuide = (anchor = '') => ({ command: 'decompr.openGuide', title: 'Show Review Guide', arguments: [anchor] });
import type { Session } from './session';

export type Node =
  | { kind: 'overview' }
  | { kind: 'agent' }
  | { kind: 'guide' }
  | { kind: 'errors' }
  | { kind: 'uncommitted' }
  | { kind: 'goals' }
  | { kind: 'tour'; tour: TourEntry }
  | { kind: 'questions'; count: number }
  | { kind: 'section'; section: GuideSection }
  | { kind: 'rest'; files: ChangedFile[] }
  /** A folder of the changed files, when there is no guide to group them. */
  | { kind: 'folder'; dir: TreeDir }
  /**
   * `guided`: shown under a section, where the row is kept to the name and a few flags.
   * `inFolder`: shown under its folder, so the row does not repeat where the file is.
   */
  | { kind: 'file'; file: ChangedFile; note?: string; guided?: boolean; inFolder?: boolean }
  /** A file the guide names that is not part of the change. */
  | { kind: 'outside'; path: string; note?: string };

const STATUS: Record<string, string> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', T: 'type changed' };

const LEVEL_ICON: Record<Level, [icon: string, color: string]> = {
  focus: ['circle-filled', 'list.errorForeground'],
  glance: ['triangle-right', 'list.warningForeground'],
  skip: ['circle-outline', 'disabledForeground'],
};

const GOAL_WORD: Record<GoalStatus, string> = { met: 'met', partly: 'partly met', unmet: 'not met', unasked: 'not asked for' };

const icon = (id: string, color?: string) => new vscode.ThemeIcon(id, color ? new vscode.ThemeColor(color) : undefined);

/** Questions the agent wrote for the change's author, still open. */
export function authorQuestions(view: ViewThread[]): ViewThread[] {
  return view.filter((t) => t.kind === 'agent' && !t.resolved && t.comments[0]?.kind === 'question');
}

export class ReviewTree implements vscode.TreeDataProvider<Node> {
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  /** The tour step the editor is on, when a tour is being walked. */
  tourAt?: { id: string; index: number };

  constructor(private session: () => Session | undefined) {}

  refresh(): void {
    this.emitter.fire();
  }

  getChildren(node?: Node): Node[] {
    const s = this.session();
    if (!s) return [];
    if (node) {
      if (node.kind === 'section') {
        return node.section.files.map((f) =>
          f.change ? { kind: 'file' as const, file: f.change, note: f.note, guided: true } : { kind: 'outside' as const, path: f.path, note: f.note },
        );
      }
      if (node.kind === 'rest') return node.files.map((file) => ({ kind: 'file' as const, file, guided: true }));
      if (node.kind === 'folder') return this.entries(s, node.dir.children, true);
      return [];
    }

    const out: Node[] = [{ kind: 'overview' }, { kind: 'agent' }, { kind: 'guide' }];
    if (s.agentErrors.length) out.push({ kind: 'errors' });
    if (!isWorking(s.state) && s.uncommitted.length) out.push({ kind: 'uncommitted' });
    if (s.guide.goals?.items.length) out.push({ kind: 'goals' });
    for (const tour of s.guide.tours) out.push({ kind: 'tour', tour });
    const questions = authorQuestions(s.view);
    if (questions.length) out.push({ kind: 'questions', count: questions.length });

    const { sections, rest } = s.sections;
    // No guide: the changed files as folders and files, for a review led by hand.
    if (!sections.length) return out.concat(this.entries(s, fileTree(s.changed.map((f) => f.path)), false));
    for (const section of sections) out.push({ kind: 'section', section });
    if (rest.length) out.push({ kind: 'rest', files: rest });
    return out;
  }

  /** The rows for one level of the folders and files. */
  private entries(s: Session, entries: TreeEntry[], inFolder: boolean): Node[] {
    const byPath = new Map(s.changed.map((f) => [f.path, f]));
    return entries.map((e) => (isDir(e) ? { kind: 'folder' as const, dir: e } : { kind: 'file' as const, file: byPath.get(e.file)!, inFolder }));
  }

  getTreeItem(node: Node): vscode.TreeItem {
    const s = this.session()!;
    switch (node.kind) {
      case 'overview': {
        const item = new vscode.TreeItem(s.title);
        item.iconPath = icon('git-pull-request');
        const general = s.view.filter((t) => !t.file).length;
        item.description = general ? `${general} general ${general === 1 ? 'thread' : 'threads'}` : undefined;
        item.command = { command: 'decompr.openOverview', title: 'Open Overview' };
        item.contextValue = 'overview';
        return item;
      }
      case 'agent': {
        const a = s.state.agent;
        const v = s.agentView;
        if (!a || !v) {
          const item = new vscode.TreeItem('No agent');
          item.iconPath = icon('hubot');
          item.description = 'click to start one';
          item.command = { command: 'decompr.startAgent', title: 'Start Agent' };
          return item;
        }
        const item = new vscode.TreeItem(`${a.cli}: ${v.text}`);
        item.iconPath = icon(v.icon, v.attention ? 'list.warningForeground' : undefined);
        item.description = v.replace ? s.agentAction : [a.handle, s.agent?.where].filter(Boolean).join(' · ');
        item.tooltip = [v.detail, s.agentAction].filter(Boolean).join('\n');
        if (s.agentAction) item.command = { command: v.replace ? 'decompr.replaceAgent' : 'decompr.showAgent', title: s.agentAction };
        return item;
      }
      case 'guide': {
        const g = s.guideView;
        const item = new vscode.TreeItem(g.text);
        item.description = g.detail;
        item.iconPath =
          g.state === 'stale' ? icon('warning', 'list.warningForeground') : icon(g.state === 'writing' ? 'loading~spin' : 'map');
        item.tooltip = s.guide.summary?.summary;
        // With no guide the click asks for one. Otherwise it opens the panel, where the guide is read (and updated when old).
        item.command = g.state === 'none' ? { command: 'decompr.guide', title: 'Guided Review' } : showGuide();
        return item;
      }
      case 'errors': {
        const n = s.agentErrors.length;
        const item = new vscode.TreeItem(`${n} ${n === 1 ? 'problem' : 'problems'} in what the agent wrote`);
        item.iconPath = icon('warning', 'list.warningForeground');
        item.tooltip = s.agentErrors.map((e) => `line ${e.lineNo}: ${e.message}`).join('\n');
        item.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(s.agentFile)] };
        return item;
      }
      case 'uncommitted': {
        const n = s.uncommitted.length;
        const item = new vscode.TreeItem(`${n} uncommitted ${n === 1 ? 'file' : 'files'} in this checkout`);
        item.iconPath = icon('warning', 'list.warningForeground');
        item.description = 'local edits visible in diff';
        item.tooltip = [
          'These diffs compare against your working files, so uncommitted edits change what you see here.',
          'Open Source Control to inspect the local changes.',
          '',
          ...s.uncommitted.slice(0, 30),
          ...(n > 30 ? [`… and ${n - 30} more`] : []),
        ].join('\n');
        item.command = { command: 'workbench.scm.focus', title: 'Show in Source Control' };
        return item;
      }
      case 'goals': {
        const items = s.guide.goals!.items;
        const count = (st: GoalStatus) => items.filter((i) => i.status === st).length;
        const item = new vscode.TreeItem('Goals');
        item.iconPath = icon('checklist');
        item.description = (['met', 'partly', 'unmet', 'unasked'] as const)
          .filter((st) => count(st))
          .map((st) => `${count(st)} ${GOAL_WORD[st]}`)
          .join(' · ');
        item.command = showGuide('goals');
        return item;
      }
      case 'tour': {
        const t = node.tour;
        const item = new vscode.TreeItem(`Tour: ${t.title}`);
        item.iconPath = icon('milestone');
        const at = this.tourAt?.id === t.id ? `step ${this.tourAt.index + 1} of ${t.steps.length}` : `${t.steps.length} ${t.steps.length === 1 ? 'step' : 'steps'}`;
        item.description = at;
        item.tooltip = t.start;
        item.command = showGuide(`tour-${t.id}`);
        return item;
      }
      case 'questions': {
        const item = new vscode.TreeItem('Questions for the author');
        item.iconPath = icon('question');
        item.description = String(node.count);
        item.command = showGuide('questions');
        return item;
      }
      case 'section': {
        const sec = node.section;
        const [id, color] = LEVEL_ICON[sec.level];
        const changed = sec.files.filter((f) => f.change);
        const viewed = changed.filter((f) => s.isViewed(f.path)).length;
        const item = new vscode.TreeItem(
          sec.title,
          sec.level === 'skip' ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded,
        );
        item.id = `section:${sec.id}`;
        item.iconPath = icon(viewed === changed.length && changed.length ? 'pass' : id, viewed === changed.length && changed.length ? 'testing.iconPassed' : color);
        // The reason is a sentence, and a row cuts sentences off: it is in the tooltip and in the Review Guide panel.
        item.description = `${viewed}/${changed.length}`;
        item.accessibilityInformation = { label: `${sec.title}, ${LEVEL_LABEL[sec.level]}, ${viewed} of ${changed.length} viewed` };
        item.tooltip = [LEVEL_LABEL[sec.level], sec.reason].filter(Boolean).join(': ');
        // The row's button opens the section's files together, as one diff.
        item.contextValue = 'section';
        return item;
      }
      case 'rest': {
        const item = new vscode.TreeItem('Not in the guide', vscode.TreeItemCollapsibleState.Expanded);
        item.id = 'section:(rest)';
        item.iconPath = icon('circle-outline');
        item.description = String(node.files.length);
        item.tooltip = 'Changed files the guide does not mention.';
        item.contextValue = 'section';
        return item;
      }
      case 'folder': {
        const d = node.dir;
        const viewed = d.files.filter((p) => s.isViewed(p)).length;
        const item = new vscode.TreeItem(d.name, vscode.TreeItemCollapsibleState.Expanded);
        // The id keeps a folder open or shut across redraws. The path gives it the folder icon of the icon theme.
        item.id = `folder:${d.dir}`;
        item.resourceUri = vscode.Uri.file(path.join(s.root, d.dir));
        item.iconPath = vscode.ThemeIcon.Folder;
        item.description = `${viewed}/${d.files.length}`;
        item.tooltip = `${d.dir}\n\n${viewed} of ${d.files.length} viewed`;
        item.contextValue = 'folder';
        return item;
      }
      case 'outside': {
        const abs = path.join(s.root, node.path);
        const item = new vscode.TreeItem(path.basename(node.path));
        item.resourceUri = vscode.Uri.file(abs);
        const dir = path.dirname(node.path);
        item.description = fs.existsSync(abs) ? 'not in the change' : 'not found';
        item.tooltip = [node.path, node.note].filter(Boolean).join('\n\n');
        item.command = { command: 'decompr.openAt', title: 'Open', arguments: [node.path] };
        return item;
      }
      case 'file': {
        const f = node.file;
        const item = new vscode.TreeItem(path.basename(f.path));
        item.resourceUri = vscode.Uri.file(path.join(s.root, f.path));
        const threads = s.view.filter((t) => t.file === f.path);
        // What the agent's open findings on this file are about: the reason to look, at a glance.
        const kinds = [...new Set(threads.filter((t) => t.kind === 'agent' && !t.resolved).map((t) => t.comments[0]?.kind))].filter(Boolean);
        const dir = path.dirname(f.path);
        const stale = s.changedSinceViewed(f.path);
        const dirty = s.uncommitted.includes(f.path) ? 'uncommitted' : '';
        const count = threads.length ? `${threads.length} 💬` : '';
        // Under a section the row stays short; where the file is and what was found in it are in the tooltip and the panel.
        // Under its folder the row does not say the folder again.
        item.description = (
          node.guided
            ? [stale ? 'changed since viewed' : '', dirty, count]
            : [stale ? 'changed since viewed' : '', dir === '.' || node.inFolder ? '' : dir, STATUS[f.status] ?? f.status, dirty, count]
        )
          .filter(Boolean)
          .join(' · ');
        item.tooltip = [f.oldPath ? `${f.oldPath} → ${f.path}` : f.path, kinds.length ? `Findings: ${kinds.join(', ')}` : '', node.note].filter(Boolean).join('\n\n');
        item.command = { command: 'decompr.openFile', title: 'Open Diff', arguments: [f] };
        // The check mark is "I have viewed this". It clears by itself when the file changes.
        item.checkboxState = s.isViewed(f.path) ? vscode.TreeItemCheckboxState.Checked : vscode.TreeItemCheckboxState.Unchecked;
        item.contextValue = stale ? 'fileChanged' : 'file';
        return item;
      }
    }
  }
}
