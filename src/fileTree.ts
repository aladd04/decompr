// The changed files as folders and files, for a review that has no guide to group them. Pure; no vscode imports.
// The DecomPR list (tree.ts) and the whole guide (panelModel.ts, media/guide.js) both draw this.

/** A folder. A chain of folders that each hold nothing but the next one is a single folder here, as in VS Code's explorer. */
export interface TreeDir {
  /** Its path from the repo root. For a chain, the path of the last folder. */
  dir: string;
  /** What its row says: its name, or the names of the chain, such as `src/app`. */
  name: string;
  children: TreeEntry[];
  /** Every file under it, in the order they are shown. */
  files: string[];
}

export type TreeEntry = TreeDir | { file: string };

export const isDir = (e: TreeEntry): e is TreeDir => 'dir' in e;

/**
 * Groups paths by folder. Nothing is sorted: a folder sits where its first file was, and its files keep their
 * order, so a list that came in path order is shown in path order.
 */
export function fileTree(paths: string[]): TreeEntry[] {
  const top: TreeDir = { dir: '', name: '', children: [], files: [] };
  const dirs = new Map<string, TreeDir>([['', top]]);
  const dirOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/')));
  const folder = (dir: string): TreeDir => {
    let d = dirs.get(dir);
    if (!d) {
      d = { dir, name: dir.slice(dir.lastIndexOf('/') + 1), children: [], files: [] };
      dirs.set(dir, d);
      folder(dirOf(dir)).children.push(d);
    }
    return d;
  };
  for (const p of paths) folder(dirOf(p)).children.push({ file: p });

  const tidy = (d: TreeDir): TreeDir => {
    let last = d;
    let name = d.name;
    while (last.children.length === 1 && isDir(last.children[0])) {
      last = last.children[0];
      name += `/${last.name}`;
    }
    const children = last.children.map((e) => (isDir(e) ? tidy(e) : e));
    return { dir: last.dir, name, children, files: treeFiles(children) };
  };
  return top.children.map((e) => (isDir(e) ? tidy(e) : e));
}

/** The files of a tree, in the order they are shown. */
export function treeFiles(entries: TreeEntry[]): string[] {
  return entries.flatMap((e) => (isDir(e) ? e.files : [e.file]));
}
