// Turns the agent's guide into what the review list shows. Pure; no vscode imports.

import type { ChangedFile } from './git';
import type { Guide, Level, TourStep } from './reviewTypes';

export interface GuideFile {
  path: string;
  note?: string;
  /** Undefined for a file the guide names that is not part of the change (code the change affects). */
  change?: ChangedFile;
}

export interface GuideSection {
  id: string;
  title: string;
  level: Level;
  reason: string;
  files: GuideFile[];
}

/**
 * True when `path` fits the pattern. `*` stays within one folder, `**` crosses
 * folders, `?` is one character, and a pattern with no `/` is compared with the
 * file name alone. Patterns come from the agent, so this never backtracks more
 * than pattern length times path length.
 */
export function matchesPattern(pattern: string, path: string): boolean {
  const s = pattern.includes('/') ? path : path.slice(path.lastIndexOf('/') + 1);
  const p = pattern;
  const memo = new Map<number, boolean>();
  const go = (pi: number, si: number): boolean => {
    const key = pi * (s.length + 1) + si;
    const known = memo.get(key);
    if (known !== undefined) return known;
    let r = false;
    if (pi === p.length) {
      r = si === s.length;
    } else if (p[pi] === '*' && p[pi + 1] === '*') {
      if (p[pi + 2] === '/') {
        // "**/" is no folder at all, or any number of them.
        r = go(pi + 3, si);
        for (let i = si; !r && i < s.length; i++) if (s[i] === '/') r = go(pi + 3, i + 1);
      } else {
        for (let i = si; !r && i <= s.length; i++) r = go(pi + 2, i);
      }
    } else if (p[pi] === '*') {
      r = go(pi + 1, si);
      for (let i = si; !r && i < s.length && s[i] !== '/'; i++) r = go(pi + 1, i + 1);
    } else if (si < s.length && (p[pi] === '?' ? s[si] !== '/' : p[pi] === s[si])) {
      r = go(pi + 1, si + 1);
    }
    memo.set(key, r);
    return r;
  };
  return go(0, 0);
}

/**
 * The guide's sections in the agent's reading order, each file matched to its
 * change. A changed file no section lists goes to the first section with a
 * pattern that fits it. `rest` is every changed file left after that, so a
 * guide that is still being written, or that missed a file, never hides one.
 */
export function layout(guide: Guide, changed: ChangedFile[]): { sections: GuideSection[]; rest: ChangedFile[] } {
  const byPath = new Map(changed.map((f) => [f.path, f]));
  const placed = new Set<string>();
  const sections: GuideSection[] = guide.sections.map((s) => ({
    id: s.id,
    title: s.title,
    level: s.level,
    reason: s.reason,
    files: s.files.map((f) => {
      placed.add(f.path);
      return { path: f.path, note: f.note, change: byPath.get(f.path) };
    }),
  }));
  const patterned = guide.sections.map((s, i) => ({ match: s.match ?? [], files: sections[i].files })).filter((x) => x.match.length);
  if (patterned.length) {
    for (const f of changed) {
      if (placed.has(f.path)) continue;
      const home = patterned.find((x) => x.match.some((m) => matchesPattern(m, f.path)));
      if (!home) continue;
      home.files.push({ path: f.path, change: f });
      placed.add(f.path);
    }
  }
  // A section whose patterns fit nothing has nothing to show.
  return { sections: sections.filter((s) => s.files.length), rest: changed.filter((f) => !placed.has(f.path)) };
}

/** The id of the group that holds the changed files no section mentions. */
export const REST_ID = '(rest)';
/** That group's title. With no guide at all it is simply every changed file. */
export const restTitle = (hasSections: boolean) => (hasSections ? 'Not in the guide' : 'Changed files');

/** The last word of a step's name: `send` for `InvoiceService.send`, `invoices` for `POST /invoices`. */
export function lastWord(name: string): string | undefined {
  return name.match(/[\w$]+(?=[^\w$]*$)/)?.[0];
}

/**
 * Where a tour step is in its file now: its own line when the name is on it,
 * otherwise the nearest line that has the name. `found` is false when the file
 * does not contain the name at all, so the step may be wrong.
 */
export function placeStep(step: TourStep, lines: string[] | undefined): { line?: number; found: boolean } {
  const word = lastWord(step.name);
  if (!lines || !word) return { line: step.line, found: false };
  const has = (n: number) => n >= 1 && n <= lines.length && lines[n - 1].includes(word);
  if (step.line && has(step.line)) return { line: step.line, found: true };
  const want = step.line ?? 1;
  let best: number | undefined;
  for (let n = 1; n <= lines.length; n++) {
    if (has(n) && (best === undefined || Math.abs(n - want) < Math.abs(best - want))) best = n;
  }
  if (best !== undefined) return { line: best, found: true };
  return { line: step.line ? Math.min(step.line, Math.max(lines.length, 1)) : undefined, found: false };
}

export const LEVEL_LABEL: Record<Level, string> = { focus: 'focus', glance: 'glance', skip: 'skip' };
