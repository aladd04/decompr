// Only committed objects enter a preview. Never use HEAD, the index, working files or FETCH_HEAD.
import type { Forge, PrInfo } from './forge';
import { git, mergeBase, parseNumstat, type ChangedFile, type LineCount } from './git';

export interface PreviewFile extends ChangedFile, LineCount {
  before: string;
  after: string;
  mode?: string;
  submodule: boolean;
}

const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative'];
const commit = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

export async function previewFiles(root: string, kind: Forge['kind'], pr: PrInfo): Promise<PreviewFile[]> {
  const { headSha, targetSha } = pr;
  if (!targetSha || !commit.test(targetSha) || !commit.test(headSha)) {
    throw new Error('The provider has not reported both commits yet. Refresh to try again.');
  }
  const has = (sha: string) =>
    git(root, ['cat-file', '-e', `${sha}^{commit}`]).then(
      () => true,
      () => false,
    );
  const missing: string[] = [];
  if (!(await has(targetSha))) missing.push(`refs/heads/${pr.targetRef}`);
  if (!(await has(headSha))) {
    if (kind === 'ado' && pr.fork) throw new Error('This fork’s commit is not available locally. Open the PR in Azure DevOps.');
    missing.push(kind === 'github' ? `refs/pull/${pr.id}/head` : `refs/heads/${pr.sourceRef}`);
  }
  if (missing.length) {
    for (const ref of missing) await git(root, ['check-ref-format', ref]);
    // Only bring in objects. No remote-tracking updates, tags, submodules or shared fetch result.
    try {
      await git(root, [
        'fetch',
        '--no-write-fetch-head',
        '--no-tags',
        '--no-prune',
        '--no-recurse-submodules',
        '--refmap=',
        'origin',
        ...missing,
      ]);
    } catch {
      throw new Error('Could not fetch the PR commits from origin. Check Git access or open the PR online.');
    }
    if (!(await has(headSha)) || !(await has(targetSha)))
      throw new Error('PR commits changed or are unavailable. Refresh the browser.');
  }
  const base = await mergeBase(root, targetSha, headSha);
  // --raw gives exact blob IDs even for renames. --numstat follows it with the per-file counts.
  const raw = await git(root, [...diff, '--raw', '--no-abbrev', '--numstat', '-z', '-M', base, headSha, '--'], true);
  const tokens = raw.split('\0');
  const files = [];
  let i = 0;
  while (tokens[i]?.startsWith(':')) {
    const [from, to, before, after, change] = tokens[i++].slice(1).split(' ');
    const status = change[0];
    const oldPath = status === 'R' || status === 'C' ? tokens[i++] : undefined;
    const path = tokens[i++];
    const mode = from !== to && status !== 'A' && status !== 'D' ? `${from} → ${to}` : undefined;
    files.push({ path, status, oldPath, before, after, mode, submodule: from === '160000' || to === '160000' });
  }
  const stats = parseNumstat(tokens.slice(i).join('\0')).byFile;
  return files.map((file) => {
    const counts = stats.get(file.path);
    if (!counts) throw new Error('Git returned an incomplete file list. Refresh the PR browser.');
    return { ...file, ...counts };
  });
}

export interface Hunk {
  old: number;
  now: number;
  lines: string[];
}

/** Preserve Git's markers, including the leading space on unchanged lines. */
export function parseHunks(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  for (const line of patch.split(/\r?\n/)) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) hunks.push({ old: Number(header[1]), now: Number(header[2]), lines: [] });
    else if (hunks.length && line) hunks[hunks.length - 1].lines.push(line);
  }
  return hunks;
}

export async function previewDiff(root: string, file: PreviewFile, more: boolean): Promise<{ hunks?: Hunk[]; note?: string }> {
  if (file.submodule) return { note: `Submodule: ${file.before.slice(0, 10)} → ${file.after.slice(0, 10)}` };
  if (file.binary) return { note: 'Binary file. No text preview.' };
  if (file.before === file.after) return { note: 'No text changes.' };
  const large = { note: 'This file is too large to preview. Open the PR online or start a review.' };
  if (file.added + file.deleted > 5000) return large;
  let hunks: Hunk[];
  if (file.status === 'A' || file.status === 'D') {
    const added = file.status === 'A';
    const blob = added ? file.after : file.before;
    if (Number(await git(root, ['cat-file', '-s', blob])) > 512_000) return large;
    const body = await git(root, ['cat-file', 'blob', blob], true);
    if (!body) return { note: 'Empty file.' };
    const lines = body
      .replace(/\n$/, '')
      .split(/\r?\n/)
      .map((s) => (added ? '+' : '-') + s);
    if (!body.endsWith('\n')) lines.push('\\ No newline at end of file');
    hunks = [{ old: 1, now: 1, lines }];
  } else {
    const patch = await git(root, [...diff, more ? '-U30' : '-U3', file.before, file.after, '--'], true);
    if (patch.length > 512_000) return large;
    hunks = parseHunks(patch);
    if (!hunks.length) return { note: 'No text preview available.' };
  }
  return hunks.reduce((n, h) => n + h.lines.length, 0) > 5000 ? large : { hunks };
}
