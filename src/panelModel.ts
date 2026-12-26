// Everything the Review Guide panel shows, as plain data. Pure; no vscode imports.
// The panel (media/guide.js) only draws this and sends back what was clicked.

import { fileTree, treeFiles, type TreeEntry } from './fileTree';
import type { ChangedFile, LineCount } from './git';
import { REST_ID, layout, restTitle } from './guide';
import { ago, unanswered, type Dismissed, type ViewComment, type ViewThread } from './model';
import type { FindingKind, Guide, Level, GoalStatus, Recommendation, ReplyOutcome, StepChange, TourStep } from './reviewTypes';

/** A thread the agent opened: one finding, with what can be done about it. */
export interface PanelFinding {
  threadId: string;
  commentId: string;
  kind?: FindingKind;
  recommendation?: Recommendation;
  file?: string;
  line?: number;
  text: string;
  fix?: string;
  /** Comments after the first. */
  replies: number;
  resolved: boolean;
  /** What the agent last said it did, when it was asked to act. */
  status?: ReplyOutcome;
  /** Set while the thread waits on the agent: what the agent is doing. */
  waiting?: string;
}

/** An agent comment I dismissed as fine. It can be put back. */
export interface PanelDismissed {
  commentId: string;
  kind?: FindingKind;
  file?: string;
  line?: number;
  text: string;
  fix?: string;
}

/** A thread someone else opened: mine, or one already on the PR. */
export interface PanelThread {
  threadId: string;
  kind: 'draft' | 'forge';
  file?: string;
  line?: number;
  author: string;
  text: string;
  replies: number;
  resolved: boolean;
  waiting?: string;
}

/** All visible conversations, including file-level and overview threads. */
export interface Conversation extends ViewThread {
  comments: (ViewComment & { age: string })[];
  activity: number;
  age: string;
  chat: boolean;
  label: string;
  waiting?: string;
}

function conversation(t: ViewThread, waiting?: string): Conversation {
  const last = t.comments.at(-1)!;
  const activity = t.comments.reduce((latest, c) => Math.max(latest, c.ts, c.sentTs ?? 0), 0);
  const chat = t.comments.some((c) => c.author === 'me' && c.sent);
  const outcome = { replied: 'Answered', declined: 'Declined', acknowledged: 'Acknowledged', fixed: 'Fixed' };
  let label = t.kind === 'forge' ? 'On PR' : t.kind === 'draft' ? 'Draft' : 'Open';
  if (waiting) label = 'Waiting';
  else if (unanswered(t)) label = 'No reply';
  else if (t.resolved) label = t.kind === 'forge' ? 'Resolved' : 'Fixed';
  else if (last.status) label = outcome[last.status];
  else if (last.author === 'agent' && chat) label = 'Answered';
  const comments = t.comments.map((c) => ({ ...c, age: ago(c.ts) }));
  return { ...t, comments, activity, age: ago(activity), chat, label, waiting };
}

export interface PanelFile {
  path: string;
  note?: string;
  /** Named by the guide but not part of the change. */
  outside: boolean;
  /** A added, M modified, D deleted, R renamed. */
  status?: string;
  /** Lines the change adds to the file and deletes from it. Neither is set for a file git has not counted. */
  added?: number;
  deleted?: number;
  binary?: boolean;
  viewed: boolean;
  changedSinceViewed: boolean;
  uncommitted: boolean;
  /** Index into `sections`. */
  section?: number;
  findings: PanelFinding[];
  threads: PanelThread[];
}

export interface PanelSection {
  id: string;
  title: string;
  /** Undefined for the files the guide does not mention. */
  level?: Level;
  reason: string;
  files: string[];
  /** With no guide: the same files as folders and files, which is how the page then lists them. */
  tree?: TreeEntry[];
  /** Lines added and deleted over the section's changed files. */
  added: number;
  deleted: number;
}

export interface PanelModel {
  /** The review's key. The page forgets which sections were open when it changes, since that was another review. */
  review?: string;
  title: string;
  /** The commit a review is shown at, when it was opened again after its branch was gone, or to look at it as it was. */
  asOf?: string;
  /** True for an archived review that is being looked at. */
  archived?: boolean;
  prUrl?: string;
  canPromote: boolean;
  hostName: string;
  guide: { state: 'none' | 'writing' | 'ready' | 'stale'; text: string; detail: string };
  /** `replace`: the agent cannot be heard, so the panel offers to replace it instead of showing it. */
  agent?: { text: string; icon: string; attention: boolean; cli: string; action?: string; replace?: boolean };
  summary?: { title?: string; summary: string; checklist: { text: string; file?: string; line?: number }[]; untested: string[] };
  progress: { viewed: number; total: number; focus: number; glance: number; skip: number };
  sections: PanelSection[];
  files: Record<string, PanelFile>;
  /** Changed files in reading order. */
  order: string[];
  goals?: { against: string; items: { text: string; status: GoalStatus; note?: string; file?: string; line?: number }[] };
  tours: { id: string; title: string; start?: string; steps: { label?: string; name: string; file?: string; line?: number; note?: string; status?: StepChange; found: boolean }[] }[];
  tourAt?: { id: string; index: number };
  /** Thread ids of the agent's open questions for the change's author. */
  questions: string[];
  conversations: Conversation[];
  /** Threads about the review as a whole. They live on the overview page. */
  general: number;
  /** Agent comments I dismissed as fine, oldest dismissal first. */
  dismissed: PanelDismissed[];
  /** The file the editor is on, when it is part of the review. */
  current?: string;
  /** Index into `sections` of the section whose files are open together as one diff. It wins over `current`. */
  group?: number;
  /** Whether the review's own Back and Forward have somewhere to go. */
  nav: { back: boolean; forward: boolean };
}

export interface PanelInput {
  review?: string;
  title: string;
  asOf?: string;
  archived?: boolean;
  prUrl?: string;
  canPromote: boolean;
  hostName: string;
  guide: Guide;
  guideView: PanelModel['guide'];
  agent?: PanelModel['agent'];
  changed: ChangedFile[];
  /** Lines added and deleted, by changed file. A file with no count here is shown without one. */
  lineCounts?: Map<string, LineCount>;
  uncommitted: string[];
  view: ViewThread[];
  dismissed?: Dismissed[];
  isViewed: (file: string) => boolean;
  changedSinceViewed: (file: string) => boolean;
  placeStep: (step: TourStep) => { line?: number; found: boolean };
  waitingOn: (t: ViewThread) => string | undefined;
  current?: string;
  /** The id of the section open as one diff, if one is. */
  group?: string;
  tourAt?: { id: string; index: number };
  nav?: { back: boolean; forward: boolean };
}

const FIX_MARK = '\n\n**Proposed fix:** ';

/** Splits a finding back into its text and the fix it proposes, unless I have edited it into something else. */
function splitFix(body: string, fix?: string): { text: string; fix?: string } {
  return fix && body.endsWith(FIX_MARK + fix) ? { text: body.slice(0, -(FIX_MARK + fix).length), fix } : { text: body };
}

export function buildPanelModel(i: PanelInput): PanelModel {
  const { sections, rest } = layout(i.guide, i.changed);
  const files: Record<string, PanelFile> = Object.create(null);
  const out: PanelSection[] = [];
  const order: string[] = [];
  const dirty = new Set(i.uncommitted);

  const add = (path: string, section: number, change?: ChangedFile, note?: string) => {
    const n = change && i.lineCounts?.get(path);
    if (n) {
      out[section].added += n.added;
      out[section].deleted += n.deleted;
    }
    files[path] = {
      path,
      note,
      outside: !change,
      status: change?.status,
      added: n?.added,
      deleted: n?.deleted,
      binary: n?.binary,
      viewed: !!change && i.isViewed(path),
      changedSinceViewed: !!change && i.changedSinceViewed(path),
      uncommitted: dirty.has(path),
      section,
      findings: [],
      threads: [],
    };
    if (change) order.push(path);
  };

  sections.forEach((s, n) => {
    out.push({ id: s.id, title: s.title, level: s.level, reason: s.reason, files: s.files.map((f) => f.path), added: 0, deleted: 0 });
    for (const f of s.files) add(f.path, n, f.change, f.note);
  });
  if (rest.length) {
    // With no guide the changed files are listed as folders and files, and read in the order that shows them.
    const tree = sections.length ? undefined : fileTree(rest.map((f) => f.path));
    const byPath = new Map(rest.map((f) => [f.path, f]));
    const listed = tree ? treeFiles(tree).map((p) => byPath.get(p)!) : rest;
    out.push({
      id: REST_ID,
      title: restTitle(sections.length > 0),
      reason: sections.length ? 'Changed files the guide does not mention.' : '',
      files: listed.map((f) => f.path),
      tree,
      added: 0,
      deleted: 0,
    });
    for (const f of listed) add(f.path, out.length - 1, f);
  }

  const questions: string[] = [];
  const conversations: Conversation[] = [];
  let general = 0;
  for (const t of i.view) {
    if (!t.file) general++;
    const first = t.comments[0];
    if (!first) continue;
    // A thread on a file the review does not otherwise list still has to be reachable from the panel.
    const file = t.file ? (files[t.file] ??= { path: t.file, outside: true, viewed: false, changedSinceViewed: false, uncommitted: false, findings: [], threads: [] }) : undefined;
    const common = { threadId: t.id, file: t.file, line: t.range?.[0], replies: t.comments.length - 1, resolved: !!t.resolved, waiting: i.waitingOn(t) };
    conversations.push(conversation(t, common.waiting));
    if (t.kind === 'agent') {
      const finding: PanelFinding = {
        ...common,
        commentId: first.id,
        kind: first.kind,
        recommendation: first.recommendation,
        ...splitFix(first.body, first.fix),
        status: [...t.comments].reverse().find((c) => c.status)?.status,
      };
      file?.findings.push(finding);
      if (first.kind === 'question' && !t.resolved) questions.push(t.id);
    } else if (t.kind === 'draft' || t.kind === 'forge') {
      file?.threads.push({ ...common, kind: t.kind, author: first.authorName, text: first.body });
    }
  }

  // A tour may step through a file that is otherwise no part of the review. The panel still has to be able to be on it.
  for (const t of i.guide.tours) {
    for (const s of t.steps) {
      if (s.file) files[s.file] ??= { path: s.file, outside: true, viewed: false, changedSinceViewed: false, uncommitted: false, findings: [], threads: [] };
    }
  }

  const levelOf = (path: string) => out[files[path].section!]?.level;
  const count = (level: Level) => order.filter((p) => levelOf(p) === level).length;
  const g = i.guide;
  const group = i.group === undefined ? -1 : out.findIndex((s) => s.id === i.group);
  return {
    review: i.review,
    title: i.title,
    asOf: i.asOf,
    archived: i.archived,
    prUrl: i.prUrl,
    canPromote: i.canPromote,
    hostName: i.hostName,
    guide: i.guideView,
    agent: i.agent,
    summary: g.summary && { title: g.summary.title, summary: g.summary.summary, checklist: g.summary.checklist, untested: g.summary.untested },
    progress: { viewed: order.filter((p) => files[p].viewed).length, total: order.length, focus: count('focus'), glance: count('glance'), skip: count('skip') },
    sections: out,
    files,
    order,
    goals: g.goals && { against: g.goals.against, items: g.goals.items },
    tours: g.tours.map((t) => ({
      id: t.id,
      title: t.title,
      start: t.start,
      steps: t.steps.map((s) => {
        const at = i.placeStep(s);
        return { label: s.label, name: s.name, file: s.file, line: at.line, note: s.note, status: s.status, found: !s.file || at.found };
      }),
    })),
    tourAt: i.tourAt,
    questions,
    conversations: conversations.sort((a, b) => b.activity - a.activity),
    general,
    dismissed: (i.dismissed ?? []).map((d) => ({ commentId: d.id, kind: d.kind, file: d.file, line: d.line, ...splitFix(d.body, d.fix) })),
    current: i.current && files[i.current] ? i.current : undefined,
    group: group >= 0 ? group : undefined,
    nav: i.nav ?? { back: false, forward: false },
  };
}
