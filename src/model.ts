// What a review is made of, and how the three sources of threads (the PR,
// my drafts, the agent's file) become one list to show. Pure; no vscode imports.

import { createHash } from 'node:crypto';
import type { AgentBinding } from './agentHost';
import { locate, type LineRange } from './anchor';
import type { ForgeThread, PrInfo } from './forge';
import type { Remote } from './remote';
import type { AgentEntry, FindingKind, Recommendation, ReplyOutcome } from './reviewTypes';

export interface LocalThread {
  id: string; // "d1", "d2"...
  file?: string;
  range?: LineRange;
  anchorText?: string;
}

export interface LocalComment {
  id: string; // "c1", "c2"...
  threadId: string;
  body: string;
  ts: number;
  /** True once it has gone to the agent. */
  sent?: boolean;
  /** When it went to the agent. */
  sentTs?: number;
}

/**
 * Everything the extension persists about one review, in .decompr/reviews/<key>/state.json.
 */
export interface State {
  version: 1;
  /** The review's name on disk: its folder under .decompr/reviews, and the ref that pins its commit. */
  key: string;
  /** Immutable comparison inputs. A branch tip or PR head may change without changing these. */
  identity: ReviewIdentity;
  /** A detached review opened at a specific commit. Do not repin after an outside checkout. */
  checkout?: string;
  kind: 'pr' | 'branch';
  remote?: Remote;
  pr?: PrInfo;
  baseRef: string;
  mergeBase: string;
  /** The branch the checkout was on when the review started. Not set for a detached PR worktree. */
  branch?: string;
  /** A paused review stays on disk until it is resumed. */
  closed?: boolean;
  /** Set by "End Review → Archive", to when: the review is done. It is kept, out of the list of saved reviews, and only an archived review can be deleted. */
  archived?: number;
  agent?: AgentBinding;
  threads: LocalThread[];
  comments: LocalComment[];
  /** Comment ids no longer shown: promoted to the PR, or deleted. */
  hidden: string[];
  /** My edits to agent comments, by comment id. */
  edits: Record<string, string>;
  /** When each agent entry first appeared, and the code it pointed at then. */
  seen: Record<string, { ts: number; anchorText?: string; unread?: boolean }>;
  /** Files I marked as viewed: the content I saw, and the commit the checkout was on. A file that changes is unviewed again. */
  viewed?: Record<string, { hash: string; head?: string }>;
  /** Agent findings I dismissed as fine. `told` once the agent has been told not to raise them again. */
  dismissed?: { id: string; told?: boolean }[];
  /** The newest guide entry seen (its line in the agent's file) and the commit the checkout was on then. */
  guide?: { line: number; head?: string };
  /** The commit the checkout was on when the review was last on screen. A local ref keeps git from discarding it. */
  head?: string;
  /** When the review was last put on screen. */
  lastOpened?: number;
  /** Set when the review was opened again after its branch was gone: the commit it is shown at. */
  asOf?: string;
  nextId: number;
}

export function newState(init: Pick<State, 'key' | 'identity' | 'kind' | 'remote' | 'pr' | 'baseRef' | 'mergeBase' | 'branch'>): State {
  return { version: 1, ...init, threads: [], comments: [], hidden: [], edits: {}, seen: {}, nextId: 1 };
}

export type ReviewIdentity =
  | ['pr', 'github' | 'ado' | 'local', string, string, string, number]
  | ['branch' | 'commits', string, string]
  | ['working', 'branch' | 'detached', string, string];

export function prIdentity(remote: Remote | undefined, id: number): ReviewIdentity {
  if (!remote) return ['pr', 'local', '', '', '', id];
  return remote.kind === 'github'
    ? ['pr', 'github', remote.host, remote.owner, remote.repo, id]
    : ['pr', 'ado', remote.org, remote.project, remote.repo, id];
}

export function keyFor(identity: ReviewIdentity): string {
  const hash = createHash('sha256').update(JSON.stringify([1, ...identity])).digest('hex').slice(0, 32);
  const label = identity[0] === 'pr' ? 'pr-' + identity[5] : identity[0];
  return label + '-' + hash;
}

export const sameIdentity = (a: ReviewIdentity, b: ReviewIdentity) => JSON.stringify(a) === JSON.stringify(b);

/** Do not guess when two copies exist, or when the name and saved identity disagree. */
export function matchingReview(reviews: SavedReview[], identity: ReviewIdentity) {
  const key = keyFor(identity);
  const matches = reviews.filter(r => r.key === key);
  if (matches.length > 1 || matches.some(r => !sameIdentity(identity, r.state.identity))) {
    throw new Error('Conflicting saved reviews. Check both review folders before retrying.');
  }
  return matches.at(0);
}

/** One review as it is saved: its key, its state, and the checkout whose .decompr holds it. */
export interface SavedReview {
  key: string;
  state: State;
  root: string;
}

/** The saved review to put on screen when the checkout moves to `branch`: the one for that branch opened most recently. An archived review stays put away. */
export function reviewForBranch(saved: Pick<SavedReview, 'key' | 'state'>[], branch: string): string | undefined {
  return saved
    .filter((r) => !r.state.archived && !r.state.checkout && reviewBranch(r.state) === branch)
    .sort((a, b) => (b.state.lastOpened ?? 0) - (a.state.lastOpened ?? 0))[0]?.key;
}

/** My comments in a saved review that are still drafts: neither deleted nor promoted to the PR. */
export function draftCount(state: State): number {
  const hidden = new Set(state.hidden);
  return state.comments.filter((c) => !hidden.has(c.id)).length;
}

export const isWorking = (state: State) => state.identity[0] === 'working';

/** What a saved review is of, in a few words. */
export function reviewName(state: State): string {
  if (state.pr) return `PR #${state.pr.id} ${state.pr.title}`;
  const branch = reviewBranch(state);
  if (isWorking(state)) return `Working tree${branch ? ' on ' + branch : ''} against ${state.baseRef}`;
  return branch ? `${branch} against ${state.baseRef}` : `the diff against ${state.baseRef}`;
}

/** Why a checkout with uncommitted files is not switched to another branch: git would carry them along. */
export function uncommittedWhy(count: number, branch: string): string {
  return `This checkout has ${count} uncommitted file${count === 1 ? '' : 's'}. Commit, stash or discard ${count === 1 ? 'it' : 'them'}, then switch to ${branch}.`;
}

/** How long ago something happened, in words. */
export function ago(then: number | undefined, now = Date.now()): string {
  if (!then) return '';
  const min = Math.floor((now - then) / 60_000);
  if (min < 1) return 'just now';
  const n = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'} ago`;
  if (min < 60) return n(min, 'minute');
  if (min < 60 * 24) return n(Math.floor(min / 60), 'hour');
  const days = Math.floor(min / (60 * 24));
  if (days < 60) return n(days, 'day');
  return days < 730 ? n(Math.floor(days / 30), 'month') : n(Math.floor(days / 365), 'year');
}

/** The commit an exact comparison or managed checkout must show. */
export function expectedHead(state: State) {
  if (state.identity[0] === 'commits') return state.identity[2];
  if (state.identity[0] === 'working' && state.identity[1] === 'detached') return state.identity[2];
  return state.checkout ?? state.asOf;
}

/** The branch a review belongs to, when it was started on one rather than in a detached PR worktree. */
export function reviewBranch(state: State): string | undefined {
  return state.branch ?? (state.kind === 'pr' ? state.pr?.sourceRef : undefined);
}

/**
 * Why a saved review should not be on screen right now, if there is a reason:
 * it was paused, or the checkout has moved to a different branch.
 * `currentBranch` is undefined on a detached HEAD, which is how PR worktrees sit.
 */
export function whyHidden(state: State, currentBranch: string | undefined): 'closed' | 'otherBranch' | undefined {
  if (state.closed) return 'closed';
  const want = reviewBranch(state);
  return want && currentBranch && want !== currentBranch ? 'otherBranch' : undefined;
}

export type ThreadKind = 'forge' | 'draft' | 'agent';

export interface ViewComment {
  id: string;
  author: 'me' | 'agent' | 'forge';
  authorName: string;
  body: string;
  ts: number;
  sent?: boolean;
  sentTs?: number;
  /** On an agent finding: what it is about, and the fix it suggests (already part of `body`). */
  kind?: FindingKind;
  fix?: string;
  /** Only the opening finding suggests a next step. */
  recommendation?: Recommendation;
  /** On an agent reply: what it did about the comment. */
  status?: ReplyOutcome;
}

/** An agent entry's text as shown and as promoted: the body, then the fix it proposes. */
export function withFix(e: { body: string; fix?: string }): string {
  return e.fix ? `${e.body}\n\n**Proposed fix:** ${e.fix}` : e.body;
}

/**
 * The comment of mine in a thread that the agent has not answered: the last one
 * sent, when no agent comment has arrived in the thread since it was sent.
 */
export function unanswered(t: ViewThread): ViewComment | undefined {
  const mine = t.comments.filter((c) => c.author === 'me' && c.sent).pop();
  if (!mine) return undefined;
  const since = mine.sentTs ?? mine.ts;
  return t.comments.some((c) => c.author === 'agent' && c.ts >= since) ? undefined : mine;
}

/** An agent comment I dismissed as fine: enough to show it again and to put it back. */
export interface Dismissed {
  id: string;
  kind?: FindingKind;
  file?: string;
  line?: number;
  /** As `ViewComment.body`: my edit if I made one, else the entry with its fix. */
  body: string;
  fix?: string;
}

/** The agent comments I dismissed that are still in the agent's file, oldest dismissal first. */
export function dismissedEntries(state: State, agentEntries: AgentEntry[], readLines: (file: string) => string[] | undefined): Dismissed[] {
  const byId = new Map(agentEntries.map((e) => [e.id, e]));
  const out: Dismissed[] = [];
  for (const d of state.dismissed ?? []) {
    const e = byId.get(d.id);
    if (!e) continue;
    // A reply names no place of its own: it sits where the thread it answered does.
    const on = e.file || !e.replyTo ? e : byId.get(e.replyTo);
    const place = on ? { file: on.file, range: on.lines, anchorText: state.seen[on.id]?.anchorText } : (state.threads.find((t) => t.id === e.replyTo) ?? {});
    const at = locate(place, readLines);
    out.push({ id: e.id, kind: e.kind, file: at.file, line: at.range?.[0], body: state.edits[e.id] ?? withFix(e), fix: e.fix });
  }
  return out;
}

export interface ViewThread {
  /** "f<forge id>", "d<n>" or "a<line>". This is the id the agent replies to. */
  id: string;
  kind: ThreadKind;
  file?: string;
  range?: LineRange;
  previousLine?: number;
  note?: string;
  resolved?: boolean;
  /** Only newly arrived, visible agent replies count. */
  unread?: boolean;
  forgeId?: string;
  comments: ViewComment[];
}

export function buildThreads(
  state: State,
  agentEntries: AgentEntry[],
  forgeThreads: ForgeThread[],
  readLines: (file: string) => string[] | undefined,
): ViewThread[] {
  const hidden = new Set(state.hidden);
  const byId = new Map<string, ViewThread>();

  for (const f of forgeThreads) {
    // A PR thread on a file that is not in this checkout falls back like a draft does.
    const at = f.file ? locate({ file: f.file, range: f.range }, readLines) : {};
    byId.set(`f${f.id}`, {
      id: `f${f.id}`,
      kind: 'forge',
      file: at.file,
      range: at.range,
      note: f.note ?? at.note,
      resolved: f.resolved,
      forgeId: f.id,
      comments: f.comments.map((c) => ({ id: c.id, author: 'forge', authorName: c.author, body: c.body, ts: c.ts })),
    });
  }

  for (const t of state.threads) {
    byId.set(t.id, { id: t.id, kind: 'draft', ...locate(t, readLines), comments: [] });
  }

  const agentComment = (e: AgentEntry): ViewComment => ({
    id: e.id,
    author: 'agent',
    authorName: 'Agent',
    body: state.edits[e.id] ?? withFix(e),
    ts: state.seen[e.id]?.ts ?? 0,
    kind: e.kind,
    recommendation: e.replyTo ? undefined : e.recommendation,
    fix: e.fix,
    status: e.status,
  });

  // Agent findings open their own threads first, so later entries can reply to them.
  const replies: AgentEntry[] = [];
  for (const e of agentEntries) {
    if (e.replyTo && (byId.has(e.replyTo) || agentEntries.some((o) => o.id === e.replyTo))) {
      replies.push(e);
      continue;
    }
    const at = locate({ file: e.file, range: e.lines, anchorText: state.seen[e.id]?.anchorText }, readLines);
    byId.set(e.id, { id: e.id, kind: 'agent', ...at, comments: [agentComment(e)] });
  }
  for (const e of replies) byId.get(e.replyTo!)?.comments.push(agentComment(e));

  for (const c of state.comments) {
    byId.get(c.threadId)?.comments.push({
      id: c.id,
      author: 'me',
      authorName: 'You',
      body: c.body,
      ts: c.ts,
      sent: c.sent,
      sentTs: c.sentTs,
    });
  }

  const out: ViewThread[] = [];
  for (const t of byId.values()) {
    t.comments = t.comments.filter((c) => !hidden.has(c.id)).sort((a, b) => a.ts - b.ts);
    if (t.comments.some((c) => c.author === 'agent' && state.seen[c.id]?.unread)) t.unread = true;
    // A thread the agent says it fixed is settled until someone adds to it.
    if (t.kind !== 'forge' && t.comments[t.comments.length - 1]?.status === 'fixed') t.resolved = true;
    if (t.comments.length || t.kind === 'forge') out.push(t);
  }
  return out;
}
