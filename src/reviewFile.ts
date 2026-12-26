// Parser for the JSON lines file the agent appends to. Pure; no vscode imports.

import type { LineRange } from './anchor';
import { GOAL_STATUSES, KINDS, LEVELS, RECOMMENDATIONS, REPLY_OUTCOMES, STEP_CHANGES } from './reviewTypes';
import type { AgentEntry, Guide, Ref, SectionEntry, TourEntry } from './reviewTypes';

export interface ParseError {
  lineNo: number;
  message: string;
  /** True when the entry is shown anyway, with the bad part left out. */
  kept?: boolean;
}

function normFile(v: unknown, root?: string): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') throw new Error('"file" must be a string');
  let f = v.replace(/\\/g, '/');
  if (root) {
    const r = root.replace(/\\/g, '/').replace(/\/+$/, '');
    if (f === r) return undefined;
    if (f.startsWith(r + '/')) f = f.slice(r.length + 1);
  }
  f = f.replace(/^\.\//, '').replace(/^\/+/, '');
  if (f.split('/').includes('..')) throw new Error('"file" must stay inside the repo');
  return f || undefined;
}

function normLines(v: unknown): LineRange | undefined {
  if (v === undefined || v === null) return undefined;
  const arr = Array.isArray(v) ? v : [v];
  if (arr.length === 0) return undefined;
  if (arr.length > 2 || !arr.every((n) => Number.isInteger(n) && n >= 1)) {
    throw new Error('"lines" must be [start, end] with 1-based whole numbers');
  }
  const a = arr[0] as number;
  const b = (arr.length === 2 ? arr[1] : arr[0]) as number;
  return a <= b ? [a, b] : [b, a];
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function need(o: any, field: string): string {
  const v = text(o[field]);
  if (!v) throw new Error(`"${field}" must be non-empty text`);
  return v;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], field: string): T {
  if (typeof v !== 'string' || !allowed.includes(v as T)) throw new Error(`"${field}" must be one of: ${allowed.join(', ')}`);
  return v as T;
}

/** The longest path pattern a section may carry. */
const MAX_PATTERN = 200;

function list(v: unknown, field: string): any[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Error(`"${field}" must be a list`);
  return v;
}

/** `line` may be a number or [start, end]; a ref keeps the first line. */
function ref(o: any, root?: string): Ref {
  const file = normFile(o.file, root);
  const lines = file ? normLines(o.line ?? o.lines) : undefined;
  return { file, line: lines?.[0] };
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/**
 * Reads every complete line. A bad line is reported and skipped; a last line
 * with no newline yet is treated as still being written.
 */
export function parseReviewFile(src: string, root?: string): { entries: AgentEntry[]; guide: Guide; errors: ParseError[] } {
  const entries: AgentEntry[] = [];
  const errors: ParseError[] = [];
  const sections = new Map<string, SectionEntry>();
  const tours = new Map<string, TourEntry>();
  const guide: Guide = { sections: [], tours: [], lastLine: 0 };
  const lines = src.split('\n');
  const complete = src.endsWith('\n');

  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    const line = raw.trim();
    if (!line) return;
    const isLast = i === lines.length - 1;
    try {
      const o = JSON.parse(line);
      if (typeof o !== 'object' || o === null || Array.isArray(o)) throw new Error('entry must be a JSON object');
      const type = o.type ?? 'finding';

      if (type === 'finding') {
        if (typeof o.body !== 'string' || !o.body.trim()) throw new Error('"body" must be non-empty text');
        if (o.replyTo !== undefined && o.replyTo !== null && typeof o.replyTo !== 'string') {
          throw new Error('"replyTo" must be a thread id string');
        }
        const file = normFile(o.file, root);
        const entry: AgentEntry = {
          id: `a${lineNo}`,
          lineNo,
          file,
          lines: file ? normLines(o.lines) : undefined,
          body: o.body,
          replyTo: o.replyTo || undefined,
          fix: text(o.fix),
        };
        // Warn about an invalid optional value and keep the rest of the finding.
        for (const [field, allowed] of [
          ['kind', KINDS],
          ['recommendation', RECOMMENDATIONS],
          ['status', REPLY_OUTCOMES],
        ] as const) {
          if (o[field] === undefined || o[field] === null) continue;
          if ((allowed as readonly string[]).includes(o[field])) (entry as any)[field] = o[field];
          else errors.push({ lineNo, kept: true, message: `"${field}" must be one of: ${allowed.join(', ')} (shown without it)` });
        }
        entries.push(entry);
        return;
      }

      if (type === 'section') {
        const title = need(o, 'title');
        const s: SectionEntry = {
          lineNo,
          id: text(o.id) ?? slug(title),
          title,
          level: oneOf(o.level, LEVELS, 'level'),
          reason: text(o.reason) ?? '',
          files: list(o.files, 'files').map((f) => {
            const path = normFile(typeof f === 'string' ? f : f?.path, root);
            if (!path) throw new Error('every entry of "files" needs a "path"');
            return { path, note: typeof f === 'string' ? undefined : text(f.note) };
          }),
        };
        const match = list(o.match, 'match').map((m) => {
          const glob = text(m);
          if (!glob || glob.length > MAX_PATTERN) throw new Error(`every entry of "match" is a path pattern of at most ${MAX_PATTERN} characters`);
          return glob.replace(/^\.?\//, '');
        });
        if (match.length) s.match = match;
        sections.set(s.id, s);
      } else if (type === 'summary') {
        guide.summary = {
          lineNo,
          title: text(o.title),
          summary: need(o, 'summary'),
          checklist: list(o.checklist, 'checklist').map((b) =>
            typeof b === 'string' ? { text: b } : { ...ref(b, root), text: need(b, 'text') },
          ),
          untested: list(o.untested, 'untested').map((g) => String(g)),
        };
      } else if (type === 'tour') {
        const title = need(o, 'title');
        const steps = list(o.steps, 'steps').map((s) => ({
          ...ref(s, root),
          label: text(s.label),
          name: need(s, 'name'),
          note: text(s.note),
          status: s.status === undefined ? undefined : oneOf(s.status, STEP_CHANGES, 'status'),
        }));
        if (!steps.length) throw new Error('"steps" must have at least one step');
        const t: TourEntry = { lineNo, id: text(o.id) ?? slug(title), title, start: text(o.start), steps };
        tours.set(t.id, t);
      } else if (type === 'goals') {
        guide.goals = {
          lineNo,
          against: text(o.against) ?? '',
          items: list(o.items, 'items').map((it) => ({
            ...ref(it, root),
            text: need(it, 'text'),
            status: oneOf(it.status, GOAL_STATUSES, 'status'),
            note: text(it.note),
          })),
        };
      } else {
        throw new Error(`unknown "type": ${JSON.stringify(type)}`);
      }
      guide.lastLine = lineNo;
    } catch (e) {
      if (isLast && !complete) return; // still being written
      errors.push({ lineNo, message: e instanceof Error ? e.message : String(e) });
    }
  });

  // A file belongs to the last section that lists it.
  const owner = new Map<string, string>();
  for (const s of sections.values()) for (const f of s.files) owner.set(f.path, s.id);
  for (const s of sections.values()) {
    const files = s.files.filter((f, i) => owner.get(f.path) === s.id && s.files.findIndex((x) => x.path === f.path) === i);
    // Rewriting a section with no files and no patterns is how the agent takes it back.
    if (files.length || s.match) guide.sections.push({ ...s, files });
  }
  guide.tours = [...tours.values()];
  return { entries, guide, errors };
}
