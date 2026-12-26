// A name locates a candidate. Git registration and a private marker prove ownership.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { checkReviewTree, git, headSha, uncommitted } from './git';
import { DIR, stageReview, readCurrent, reviewDir, savedReviews, writeJson } from './store';

const real = fs.realpathSync.native;
const common = async (root: string) => real(await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
const fail = (dir: string) => new Error(`Cannot verify the DecomPR worktree at ${dir}. Check its repository, branch and saved review before retrying.`);

export async function worktreePath(main: string, base: string, key: string) {
  const repo = await common(main);
  const id = createHash('sha256').update(JSON.stringify([repo, key])).digest('hex').slice(0, 24);
  const label = path.basename(path.dirname(repo)).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32);
  const kind = key.match(/^pr-\d+|^[a-z]+/)?.[0] ?? 'review';
  return path.join(base, `${label}-${kind}-${id}`);
}

async function registered(main: string) {
  return (await git(main, ['worktree', 'list', '--porcelain', '-z'], true))
    .split('\0\0').filter(row => row.startsWith('worktree ')).map(row => row.split('\0')[0].slice(9));
}

interface Mark { key: string; head: string }

async function markerFile(main: string, dir: string, list: string[]) {
  if (!fs.lstatSync(dir).isDirectory() || !list.includes(real(dir)) || real(dir) === real(main)) throw fail(dir);
  const parent = await common(main);
  const admin = real(await git(dir, ['rev-parse', '--absolute-git-dir']));
  if (path.dirname(admin) !== path.join(parent, 'worktrees') || await common(dir) !== parent ||
      real(await git(dir, ['rev-parse', '--show-toplevel'])) !== real(dir) ||
      real(fs.readFileSync(path.join(admin, 'gitdir'), 'utf8').trimEnd()) !== real(path.join(dir, '.git'))) throw fail(dir);
  return path.join(admin, 'decompr.json');
}

async function owner(main: string, base: string, dir: string, list: string[]) {
  const file = await markerFile(main, dir, list);
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw fail(dir);
  const mark: Mark = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (real(path.dirname(dir)) !== real(base) || path.basename(dir) !== path.basename(await worktreePath(main, base, mark.key))) throw fail(dir);
  return { file, mark };
}

/** Never adopt an arbitrary linked checkout just because it lives under the configured base. */
export async function managedWorktrees(main: string, base: string) {
  if (!fs.existsSync(base)) return [];
  const list = await registered(main);
  const dirs = list.filter(dir => path.dirname(dir) === real(base));
  const owned = await Promise.all(dirs.map(dir => owner(main, base, dir, list).then(() => true, () => false)));
  return dirs.filter((_, i) => owned[i]);
}

async function verify(dir: string, sha: string) {
  if (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']) !== 'HEAD' || await headSha(dir) !== sha) throw fail(dir);
  if ((await uncommitted(dir)).length) throw new Error(`Uncommitted changes in ${dir}. Save your work there before retrying.`);
}

export async function checkManaged(main: string, base: string, dir: string, key?: string) {
  const result = await owner(main, base, dir, await registered(main));
  const { mark } = result;
  if (key && mark.key !== key) throw fail(dir);
  await verify(dir, mark.head);
  const active = readCurrent(dir);
  if (key && active && active !== key && !savedReviews(dir).find(r => r.key === active)?.state.closed) {
    throw new Error(`Another review is active in ${dir}. Pause it before retrying.`);
  }
  return result;
}

export async function worktreeAt(main: string, base: string, key: string, commit: string) {
  const sha = await git(main, ['rev-parse', '--verify', '--end-of-options', commit + '^{commit}']);
  const dir = await worktreePath(main, base, key);
  await checkReviewTree(main, sha);
  let file: string;
  if (fs.lstatSync(dir, { throwIfNoEntry: false })) {
    const prior = await checkManaged(main, base, dir, key);
    if (prior.mark.head === sha) return dir;
    file = prior.file;
    await git(dir, ['checkout', '--no-overwrite-ignore', '--detach', sha]);
  } else {
    fs.mkdirSync(base, { recursive: true });
    await git(main, ['worktree', 'add', '--detach', dir, sha]);
    file = await markerFile(main, dir, await registered(main));
  }
  await verify(dir, sha);
  writeJson(file, { key, head: sha });
  return dir;
}

/** Copy first. Git removes the originals only if the worktree can actually go. */
export async function removeManaged(main: string, base: string, dir: string) {
  await checkManaged(main, base, dir);
  const ignored = await git(dir, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory', '--', '.', ':(exclude)' + DIR]);
  if (ignored) throw new Error(`There are ignored files in ${dir}. Check them before removing this worktree.`);
  const saved = savedReviews(dir);
  const kept = saved.map(r => r.key);
  const local = path.join(dir, DIR);
  if (fs.existsSync(local)) {
    const extra = fs.readdirSync(local).some(n => !['current', '.gitignore', 'reviews'].includes(n));
    const reviews = path.join(local, 'reviews');
    if (extra || (fs.existsSync(reviews) && fs.readdirSync(reviews).some(k => !kept.includes(k)))) {
      throw new Error('Unrecognized review data. Check ' + local + ' before removing this worktree.');
    }
  }
  for (const key of kept) {
    if (fs.existsSync(reviewDir(main, key))) throw new Error('A saved review already exists in the main checkout. Both copies were kept.');
  }
  const copies = new Map<string, ReturnType<typeof stageReview>>();
  try {
    for (const key of kept) {
      copies.set(key, stageReview(dir, main, key));
    }
    await git(main, ['worktree', 'remove', dir]);
  } catch (error) {
    for (const [key, copy] of copies) {
      if (fs.existsSync(path.join(reviewDir(dir, key), 'state.json'))) copy.discard();
      else copy.publish();
    }
    throw error;
  }
  for (const copy of copies.values()) copy.publish();
  return kept;
}
