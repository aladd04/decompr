// Thin wrappers over the git CLI. No vscode imports.

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DIR } from './store';

/** A path from a change or a review may point outside the checkout through a link. */
export function checkoutFile(root: string, file: string): string | undefined {
  if (path.isAbsolute(file) || file.split(/[\\/]/).includes('..')) return undefined;
  const abs = path.join(root, file);
  try {
    const relative = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(abs));
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return undefined;
    return fs.statSync(abs).isFile() ? abs : undefined;
  } catch {
    return undefined; // removed, dangling link or inaccessible
  }
}

/** Runs git. `raw` keeps the output byte for byte, which file contents need. */
export function git(cwd: string, args: string[], raw = false): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`git ${args.join(' ')}: ${(stderr || err.message).trim()}`));
      else resolve(raw ? stdout : stdout.replace(/\n$/, ''));
    });
  });
}

const tryGit = (cwd: string, args: string[]) => git(cwd, args).catch(() => undefined);

export const repoRoot = (cwd: string) => tryGit(cwd, ['rev-parse', '--show-toplevel']);
export const originUrl = (root: string) => tryGit(root, ['remote', 'get-url', 'origin']);
export const headSha = (root: string) => git(root, ['rev-parse', 'HEAD']);

/** The local ref that keeps a review's commit from being discarded once its branch is gone. Never pushed. */
export const pinRef = (key: string) => `refs/decompr/${key}`;
export const pin = (root: string, key: string, sha: string) => git(root, ['update-ref', pinRef(key), sha]);
/** Removes a review's pin. Fine when there is none. */
export const unpin = (root: string, key: string) => tryGit(root, ['update-ref', '-d', pinRef(key)]);
/** The commit a review is pinned at, if it has a pin. */
export const pinned = (root: string, key: string) => tryGit(root, ['rev-parse', '--verify', '--quiet', `${pinRef(key)}^{commit}`]);
export const mergeBase = (root: string, a: string, b = 'HEAD') => git(root, ['merge-base', a, b]);

export async function currentBranch(root: string): Promise<string | undefined> {
  const b = await tryGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return b && b !== 'HEAD' ? b : undefined;
}

/** Never let a switch replace private ignored files, including an existing review. */
export async function checkReviewTree(root: string, sha: string) {
  const names = (await git(root, ['ls-tree', '-z', '--name-only', sha])).split('\0');
  if (names.some(n => n.toLowerCase() === DIR)) {
    throw new Error(`This commit tracks ${DIR}. Choose a commit with private review storage.`);
  }
}

export async function checkoutBranch(root: string, branch: string) {
  const local = await tryGit(root, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + branch]);
  const sha = local ?? await git(root, ['rev-parse', '--verify', 'refs/remotes/origin/' + branch]);
  await checkReviewTree(root, sha);
  if ((await uncommitted(root)).length) throw new Error('Uncommitted changes. Check this checkout before switching branches.');
  await git(root, ['checkout', '--no-overwrite-ignore', branch]);
  if (await currentBranch(root) !== branch || await headSha(root) !== sha) throw new Error('The branch changed. Check the checkout before retrying.');
}

/** The main checkout's folder, which differs from `root` inside a worktree. */
export async function mainRepoDir(root: string): Promise<string | undefined> {
  const common = await tryGit(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return common?.replace(/\/\.git\/?$/, '');
}

export async function defaultBase(root: string): Promise<string | undefined> {
  const head = await tryGit(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (head) return head;
  for (const c of ['origin/main', 'origin/master', 'origin/develop']) {
    if (await tryGit(root, ['rev-parse', '--verify', '--quiet', c])) return c;
  }
  return undefined;
}

export interface Branch {
  name: string;
  /** Exists as a local branch. */
  local: boolean;
  /** Exists on origin (as of the last fetch). */
  remote: boolean;
  /** Age of its newest commit, e.g. "3 days ago". */
  when: string;
}

/** Local branches and origin's branches as one list, most recently committed first. */
export async function listBranches(root: string): Promise<Branch[]> {
  const out = await git(root, [
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(refname)%09%(committerdate:relative)',
    'refs/heads',
    'refs/remotes/origin',
  ]);
  const byName = new Map<string, Branch>();
  for (const line of out.split('\n')) {
    const [ref, when] = line.split('\t');
    const local = ref.startsWith('refs/heads/');
    const name = local ? ref.slice('refs/heads/'.length) : ref.slice('refs/remotes/origin/'.length);
    if (!name || (!local && (!ref.startsWith('refs/remotes/origin/') || name === 'HEAD'))) continue;
    const b = byName.get(name) ?? { name, local: false, remote: false, when: when ?? '' };
    if (local) b.local = true;
    else b.remote = true;
    byName.set(name, b);
  }
  return [...byName.values()];
}

export interface ChangedFile {
  path: string;
  /** A added, M modified, D deleted, R renamed. */
  status: string;
  oldPath?: string;
}

/** Everything that differs between `base` and the working tree, untracked files included. */
export async function changedFiles(root: string, base: string): Promise<ChangedFile[]> {
  const out = await git(root, ['diff', '--name-status', '-M', '-z', base]);
  const tok = out.split('\0').filter((t) => t.length > 0);
  const files: ChangedFile[] = [];
  for (let i = 0; i < tok.length; ) {
    const status = tok[i++][0];
    if (status === 'R' || status === 'C') {
      const oldPath = tok[i++];
      files.push({ path: tok[i++], status: 'R', oldPath });
    } else {
      files.push({ path: tok[i++], status });
    }
  }
  const untracked = await git(root, ['ls-files', '--others', '--exclude-standard', '-z']);
  for (const p of untracked.split('\0')) {
    if (p && !p.startsWith(DIR + '/')) files.push({ path: p, status: 'A' });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** The lines a change adds to one file and deletes from it. Git counts no lines in a binary file. */
export interface LineCount {
  added: number;
  deleted: number;
  binary?: true;
}

/** How big a change is: its files, its lines added plus deleted, and the count for each file. */
export interface ChangeSize {
  files: number;
  lines: number;
  byFile: Map<string, LineCount>;
}

/** Reads `git diff --numstat -z`. A renamed file is counted under its new path; a binary file counts no lines. */
export function parseNumstat(out: string): ChangeSize {
  const tok = out.split('\0');
  const byFile = new Map<string, LineCount>();
  let lines = 0;
  for (let i = 0; i < tok.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(tok[i]);
    if (!m) continue;
    // A rename has an empty path here, followed by the old path and the new one.
    const file = m[3] || tok[(i += 2)];
    if (!file) continue;
    const n: LineCount = { added: Number(m[1]) || 0, deleted: Number(m[2]) || 0 };
    if (m[1] === '-') n.binary = true;
    byFile.set(file, n);
    lines += n.added + n.deleted;
  }
  return { files: byFile.size, lines, byFile };
}

/** The size of everything that differs between `base` and the working tree. Untracked files are not counted. */
export async function changeSize(root: string, base: string): Promise<ChangeSize> {
  return parseNumstat(await git(root, ['diff', '--numstat', '-M', '-z', base], true));
}

/** Paths with uncommitted changes, untracked files included. Takes no git lock and writes nothing. */
export async function uncommitted(root: string): Promise<string[]> {
  const out = await git(root, ['--no-optional-locks', 'status', '--porcelain', '--no-renames', '--untracked-files=all', '-z'], true);
  return out
    .split('\0')
    .filter((t) => t.length > 3)
    .map((t) => t.slice(3))
    .sort();
}

/** A file's content at a commit; empty when it did not exist there. */
export async function showFile(root: string, sha: string, path: string): Promise<string> {
  return git(root, ['show', `${sha}:${path}`], true).catch(() => '');
}
