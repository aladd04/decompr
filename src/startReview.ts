// Quick Pick asks up to three things. The PR browser supplies the first answer directly.
//   1. What are you reviewing?  An open PR or a branch, from one searchable list.
//   2. Against what?            Only for a branch: the branch it will merge into.
//   3. Where should it open?    Only when it is not the branch already checked
//                               out: a worktree in a new window, or switch this checkout.
// "Two commits, tags or refs" asks for the two instead, and compares them exactly.
//
// Every review is kept. Starting a review of something reviewed before resumes that
// review, and starting anything else leaves the one on screen saved. The saved
// reviews are the first rows of the first question, each with a button that archives
// it. The archived ones are behind the row after them: one can be looked at as it
// was, resumed, or deleted.

import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Auth } from './auth';
import { createForge, type Forge, type PrInfo } from './forge';
import { checkoutBranch, currentBranch, defaultBase, git, headSha, listBranches, mainRepoDir, mergeBase, originUrl, pinned, repoRoot, uncommitted, type Branch } from './git';
import { ago, draftCount, expectedHead, keyFor, matchingReview, newState, prIdentity, sameIdentity, type ReviewIdentity, reviewBranch, reviewName, uncommittedWhy, whyHidden, type SavedReview, type State } from './model';
import { parseRemote, remoteLabel, type Remote } from './remote';
import { Session } from './session';
import { checkManaged, managedWorktrees, removeManaged, worktreeAt } from './worktrees';
import { moveReview, readCurrent, savedReviews } from './store';

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** How many open PRs the list shows. Older ones are reached by typing their number. */
const PR_LIMIT = 50;

// ------------------------------------------------------------------ UI seam

export interface PickOptions<T> {
  title: string;
  placeholder?: string;
  items: T[];
  /** A fuller list that replaces `items` once it has loaded. */
  later?: Promise<T[]>;
  /** An extra first row made from what the person has typed, e.g. a PR number. */
  dynamic?: (typed: string) => T | undefined;
  /** What the pick answers with when the button on a row is pressed, for rows that carry one. */
  button?: (item: T) => T;
}

/** Everything Start Review shows or asks. test/host/run.ts swaps in a scripted one. */
export interface Ui {
  pick<T extends vscode.QuickPickItem>(o: PickOptions<T>): Promise<T | undefined>;
  /** Asks for a line of text. Undefined when dismissed. */
  input(o: { title: string; prompt: string; value?: string }): Promise<string | undefined>;
  confirm(message: string, action: string): Promise<boolean>;
  info(message: string): void;
  error(message: string): void;
  busy<T>(title: string, task: () => Promise<T>): Promise<T>;
  openFolder(dir: string): Promise<void>;
}

export const vscodeUi: Ui = {
  pick<T extends vscode.QuickPickItem>(o: PickOptions<T>) {
    return new Promise<T | undefined>((resolve) => {
      const qp = vscode.window.createQuickPick<T>();
      qp.title = o.title;
      qp.placeholder = o.placeholder;
      qp.matchOnDescription = true;
      qp.matchOnDetail = true;
      qp.ignoreFocusOut = true;
      let base = o.items;
      let extra: T | undefined;
      let open = true;
      let accepted = false;
      const show = () => {
        if (open) qp.items = extra ? [extra, ...base] : base;
      };
      show();
      if (o.later) {
        qp.busy = true;
        o.later
          .then((items) => {
            base = items;
            show();
          })
          .catch(() => undefined)
          .finally(() => {
            if (open) qp.busy = false;
          });
      }
      if (o.dynamic) {
        qp.onDidChangeValue((typed) => {
          const next = o.dynamic!(typed);
          if (next?.label === extra?.label) return;
          extra = next;
          show();
        });
      }
      qp.onDidAccept(() => {
        accepted = true;
        resolve(qp.selectedItems[0]);
        qp.hide();
      });
      if (o.button) {
        qp.onDidTriggerItemButton((e) => {
          accepted = true;
          resolve(o.button!(e.item));
          qp.hide();
        });
      }
      qp.onDidHide(() => {
        open = false;
        qp.dispose();
        if (!accepted) resolve(undefined);
      });
      qp.show();
    });
  },
  input: async (o) => vscode.window.showInputBox({ ...o, ignoreFocusOut: true }),
  confirm: async (message, action) => (await vscode.window.showWarningMessage(message, { modal: true }, action)) === action,
  info: (message) => void vscode.window.showInformationMessage(`DecomPR: ${message}`),
  error: (message) => void vscode.window.showErrorMessage(`DecomPR: ${message}`),
  busy: (title, task) => Promise.resolve(vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, task)),
  openFolder: async (dir) => {
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(dir), { forceNewWindow: true });
  },
};

export interface StartDeps {
  ui: Ui;
  log: (s: string) => void;
  /**
   * Takes the review on screen off it before another takes its place, so it writes nothing more.
   * Nothing on disk changes and its agent keeps running: the review stays saved.
   */
  beforeReplace: () => Promise<void>;
  /** The handle of the agent of the review on screen, while that agent is working. */
  working: () => string | undefined;
  /** Ends the agent a saved review started, if it started one. */
  endAgent: (r: SavedReview) => Promise<void>;
  /** Archives a saved review: it is done, and off screen. Ends the agent it started. */
  archive: (r: SavedReview) => Promise<void>;
  /** Deletes an archived review: its files, its pin, and the agent it started. */
  remove: (r: SavedReview) => Promise<void>;
  /** The forge behind a checkout's origin, if it is one this extension knows. */
  forgeFor: (root: string) => Promise<{ remote?: Remote; forge: Forge } | undefined>;
}

export const forgeFromOrigin =
  (auth: Auth) =>
  async (root: string): Promise<{ remote: Remote; forge: Forge } | undefined> => {
    const url = await originUrl(root);
    const remote = url ? parseRemote(url) : undefined;
    return remote && { remote, forge: createForge(remote, (u, init) => auth.fetch(remote.kind, u, init)) };
  };

// ------------------------------------------------------------- the questions

type Row = vscode.QuickPickItem & {
  pr?: PrInfo;
  branch?: Branch;
  lookup?: number;
  saved?: SavedReview;
  /** The button on a saved review's row was pressed: archive it, or delete it when it is archived already. */
  button?: boolean;
  /** The row that opens the list of archived reviews. */
  archived?: boolean;
  compare?: boolean;
};
type TargetRow = vscode.QuickPickItem & { ref?: string; local?: boolean; attach?: boolean };
type WhereRow = vscode.QuickPickItem & { id: 'worktree' | 'switch' };
type HowRow = vscode.QuickPickItem & { id: 'look' | 'resume' };

const separator = (label: string) => ({ label, kind: vscode.QuickPickItemKind.Separator });
const refOf = (b: Branch) => (b.remote ? `origin/${b.name}` : b.name);

function prRow(pr: PrInfo, current: string | undefined): Row {
  return {
    label: `$(git-pull-request) #${pr.id} ${pr.title}`,
    description: `${pr.sourceRef} → ${pr.targetRef}${!pr.fork && pr.sourceRef === current ? '  ·  current branch' : ''}`,
    detail: [pr.author, pr.fork ? 'from a fork' : ''].filter(Boolean).join(' · ') || undefined,
    pr,
  };
}

function branchRow(b: Branch): Row {
  return {
    label: `$(git-branch) ${b.name}`,
    description: [b.local ? '' : 'on origin only', b.when].filter(Boolean).join(' · '),
    branch: b,
  };
}

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};
/** True when two spellings name the same folder. */
const samePath = (a: string, b: string) => a === b || real(a) === real(b);

/** The review worktrees of a repo: the ones Start Review made, under decompr.worktreeDir. */
async function reviewWorktrees(main: string): Promise<string[]> {
  return managedWorktrees(main, worktreeBase());
}

/** Every review saved for a repo: in this checkout, in the main folder, and in each review worktree. */
export async function allSaved(root: string): Promise<SavedReview[]> {
  const main = (await mainRepoDir(root)) ?? root;
  const folders: string[] = [];
  for (const dir of [root, main, ...(await reviewWorktrees(main))]) {
    if (!folders.some((f) => samePath(f, dir))) folders.push(dir);
  }
  return folders.flatMap((dir) => savedReviews(dir));
}

/**
 * A saved review as a row: what it is of, then what there is to know before picking it. One that is not
 * archived is a row of Start Review, with a button that archives it. An archived one is a row of the list
 * of archived reviews, with a button that deletes it.
 */
function savedRow(r: SavedReview, root: string, main: string, branches: Branch[]): Row {
  const st = r.state;
  const drafts = draftCount(st);
  const branch = reviewBranch(st);
  const facts = [
    st.archived ? `archived ${ago(st.archived)}` : '',
    st.pr ? `${st.pr.sourceRef} → ${st.pr.targetRef}` : '',
    `${drafts} ${drafts === 1 ? 'draft' : 'drafts'}`,
    !st.archived && st.lastOpened ? `open ${ago(st.lastOpened)}` : '',
    st.closed ? 'paused' : '',
    samePath(r.root, root) ? '' : samePath(r.root, main) ? 'in the main folder' : 'in a worktree',
    st.asOf ? `as it was at ${st.asOf.slice(0, 7)}` : '',
    branch && !branches.some((b) => b.name === branch) ? 'branch is gone' : '',
  ];
  return {
    label: `$(${st.archived ? 'archive' : 'debug-continue'}) ${reviewName(st)}`,
    description: facts.filter(Boolean).join('  ·  '),
    buttons: [
      st.archived
        ? { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Delete this archived review' }
        : { iconPath: new vscode.ThemeIcon('archive'), tooltip: 'Archive this review: it is done' },
    ],
    saved: r,
  };
}

export type SavedTarget = { root: string; key: string; archived: boolean };
export type ReviewSelection = PrInfo | { saved: SavedTarget; action: 'resume' | 'look' | 'archive' | 'delete' }
  | { compare: 'branches' | 'commits' | 'working' };

function visible(state: State, branch?: string, head?: string) {
  const exact = expectedHead(state);
  return !whyHidden(state, branch) && (!exact || exact === head) && !(state.checkout && branch);
}

/** Reuse the picker's details and ordering. Checkout paths stay on the extension side. */
export async function browserReviews(root: string) {
  const [reviews, main, branches, branch, head] = await Promise.all([
    allSaved(root), mainRepoDir(root), listBranches(root), currentBranch(root), headSha(root).catch(() => undefined),
  ]);
  const current = readCurrent(root);
  const time = (r: SavedReview) => r.state.archived || r.state.lastOpened || 0;
  return reviews
    .filter((r) => r.key !== current || !samePath(r.root, root) || !visible(r.state, branch, head))
    .sort((a, b) => time(b) - time(a))
    .map((r) => ({
      target: { key: r.key, root: r.root, archived: !!r.state.archived },
      name: reviewName(r.state),
      paused: !!r.state.closed,
      detail: savedRow(r, root, main ?? root, branches).description,
    }));
}

/** The agent a review started itself, which archiving or deleting the review ends. */
const startedAgent = (r: SavedReview) => (r.state.agent?.started ? r.state.agent : undefined);

/** A list row can outlive the checkout it described, including while a prompt is open. */
async function verifySavedLocation(main: string, r: SavedReview) {
  if (!r.state.checkout || samePath(main, r.root)) return;
  const { mark } = await checkManaged(main, worktreeBase(), r.root, r.key);
  if (mark.head !== expectedHead(r.state)) throw new Error('The saved review and worktree are at different commits.');
}

async function deleteFromRow(d: StartDeps, main: string, r: SavedReview) {
  const agent = startedAgent(r) ? ` The agent it started (${r.state.agent!.handle}) is ended too.` : '';
  if (await d.ui.confirm(`Delete the archived review of ${reviewName(r.state)}? Drafts that were never promoted are lost.${agent}`, 'Delete')) {
    await verifySavedLocation(main, r);
    await d.remove(r);
  }
}

/**
 * Archives a saved review from its row. Nothing is lost, so it asks only when an agent would be ended.
 * A review that had a worktree to itself no longer needs it, so removing that is offered.
 */
async function archiveFromRow(d: StartDeps, root: string, main: string, r: SavedReview): Promise<void> {
  const { ui, log } = d;
  const name = reviewName(r.state);
  const agent = startedAgent(r);
  if (agent && !(await ui.confirm(`Archive the review of ${name}? The agent it started (${agent.handle}) is ended.`, 'Archive'))) return;
  await verifySavedLocation(main, r);
  await d.archive(r);
  const spare =
    !samePath(r.root, root) &&
    (await reviewWorktrees(main)).some((w) => samePath(w, r.root)) &&
    savedReviews(r.root).every((x) => x.state.archived);
  if (!spare) return ui.info(`archived the review of ${name}. Quick Pick lists it under Archived reviews.`);
  if (!(await ui.confirm(`Archived the review of ${name}. Its worktree, ${r.root}, is not needed to keep it. Remove the worktree?`, 'Remove Worktree'))) return;
  try {
    await removeWorktree(main, r.root);
    log(`removed worktree ${r.root} of the archived review ${r.key}`);
  } catch (e) {
    ui.error(`the worktree was not removed. ${msg(e)}`);
  }
}

/**
 * The list of archived reviews, newest first. Picking one asks whether to look at it as it was or to resume it.
 * The button on a row deletes that review, and the list comes back while it has any left.
 */
async function openArchived(
  d: StartDeps,
  root: string,
  main: string,
  current: string | undefined,
  branches: Branch[],
  onScreen: (r: SavedReview) => boolean,
): Promise<string | undefined> {
  const { ui } = d;
  for (;;) {
    const list = (await allSaved(root))
      .filter((r) => r.state.archived && !onScreen(r))
      .sort((a, b) => (b.state.archived ?? 0) - (a.state.archived ?? 0));
    if (!list.length) return undefined;
    const row = await ui.pick<Row>({
      title: 'Start Review: archived reviews',
      placeholder: 'Pick one to look at it as it was, or to resume it',
      items: list.map((r) => savedRow(r, root, main, branches)),
      button: (item) => ({ ...item, button: true }),
    });
    const r = row?.saved;
    if (!r) return undefined;
    const name = reviewName(r.state);
    if (row.button) {
      await deleteFromRow(d, main, r);
      continue;
    }
    const at = r.state.head ? `${r.state.head.slice(0, 7)}, the commit it last saw` : 'the commit it last saw';
    const how = await ui.pick<HowRow>({
      title: `Start Review: ${name}`,
      items: [
        { id: 'look', label: '$(history) Look at it as it was', detail: `Opens a worktree at ${at}, in a new window. It stays archived.` },
        { id: 'resume', label: '$(debug-continue) Resume it', detail: 'Takes it out of the archive and puts it back on screen, where it was left, with its drafts.' },
      ],
    });
    if (!how) return undefined;
    return how.id === 'look' ? await openAtPin(d, root, r, branches, true) : await openSaved(d, root, r, current, branches);
  }
}

/** Asks before the checkout leaves a branch whose review has an agent at work: the files under that agent are about to change. */
async function okToLeave(d: StartDeps): Promise<boolean> {
  const terminal = d.working();
  return !terminal || d.ui.confirm(`The review agent (${terminal}) is working. Switching branches changes the files under it.`, 'Switch');
}

export async function reviewRoot(ui: Ui): Promise<string | undefined> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (!folders.length) {
    ui.error('open a folder inside a git repository first.');
    return undefined;
  }
  const folder =
    folders.length === 1 ? folders[0] : await vscode.window.showWorkspaceFolderPick({ placeHolder: 'Review which folder?' });
  if (!folder) return undefined;
  const root = await repoRoot(folder.uri.fsPath);
  if (!root) {
    ui.error(`${folder.name} is not inside a git repository.`);
    return undefined;
  }

  return root;
}

/** A browser selection skips only the first question. Check the checkout and saved reviews again at click time. */
export async function startReview(d: StartDeps, folder?: string, selected?: ReviewSelection): Promise<string | undefined> {
  const { ui, log } = d;
  const root = folder ?? await reviewRoot(ui);
  if (!root) return undefined;
  try {
    const found = await d.forgeFor(root);
    const forge = found?.forge;
    const remote = found?.remote;
    const current = await currentBranch(root);
    const branches = await listBranches(root);
    log(`start: root=${root} branch=${current ?? '(detached)'} forge=${remote ? remoteLabel(remote) : forge ? forge.kind : 'none'}`);

    let branchChoice: Row | undefined;
    if (selected && 'compare' in selected) {
      if (selected.compare === 'commits') return await startCompare(d, root, current);
      if (selected.compare === 'working') return await startWorking(d, root, current, branches);
      branchChoice = await ui.pick<Row>({ title: 'Review which branch?', items: branches.map(branchRow) });
      if (!branchChoice) return undefined;
      selected = undefined;
    }

    // 1. What are you reviewing?
    let prError: string | undefined;
    const prs: Promise<PrInfo[]> = forge && !selected
      ? forge.listOpenPrs(PR_LIMIT)
        .then((list) => list.map(({ reviewers, date, draft, ...pr }) => pr))
        .catch((e) => {
          prError = msg(e);
          log(`listing PRs failed: ${prError}`);
          return [];
        })
      : Promise.resolve([]);

    // Every saved review but the one on screen can come back, newest first. The archived ones are behind one row.
    const main = (await mainRepoDir(root)) ?? root;
    const everywhere = await allSaved(root);
    const here = readCurrent(root);
    const showing = here && visible(Session.readState(root, here), current, await headSha(root)) ? here : undefined;
    const onScreen = (r: SavedReview) => r.key === showing && samePath(r.root, root);
    if (selected && 'saved' in selected) {
      const { saved, action } = selected;
      const r = everywhere.find((item) => item.key === saved.key && samePath(item.root, saved.root));
      if (!r || onScreen(r) || !!r.state.archived !== saved.archived) throw new Error('This review changed. Reopen saved reviews.');
      if (action === 'resume') return await openSaved(d, root, r, current, branches);
      if (action === 'look' && r.state.archived) return await openAtPin(d, root, r, branches, true);
      if (action === 'archive' && !r.state.archived) await archiveFromRow(d, root, main, r);
      if (action === 'delete' && r.state.archived) await deleteFromRow(d, main, r);
      return undefined;
    }
    const others = everywhere
      .filter((r) => !r.state.archived && !onScreen(r))
      .sort((a, b) => (b.state.lastOpened ?? 0) - (a.state.lastOpened ?? 0));
    const archived = everywhere.filter((r) => r.state.archived && !onScreen(r)).length;

    const rows = (list: PrInfo[] | undefined): Row[] => {
      const out: Row[] = [];
      if (others.length || archived) {
        out.push(separator('Saved reviews'), ...others.map((r) => savedRow(r, root, main, branches)));
        if (archived) {
          out.push({ label: `$(archive) Archived reviews (${archived})…`, description: 'look at one as it was, resume it, or delete it', archived: true });
        }
        out.push(separator('Start a new review'));
      }
      const cur = branches.find((b) => b.name === current);
      if (cur) out.push({ ...branchRow(cur), description: 'current branch', detail: 'Review this checkout in place.' });
      out.push({
        label: '$(git-compare) Two commits, tags or refs…',
        detail: 'Everything that differs between any two points in history. Nothing to promote; the agent can still review and fix.',
        compare: true,
      });
      if (forge) {
        out.push(separator('Open pull requests'));
        if (!list) out.push({ label: '$(loading~spin) Loading pull requests…' });
        else if (prError) out.push({ label: '$(warning) Could not list pull requests', detail: prError });
        else if (!list.length) out.push({ label: 'No open pull requests' });
        else out.push(...list.map((p) => prRow(p, current)));
        if (list && list.length >= PR_LIMIT) out.push({ label: `Showing the ${PR_LIMIT} most recent. Type a PR number for any other.` });
      }
      out.push(separator('Branches'), ...branches.filter((b) => b.name !== current).map(branchRow));
      return out;
    };

    const match = selected && matchingReview(everywhere, prIdentity(remote, selected.id));
    const resume = match?.state.archived ? undefined : match;
    const first: Row | undefined = selected ? { label: selected.title, pr: selected, saved: resume } : branchChoice ?? await ui.pick<Row>({
      title: 'Start Review: what are you reviewing?',
      placeholder: forge ? 'Pick a pull request or a branch, or type a PR number' : 'Pick a branch',
      items: rows(undefined),
      later: forge ? prs.then(rows) : undefined,
      dynamic: forge
        ? (typed) => {
            const m = /^#?(\d+)$/.exec(typed.trim());
            return m ? { label: `$(git-pull-request) PR #${m[1]}`, description: 'look up this number', alwaysShow: true, lookup: Number(m[1]) } : undefined;
          }
        : undefined,
      button: (row) => (row.saved ? { ...row, button: true } : row),
    });
    if (first?.saved && first.button) {
      await archiveFromRow(d, root, main, first.saved);
      return undefined;
    }
    if (first?.archived) return await openArchived(d, root, main, current, branches, onScreen);
    if (first?.saved) return await openSaved(d, root, first.saved, current, branches);
    if (first?.compare) return await startCompare(d, root, current);
    if (!first || !(first.pr || first.branch || first.lookup)) return undefined;

    let pr: PrInfo | undefined = first.pr;
    if (first.lookup && forge) pr = await ui.busy(`Loading PR #${first.lookup}…`, () => forge.getPr(first.lookup!));

    // 2. Against what? A PR already knows; a branch needs a target.
    let branch: string | undefined;
    let target: string;
    let targetRef: string | undefined;
    if (pr) {
      branch = pr.fork ? undefined : pr.sourceRef;
      target = `origin/${pr.targetRef}`;
    } else {
      const picked = first.branch!;
      branch = picked.name;
      const listed = await prs;
      let known = listed.find((p) => !p.fork && p.sourceRef === picked.name);
      if (!known && forge && listed.length >= PR_LIMIT) known = await forge.findPrForBranch(picked.name).catch(() => undefined);
      const prTarget = known ? `origin/${known.targetRef}` : undefined;
      const fallback = await defaultBase(root);

      const targets: TargetRow[] = [];
      if (prTarget) {
        targets.push({
          label: `$(git-pull-request) ${prTarget}`,
          description: `target of PR #${known!.id}`,
          detail: 'Attaches the PR, so drafts can be promoted to it.',
          ref: prTarget,
          attach: true,
        });
      }
      if (fallback && fallback !== prTarget && fallback !== refOf(picked)) {
        targets.push({ label: `$(git-branch) ${fallback}`, description: 'default branch', ref: fallback });
      }
      targets.push(separator('Branches'));
      for (const b of branches) {
        const ref = refOf(b);
        if (b.name !== picked.name && ref !== prTarget && ref !== fallback) {
          targets.push({ label: `$(git-branch) ${ref}`, description: b.when, ref, local: !b.remote });
        }
      }
      const second = await ui.pick<TargetRow>({
        title: `Start Review: compare ${picked.name} against…`,
        placeholder: known
          ? `Any target other than PR #${known.id}'s reviews the branch without the PR: drafts only`
          : 'Pick the branch this one will merge into',
        items: targets,
      });
      if (!second?.ref) return undefined;
      target = second.ref;
      targetRef = (second.local ? 'refs/heads/' : 'refs/remotes/') + target;
      if (second.attach) pr = known;
    }

    // 3. Where should it open? Only asked when it is not what is checked out here.
    const name = pr ? `PR #${pr.id}` : branch!;
    let where: 'here' | 'worktree' | 'switch' = 'here';
    if (!current || branch !== current) {
      where = 'worktree';
      if (branch) {
        const options: WhereRow[] = [
          {
            id: 'worktree',
            label: '$(multiple-windows) Open in a worktree',
            detail: `A separate folder in a new window. This checkout stays on ${current ?? 'its current commit'}.`,
          },
          {
            id: 'switch',
            label: `$(git-branch) Switch this checkout to ${branch}`,
            detail: 'Runs git checkout here. Git refuses if uncommitted changes would be overwritten.',
          },
        ];
        const third = await ui.pick<WhereRow>({ title: `Start Review: where should ${name} open?`, items: options });
        if (!third) return undefined;
        where = third.id;
      }
    }

    // Something reviewed before has a saved review, which is resumed with its drafts wherever it opens now.
    const identity: ReviewIdentity = pr ? prIdentity(remote, pr.id) : ['branch', branch!, targetRef!];
    const key = keyFor(identity);
    const saved = matchingReview(everywhere, identity);
    if (saved) await verifySavedLocation(main, saved);
    const plan: Plan = { root, key, identity, remote, pr, branch, target, targetRef: targetRef ?? 'refs/remotes/' + target, branches, saved };
    if (where === 'worktree') {
      const dir = await ui.busy(`Preparing a worktree for ${name}…`, () => openInWorktree(plan, d));
      await ui.openFolder(dir);
      return undefined;
    }

    // Check out first: if git refuses, nothing has been touched.
    if (where === 'switch') {
      const dirty = await uncommitted(root);
      if (dirty.length) throw new Error(uncommittedWhy(dirty.length, branch!));
      if (!(await okToLeave(d))) return undefined;
      await ui.busy(`Switching to ${branch}…`, () => switchTo(plan));
    }
    if (await currentBranch(root) !== branch) throw new Error('The branch changed. Reopen the review.');
    await d.beforeReplace();
    return await ui.busy(`Starting the review of ${name}…`, () => openInPlace(plan, ui, log));
  } catch (e) {
    log(`start failed: ${msg(e)}`);
    ui.error(msg(e));
    return undefined;
  }
}

/**
 * Puts a saved review back on screen. One saved in another checkout opens that folder. One saved here
 * comes back in place, after its branch is checked out; when its branch is gone, or it has no branch and
 * its commit is not what is checked out, it opens in a worktree at the commit it was last seen at.
 * An archived review is resumed the same way, and is archived no longer.
 */
async function openSaved(d: StartDeps, root: string, r: SavedReview, current: string | undefined, branches: Branch[]): Promise<string | undefined> {
  const { ui, log } = d;
  if (!samePath(r.root, root)) {
    // Its own window may have it open and be saving it, so it is read again now, and written only if something has to change.
    const st = Session.readState(r.root, r.key);
    const main = await mainRepoDir(root);
    if (!main) throw new Error('Cannot verify the repository of this review.');
    if (!samePath(r.root, main)) {
      const { mark } = await checkManaged(main, worktreeBase(), r.root, r.key);
      const expected = expectedHead(st) ?? st.head;
      if (expected && expected !== mark.head) throw new Error('The saved review and worktree are at different commits.');
    } else {
      const exact = expectedHead(st);
      const want = reviewBranch(st);
      if (st.checkout || (exact && exact !== await headSha(main)) || (want && want !== await currentBranch(main)) ||
          (!want && st.head && st.head !== await headSha(main))) {
        throw new Error('Open the main checkout and resume this review there to switch safely.');
      }
    }
    if (st.closed || st.archived || readCurrent(r.root) !== r.key) Session.init(r.root, { ...st, closed: false, archived: undefined });
    await ui.openFolder(r.root);
    return undefined;
  }
  const exact = expectedHead(r.state);
  if (r.state.checkout) {
    const main = await mainRepoDir(root);
    if (!main || samePath(main, root)) return openAtPin(d, root, r, branches);
    await verifySavedLocation(main, r);
  }
  if (exact && (await headSha(root) !== exact || (r.state.identity[0] === 'commits' && (await uncommitted(root)).length))) {
    return openAtPin(d, root, r, branches);
  }
  const want = exact ? undefined : reviewBranch(r.state);
  const away = want ? !branches.some((b) => b.name === want) : !!r.state.head && r.state.head !== (await headSha(root));
  if (away) return await openAtPin(d, root, r, branches);
  if (want && want !== current) {
    // Stricter than git: it would carry uncommitted files onto the review's branch, where they would look like part of the change.
    const dirty = await uncommitted(root);
    if (dirty.length) {
      ui.error(uncommittedWhy(dirty.length, want));
      return undefined;
    }
    if (!(await okToLeave(d))) return undefined;
    await ui.busy(`Switching to ${want}…`, () => checkoutBranch(root, want));
    log(`switched to ${want} for the saved review`);
  }
  if (want && want !== await currentBranch(root)) throw new Error('The branch changed. Reopen the review.');
  await d.beforeReplace();
  const st = Session.readState(root, r.key);
  // On its branch again, the review follows that branch: it is no longer shown as it was at one commit.
  Session.init(root, { ...st, closed: false, archived: undefined, asOf: want ? undefined : st.asOf });
  return root;
}

/**
 * Opens a saved review as it was: in a worktree at the commit its pin holds, which git keeps though the
 * branch may be gone. The review's files move into that worktree. The agent it had worked in another
 * checkout, so it is let go of; a new one can be started there.
 * `look` is for an archived review that is only looked at: it stays archived.
 */
async function openAtPin(d: StartDeps, root: string, r: SavedReview, branches: Branch[], look = false): Promise<string | undefined> {
  const { ui, log } = d;
  const pin = await pinned(root, r.key);
  const expected = expectedHead(r.state) ?? r.state.head;
  if (pin && expected && pin !== expected) throw new Error('The saved review and its pin disagree. Check the saved commit before retrying.');
  const sha = pin ?? (expected && (await git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${expected}^{commit}`]).catch(() => undefined)));
  if (!sha) {
    const still = r.state.archived ? 'It can still be deleted.' : 'It can still be archived, and deleted from the archived reviews.';
    ui.error(`the commit the review of ${reviewName(r.state)} was last seen at is not in this repository any more, so it cannot be opened. ${still}`);
    return undefined;
  }
  const main = (await mainRepoDir(root)) ?? root;
  await verifySavedLocation(main, r);
  const want = reviewBranch(r.state);
  const gone = !!want && !branches.some((b) => b.name === want);
  const dir = await ui.busy(`Preparing a worktree at ${sha.slice(0, 10)}…`, async () => {
    const at = await worktreeAt(main, worktreeBase(), r.key, sha);
    // This window is that worktree: the review on screen steps aside first.
    if (samePath(at, root)) await d.beforeReplace();
    if (!samePath(at, r.root)) moveReview(r.root, at, r.key);
    const st = Session.readState(at, r.key);
    // A branch that is gone is forgotten. One that is still there is kept, so resuming the review later can return to it.
    Session.init(at, { ...st, branch: gone ? undefined : st.branch, closed: false, agent: undefined, head: sha, checkout: sha, asOf: sha, archived: look ? st.archived : undefined });
    await d.endAgent({ ...r, state: st });
    return at;
  });
  log(`opened the saved review ${r.key} as it was at ${sha.slice(0, 10)}, in ${dir}`);
  if (samePath(dir, root)) return dir;
  await ui.openFolder(dir);
  return undefined;
}

/** Compare the working tree directly with the chosen tip, including untracked files. */
async function startWorking(d: StartDeps, root: string, branch: string | undefined, branches: Branch[]) {
  const row = await d.ui.pick({
    title: 'Compare the working tree against…',
    items: [
      { label: 'HEAD', description: 'Uncommitted changes only', ref: 'HEAD' },
      ...branches.filter((b) => b.remote).map((b) => ({ label: 'origin/' + b.name, ref: 'origin/' + b.name, description: 'Fetch and compare with the remote tip' })),
    ],
  });
  if (!row) return;
  const baseRef = row.ref;
  const mergeBase = await d.ui.busy('Resolving the comparison base…', async () => {
    if (baseRef !== 'HEAD') await fetchRef(root, baseRef.slice('origin/'.length), true);
    return git(root, ['rev-parse', '--verify', baseRef === 'HEAD' ? 'HEAD' : 'refs/remotes/' + baseRef]);
  });
  const identity: ReviewIdentity = ['working', branch ? 'branch' : 'detached', branch ?? await headSha(root), baseRef];
  const key = keyFor(identity);
  const saved = matchingReview(await allSaved(root), identity);
  if (branch !== await currentBranch(root)) throw new Error('The branch changed. Reopen the comparison.');
  await d.beforeReplace();
  Session.init(root, resumed(root, key, saved, { key, identity, kind: 'branch', branch, baseRef, mergeBase }));
  return root;
}

/**
 * A review of exactly what differs between two commits, named any way git
 * understands. When the newer one is what is checked out, it opens here;
 * otherwise in a worktree at that commit, so the files on disk are the ones under review.
 */
async function startCompare(d: StartDeps, root: string, current: string | undefined): Promise<string | undefined> {
  const { ui, log } = d;
  const commit = (name: string) =>
    git(root, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]).catch(() => {
      throw new Error(`"${name}" is not a commit, tag or branch in this repository.`);
    });
  const toName = (
    await ui.input({
      title: 'Start Review: review the code as of…',
      prompt: 'A commit, tag or branch. HEAD reviews this checkout in place; anything else opens in a worktree.',
      value: 'HEAD',
    })
  )?.trim();
  if (!toName) return undefined;
  const to = await commit(toName);
  const fromName = (
    await ui.input({
      title: `Start Review: compare ${toName} with…`,
      prompt: 'The older commit, tag or branch. The review shows everything that differs between the two.',
    })
  )?.trim();
  if (!fromName) return undefined;
  const from = await commit(fromName);
  if (from === to) {
    ui.error(`${fromName} and ${toName} are the same commit, so there is nothing to review.`);
    return undefined;
  }
  // The older commit itself is the base, not a merge base: this compares two states, whatever their history.
  const identity: ReviewIdentity = ['commits', from, to];
  const key = keyFor(identity);
  const fresh = { key, identity, kind: 'branch' as const, remote: undefined, pr: undefined, baseRef: fromName, mergeBase: from };
  const saved = matchingReview(await allSaved(root), identity);
  const main = (await mainRepoDir(root)) ?? root;
  if (saved) await verifySavedLocation(main, saved);

  if (to === (await headSha(root)) && !(await uncommitted(root)).length) {
    await d.beforeReplace();
    if (await headSha(root) !== to || await currentBranch(root) !== current) throw new Error('Checkout changed. Reopen the comparison.');
    Session.init(root, resumed(root, key, saved, { ...fresh, branch: current }));
    log(`review started in place: ${toName} against ${fromName}`);
    return root;
  }

  const dir = await ui.busy(`Preparing a worktree at ${toName}…`, async () => {
    const at = await worktreeAt(main, worktreeBase(), key, to);
    if (samePath(at, root)) await d.beforeReplace();
    Session.init(at, { ...resumed(at, key, saved, { ...fresh, branch: undefined }), head: to, checkout: to });
    return at;
  });
  await ui.openFolder(dir);
  return undefined;
}

// ------------------------------------------------------------- carrying it out

/** What a review that is starting knows afresh. Everything else a saved review of the same thing has is kept. */
type Fresh = Pick<State, 'identity' | 'key' | 'kind' | 'remote' | 'pr' | 'baseRef' | 'mergeBase' | 'branch'>;

/**
 * The state a review starts with in `dir`: new, or the saved review of the same thing, brought up to date.
 * A saved review comes to where it is opened, so there is never a second one of the same thing.
 */
function resumed(dir: string, key: string, saved: SavedReview | undefined, fresh: Fresh): State {
  const source = saved?.root ?? dir;
  if (!saved && !Session.has(dir, key)) return newState(fresh);
  const previous = Session.readState(source, key);
  if (!sameIdentity(previous.identity, fresh.identity)) throw new Error('The saved review changed. Reopen saved reviews.');
  if (!samePath(source, dir)) moveReview(source, dir, key);
  return { ...Session.readState(dir, key), ...fresh, closed: false, checkout: undefined, asOf: undefined, archived: undefined };
}

interface Plan {
  root: string;
  /** The key of what is being reviewed, and the saved review of it if there is one. */
  key: string;
  identity: ReviewIdentity;
  targetRef: string;
  saved?: SavedReview;
  remote?: Remote;
  pr?: PrInfo;
  /** Undefined for a PR from a fork, which is not a branch of origin. */
  branch?: string;
  /** What to compare against, e.g. "origin/main". */
  target: string;
  branches: Branch[];
}

/** Brings origin's copy of a ref up to date. A branch diff can live without it; a PR cannot. */
async function fetchRef(dir: string, ref: string, required: boolean): Promise<void> {
  try {
    await git(dir, ['fetch', 'origin', ref]);
  } catch (e) {
    if (required) throw e;
  }
}

const fetchTarget = (dir: string, p: Plan) =>
  p.targetRef.startsWith('refs/remotes/') && p.target.startsWith('origin/') ? fetchRef(dir, p.target.slice('origin/'.length), !!p.pr) : Promise.resolve();

async function switchTo(p: Plan): Promise<void> {
  if (p.pr) await fetchRef(p.root, p.pr.sourceRef, true);
  // For a branch that only exists on origin, git creates a local one that tracks it.
  await checkoutBranch(p.root, p.branch!);
}

async function openInPlace(p: Plan, ui: Ui, log: (s: string) => void): Promise<string> {
  await fetchTarget(p.root, p);
  const branch = await currentBranch(p.root);
  if (branch !== p.branch) throw new Error('The branch changed. Reopen the review.');
  const mb = await mergeBase(p.root, p.targetRef);
  if (p.pr) {
    if (p.pr.headSha && (await headSha(p.root)) !== p.pr.headSha) {
      ui.info(`this checkout is not at PR #${p.pr.id}'s latest commit. Pull to review exactly what the PR shows.`);
    }
    Session.init(p.root, resumed(p.root, p.key, p.saved, { key: p.key, identity: p.identity, kind: 'pr', remote: p.remote, pr: p.pr, baseRef: p.target, branch, mergeBase: mb }));
  } else {
    Session.init(p.root, resumed(p.root, p.key, p.saved, { key: p.key, identity: p.identity, kind: 'branch', remote: undefined, pr: undefined, baseRef: p.target, branch, mergeBase: mb }));
  }
  log(`review started in place: ${p.pr ? `PR #${p.pr.id}` : branch} against ${p.target}`);
  return p.root;
}

export const worktreeBase = () =>
  (vscode.workspace.getConfiguration('decompr').get<string>('worktreeDir') ?? '~/.decompr/worktrees').replace(/^~(?=$|\/)/, os.homedir());

async function openInWorktree(p: Plan, d: StartDeps): Promise<string> {
  const main = (await mainRepoDir(p.root)) ?? p.root;
  await fetchTarget(main, p);

  let sha: string;
  if (p.pr) {
    // GitHub exposes every PR head, forks included, under pull/<n>/head.
    await fetchRef(main, p.remote?.kind === 'github' ? `pull/${p.pr.id}/head` : p.pr.sourceRef, true);
    sha = await git(main, ['rev-parse', '--verify', '--end-of-options', (p.pr.headSha || 'FETCH_HEAD') + '^{commit}']);
  } else {
    // A local branch is reviewed as it is locally; one that is only on origin is fetched first.
    const b = p.branches.find((x) => x.name === p.branch)!;
    if (!b.local) await fetchRef(main, b.name, false);
    sha = await git(main, ['rev-parse', b.local ? `refs/heads/${b.name}` : `refs/remotes/origin/${b.name}`]);
  }

  const mb = await mergeBase(main, p.targetRef, sha);
  const dir = await worktreeAt(main, worktreeBase(), p.key, sha);
  // The worktree sits on a commit, not a branch, so the review names none.
  const fresh: Fresh = p.pr
    ? { key: p.key, identity: p.identity, kind: 'pr', remote: p.remote, pr: { ...p.pr, headSha: sha }, baseRef: p.target, mergeBase: mb, branch: undefined }
    : { key: p.key, identity: p.identity, kind: 'branch', remote: undefined, pr: undefined, baseRef: p.target, mergeBase: mb, branch: undefined };
  // This window is that worktree: the review on screen steps aside, so it does not write over what is saved next.
  if (samePath(dir, p.root)) await d.beforeReplace();
  Session.init(dir, { ...resumed(dir, p.key, p.saved, fresh), head: sha, checkout: sha });
  return dir;
}

export async function removeWorktree(main: string, dir: string): Promise<string[]> {
  return removeManaged(main, worktreeBase(), dir);
}

/** "Remove PR Worktrees": lists this repo's review worktrees and removes the ones picked. */
export async function removeWorktrees(log: (s: string) => void): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  const root = folder && (await repoRoot(folder.uri.fsPath));
  if (!root) {
    void vscode.window.showErrorMessage('DecomPR: open a folder inside a git repository first.');
    return;
  }
  const main = (await mainRepoDir(root)) ?? root;
  const all = await reviewWorktrees(main);
  if (!all.length) {
    void vscode.window.showInformationMessage(`No review worktrees of ${path.basename(main)} under ${worktreeBase()}.`);
    return;
  }
  const here = fs.realpathSync(root);
  const picks = await vscode.window.showQuickPick(
    all.map((p) => ({
      label: path.basename(p),
      description: p === here ? 'open in this window: run this from another window' : undefined,
      detail: p,
      p,
    })),
    { title: 'Remove which review worktrees?', canPickMany: true },
  );
  for (const pick of picks ?? []) {
    if (pick.p === here) continue;
    try {
      const kept = await removeWorktree(main, pick.p);
      log(`removed worktree ${pick.p}${kept.length ? `; kept ${kept.join(', ')} in ${main}` : ''}`);
    } catch (e) {
      void vscode.window.showErrorMessage(`DecomPR: ${pick.label} was not removed. ${msg(e)}`);
    }
  }
}
