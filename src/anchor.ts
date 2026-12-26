// Keeps a thread on its lines when the code around it changes. Pure; no vscode imports.

export type LineRange = [number, number]; // 1-based, inclusive

const norm = (s: string) => s.trim();

/**
 * Finds where a block of lines now lives in a file.
 * Returns the original range when the text is still there, the nearest other
 * place it appears when it moved, and undefined when it can't be found.
 */
export function relocate(fileLines: string[], range: LineRange, anchorText: string): LineRange | undefined {
  const anchor = anchorText.split('\n').map(norm);
  const n = anchor.length;
  if (n === 0 || fileLines.length < n) return undefined;
  const lines = fileLines.map(norm);

  const matchesAt = (start0: number) => {
    if (start0 < 0 || start0 + n > lines.length) return false;
    for (let i = 0; i < n; i++) if (lines[start0 + i] !== anchor[i]) return false;
    return true;
  };

  const orig0 = range[0] - 1;
  if (matchesAt(orig0)) return [range[0], range[0] + n - 1];

  let best: number | undefined;
  for (let s = 0; s + n <= lines.length; s++) {
    if (!matchesAt(s)) continue;
    if (best === undefined || Math.abs(s - orig0) < Math.abs(best - orig0)) best = s;
  }
  return best === undefined ? undefined : [best + 1, best + n];
}

export interface Located {
  file?: string;
  range?: LineRange;
  /** A navigation hint only. Never use it to anchor a PR post or a fix. */
  previousLine?: number;
  /** Set when the thread could not stay where it was put. */
  note?: string;
}

const fmt = (r: LineRange) => (r[0] === r[1] ? `line ${r[0]}` : `lines ${r[0]}-${r[1]}`);

/**
 * Where to show a thread now: on its lines if they can be followed, else on the
 * file, else on the review as a whole. A thread is never dropped.
 */
export function locate(
  t: { file?: string; range?: LineRange; anchorText?: string },
  readLines: (file: string) => string[] | undefined,
): Located {
  if (!t.file) return {};
  const lines = readLines(t.file);
  if (!lines) {
    return { note: `was on ${t.file}${t.range ? `, ${fmt(t.range)}` : ''} (file is gone)` };
  }
  if (!t.range) return { file: t.file };
  if (t.anchorText === undefined) {
    const end = Math.min(t.range[1], Math.max(lines.length, 1));
    const start = Math.min(t.range[0], end);
    const at: Located = { file: t.file, range: [start, end] };
    // The agent named lines the file does not have: show it, and say so.
    if (t.range[0] > lines.length) at.note = `pointed at ${fmt(t.range)}, past the end of the file`;
    return at;
  }
  const r = relocate(lines, t.range, t.anchorText);
  if (r) return { file: t.file, range: r };
  return { file: t.file, previousLine: t.range[0], note: `was on ${fmt(t.range)} (code changed)` };
}
