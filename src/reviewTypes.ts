// Normalized review data and the values shared by the parser and agent prompts.

import type { LineRange } from './anchor';

/** What a finding is about. `question` is for the change's author; `note` is anything else. */
export const KINDS = ['risk', 'missing', 'question', 'behavior', 'contract', 'affected', 'decision', 'note'] as const;
export type FindingKind = (typeof KINDS)[number];

/** The next step the agent suggests for an open finding. */
export const RECOMMENDATIONS = ['info', 'verify', 'block'] as const;
export type Recommendation = (typeof RECOMMENDATIONS)[number];

/** How closely a section needs reading. */
export const LEVELS = ['focus', 'glance', 'skip'] as const;
export type Level = (typeof LEVELS)[number];

/** What the agent did about a comment it was asked to act on. */
export const REPLY_OUTCOMES = ['fixed', 'replied', 'declined', 'acknowledged'] as const;
export type ReplyOutcome = (typeof REPLY_OUTCOMES)[number];

/** Whether the change wrote a tour step's code, altered it, or left it as it was. */
export const STEP_CHANGES = ['added', 'modified', 'untouched'] as const;
export type StepChange = (typeof STEP_CHANGES)[number];

/** How the change stands against one thing it set out to do. `unasked` is a change nobody called for. */
export const GOAL_STATUSES = ['met', 'partly', 'unmet', 'unasked'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

/** A finding or an answer: one draft comment in the editor. */
export interface AgentEntry {
  /** Stable id: "a" + the 1-based line number of the entry in the file. */
  id: string;
  lineNo: number;
  file?: string;
  lines?: LineRange;
  body: string;
  replyTo?: string;
  kind?: FindingKind;
  recommendation?: Recommendation;
  /** What the agent would change, for a risk or something missing. */
  fix?: string;
  /** On a reply: what the agent did about the comment. */
  status?: ReplyOutcome;
}

/** A place in the code that a guide entry points at. */
export interface Ref {
  file?: string;
  line?: number;
}

export interface SectionEntry {
  lineNo: number;
  id: string;
  title: string;
  level: Level;
  /** One line: why this level. */
  reason: string;
  files: { path: string; note?: string }[];
  /** Path patterns for changed files that belong here without being listed, such as tests or generated code. */
  match?: string[];
}

export interface SummaryEntry {
  lineNo: number;
  title?: string;
  summary: string;
  /** Things somebody has to do for the change to merge safely. */
  checklist: (Ref & { text: string })[];
  /** What the tests do not exercise. */
  untested: string[];
}

export interface TourStep extends Ref {
  /** The layer, in free text: "UI", "Controller", "Service", "DB"... */
  label?: string;
  /** A function, endpoint, table or component, spelled as the file spells it. */
  name: string;
  note?: string;
  status?: StepChange;
}

/** One path through the change, in the order the code runs. */
export interface TourEntry {
  lineNo: number;
  id: string;
  title: string;
  start?: string;
  steps: TourStep[];
}

/** The change compared with what it set out to do. */
export interface GoalsEntry {
  lineNo: number;
  /** Where the goals came from, such as the PR description. */
  against: string;
  items: (Ref & { text: string; status: GoalStatus; note?: string })[];
}

/** The agent's map of the change. Later entries replace earlier ones with the same id. */
export interface Guide {
  summary?: SummaryEntry;
  sections: SectionEntry[];
  tours: TourEntry[];
  goals?: GoalsEntry;
  /** Line of the newest guide entry, 0 when there is none. */
  lastLine: number;
}
