// Where reviews are kept on disk. No vscode imports.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { keyFor, prIdentity, sameIdentity, type SavedReview, type State } from './model';

export const DIR = '.decompr';

// A checkout keeps every review it has had, each in its own folder, and names the one on screen:
//   .decompr/current           one line: the key of the review on screen in this checkout
//   .decompr/reviews/<key>/    that review's files
/** A review's folder. Each helper below takes one. */
export function reviewDir(root: string, key: string): string {
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(key)) throw new Error('Invalid review key.');
  return child(child(child(root, DIR), 'reviews'), key);
}

/** A branch can contain links even when its checkout is trusted. Never follow one for review data. */
function child(dir: string, name: string): string {
  const file = path.join(dir, name);
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`Refusing a link in review data: ${file}`);
  return file;
}

/** A PR must never supply the state we resume, or receive drafts in a file tracked by Git. */
function checkReviewStorage(root: string): void {
  child(root, DIR);
  const tracked = execFileSync('git', ['ls-files', '--', ':(icase)' + DIR], { cwd: root, timeout: 5000 });
  if (tracked.length) throw new Error(`This checkout tracks ${DIR} in Git. DecomPR requires a private, untracked folder.`);
}

export function prepareReviewDir(root: string, key: string): string {
  checkReviewStorage(root);
  const dir = reviewDir(root, key);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const ignore = child(child(root, DIR), '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n', { flag: 'wx' });
  else if (fs.readFileSync(ignore, 'utf8').trim() !== '*') throw new Error(`Unexpected ${DIR}/.gitignore. Review data must be ignored.`);
  return dir;
}

export const stateFile = (dir: string) => child(dir, 'state.json');
export const agentFile = (dir: string) => child(dir, 'agent.jsonl');
export const instructionsFile = (dir: string) => child(dir, 'AGENT.md');
export const prFile = (dir: string) => child(dir, 'pr.md');
/** The files of the sections the agent was last asked to review in depth, one path on each line. */
export const reviewListFile = (dir: string) => child(dir, 'review-files.txt');
const currentFile = (root: string) => child(child(root, DIR), 'current');

/** The key of the review on screen in a checkout, when it names a review that is saved there. */
export function readCurrent(root: string): string | undefined {
  try {
    const key = fs.readFileSync(currentFile(root), 'utf8').trim();
    return key && fs.existsSync(stateFile(reviewDir(root, key))) ? key : undefined;
  } catch {
    return undefined;
  }
}

export function writeCurrent(root: string, key: string): void {
  fs.writeFileSync(currentFile(root), key + '\n');
}

/** Leaves a checkout with no review on screen. Every review saved in it stays. */
export function clearCurrent(root: string): void {
  fs.rmSync(currentFile(root), { force: true });
}

/** The keys of the reviews saved in a checkout. */
export function savedKeys(root: string): string[] {
  if (!fs.existsSync(child(root, DIR))) return [];
  checkReviewStorage(root);
  const reviews = child(child(root, DIR), 'reviews');
  if (!fs.existsSync(reviews)) return [];
  return fs.readdirSync(reviews, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .filter((key) => fs.existsSync(stateFile(reviewDir(root, key))));
}

/** Require a matching folder and comparison. Never use an incomplete agent binding. */
export function readReviewState(file: string): State {
  const state: State = JSON.parse(fs.readFileSync(file, 'utf8'));
  const id = state.identity;
  if (state.version !== 1 || !Array.isArray(id) || state.key !== path.basename(path.dirname(file)) ||
      keyFor(id) !== state.key || (state.pr ? !sameIdentity(id, prIdentity(state.remote, state.pr.id)) : id[0] === 'pr')) {
    throw new Error('The saved identity does not match its review folder.');
  }
  const a = state.agent;
  if (a && (![a.integration, a.cli, a.handle, a.identity, a.root].every((s) => typeof s === 'string' && s.length) ||
      typeof a.started !== 'boolean')) delete state.agent;
  return state;
}

/** Every review saved in a checkout. A folder whose state cannot be read is left out. */
export function savedReviews(root: string): SavedReview[] {
  const out: SavedReview[] = [];
  for (const key of savedKeys(root)) {
    try {
      out.push({ key, state: readReviewState(stateFile(reviewDir(root, key))), root });
    } catch {
      /* not a review */
    }
  }
  return out;
}

/**
 * Moves a saved review from one checkout to another: into the worktree it is opened in, or back to the main
 * folder when its worktree is removed. So a review is only ever in one place. An agent it has was told the
 * old place for its notes, and is marked as such.
 */
export function moveReview(from: string, to: string, key: string): void {
  stageReview(from, to, key).publish();
  deleteReview(from, key);
}

/** Hide an incomplete copy from discovery and other windows until the move succeeds. */
export function stageReview(from: string, to: string, key: string) {
  checkReviewStorage(from);
  const dst = reviewDir(to, key);
  if (fs.existsSync(dst)) throw new Error(`${to} already has a saved review of the same thing. Delete one of the two first.`);
  const state: State = readReviewState(stateFile(reviewDir(from, key)));
  prepareReviewDir(to, key);
  const tmp = path.join(path.dirname(dst), '.copy-' + randomUUID());
  try {
    fs.cpSync(reviewDir(from, key), tmp, { recursive: true, force: false, errorOnExist: true,
      filter: (file) => {
        if (fs.lstatSync(file).isSymbolicLink()) throw new Error('Refusing a link in review data.');
        return true;
      } });
    if (state.agent) {
      state.agent.moved = true;
      writeJson(stateFile(tmp), state);
    }
    return {
      publish() {
        if (fs.existsSync(dst)) throw new Error(`A saved review appeared at ${dst}. The separate copy is at ${tmp}.`);
        fs.renameSync(tmp, dst);
      },
      discard() { fs.rmSync(tmp, { recursive: true, force: true }); },
    };
  } catch (e) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

/**
 * Marks a saved review as done and takes it off screen. Its files stay where they are. It has no agent
 * from here on: the caller ends one the review started, and one it was connected to is let go of.
 */
export function archiveReview(root: string, key: string, now = Date.now()): void {
  checkReviewStorage(root);
  const file = stateFile(reviewDir(root, key));
  const state = readReviewState(file);
  writeJson(file, { ...state, archived: now, closed: false, agent: undefined });
  if (readCurrent(root) === key) clearCurrent(root);
}

/** Removes one saved review's files. The last one takes .decompr with it, so the checkout is as it was before any review. */
export function deleteReview(root: string, key: string): void {
  checkReviewStorage(root);
  const wasCurrent = readCurrent(root) === key;
  fs.rmSync(reviewDir(root, key), { recursive: true, force: true });
  if (wasCurrent) clearCurrent(root);
  // A checkout can contain unrelated files here. Only remove our empty layout.
  const base = child(root, DIR);
  const reviews = child(base, 'reviews');
  if (fs.existsSync(reviews) && !fs.readdirSync(reviews).length) fs.rmdirSync(reviews);
  if (fs.existsSync(base) && fs.readdirSync(base).every((name) => name === '.gitignore')) {
    const ignore = child(base, '.gitignore');
    if (fs.existsSync(ignore) && fs.readFileSync(ignore, 'utf8') === '*\n') fs.unlinkSync(ignore);
    if (!fs.readdirSync(base).length) fs.rmdirSync(base);
  }
}

export function writeJson(file: string, value: unknown): void {
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  fs.renameSync(tmp, file);
}
