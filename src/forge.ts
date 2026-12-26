// GitHub and Azure DevOps over REST. No vscode imports: the caller supplies
// a fetch that already knows how to authenticate.

import type { LineRange } from './anchor';
import type { Remote } from './remote';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface PrInfo {
  id: number;
  title: string;
  description: string;
  url: string;
  /** Branch names without refs/heads/. */
  sourceRef: string;
  targetRef: string;
  headSha: string;
  /** Target commit reported with this PR, for a checkout-free preview. */
  targetSha?: string;
  author?: string;
  /** True when the source branch lives in a fork, so it is not a branch of origin. */
  fork?: boolean;
}

export interface ListedPr extends PrInfo {
  date?: string;
  draft?: boolean;
  reviewers?: string[];
}

export interface ForgeComment {
  id: string;
  author: string;
  body: string;
  ts: number;
}

export interface ForgeThread {
  id: string;
  file?: string;
  range?: LineRange;
  /** Why the thread is not on a line, when it once was. */
  note?: string;
  resolved?: boolean;
  comments: ForgeComment[];
}

export interface Anchor {
  file?: string;
  range?: LineRange;
  /** Length of the last line, which Azure DevOps wants for the end offset. */
  endLineLength?: number;
}

export interface Forge {
  readonly kind: 'github' | 'ado';
  getPr(id: number): Promise<PrInfo>;
  findPrForBranch(branch: string): Promise<PrInfo | undefined>;
  /** Open PRs, most recently active first, up to `limit`. */
  listOpenPrs(limit: number, page?: number): Promise<ListedPr[]>;
  reviewerId(): Promise<string | undefined>;
  listThreads(pr: PrInfo): Promise<ForgeThread[]>;
  createThread(pr: PrInfo, anchor: Anchor, body: string): Promise<void>;
  reply(pr: PrInfo, threadId: string, body: string): Promise<void>;
}

export function createForge(remote: Remote, fetchFn: FetchFn): Forge {
  return remote.kind === 'github' ? new GitHub(remote, fetchFn) : new AzureDevOps(remote, fetchFn);
}

export class ForgeError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function json(res: Response, what: string): Promise<any> {
  const text = await res.text();
  let body: any;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (!res.ok || res.status === 203 || (text && body === undefined)) {
    const detail = body?.message ?? (body?.errors ? JSON.stringify(body.errors) : text.slice(0, 200));
    throw new ForgeError(res.status, `${what} failed (${res.status}): ${detail || res.statusText}`);
  }
  return body;
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

// ---------------------------------------------------------------- GitHub

class GitHub implements Forge {
  readonly kind = 'github' as const;
  private base: string;

  constructor(
    r: Extract<Remote, { kind: 'github' }>,
    private fetchFn: FetchFn,
  ) {
    // Saved reviews predate the host restriction in parseRemote. Never build an API origin from disk.
    if (r.host !== 'github.com') throw new Error('Only github.com is supported for GitHub PRs.');
    this.base = `https://api.github.com/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}`;
    this.owner = r.owner;
  }
  private owner: string;

  private call(path: string, init?: RequestInit) {
    return this.fetchFn(this.base + path, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'decompr',
        ...(init?.headers ?? {}),
      },
    });
  }

  private async all(path: string, what: string): Promise<any[]> {
    const out: any[] = [];
    for (let page = 1; page <= 20; page++) {
      const sep = path.includes('?') ? '&' : '?';
      const items = await json(await this.call(`${path}${sep}per_page=100&page=${page}`), what);
      out.push(...items);
      if (items.length < 100) break;
    }
    return out;
  }

  private toPr(p: any): PrInfo {
    return {
      id: p.number,
      title: p.title ?? '',
      description: p.body ?? '',
      url: p.html_url,
      sourceRef: p.head.ref,
      targetRef: p.base.ref,
      headSha: p.head.sha,
      targetSha: p.base.sha,
      author: p.user?.login,
      fork: !!p.head.repo && !!p.base?.repo && p.head.repo.full_name !== p.base.repo.full_name,
    };
  }

  async reviewerId() {
    const user = await json(await this.fetchFn('https://api.github.com/user'), 'Loading GitHub account');
    return user.id == null ? undefined : String(user.id);
  }

  async listOpenPrs(limit: number, page = 1) {
    const q = `/pulls?state=open&sort=updated&direction=desc&per_page=${Math.min(limit, 100)}&page=${page}`;
    return (await json(await this.call(q), 'Listing open PRs')).map((p: any) => ({
      ...this.toPr(p), date: p.updated_at, draft: p.draft,
      reviewers: (p.requested_reviewers ?? []).map((r: any) => String(r.id)),
    }));
  }

  async getPr(id: number) {
    return this.toPr(await json(await this.call(`/pulls/${id}`), `Loading PR #${id}`));
  }

  async findPrForBranch(branch: string) {
    const q = `/pulls?state=open&head=${encodeURIComponent(`${this.owner}:${branch}`)}`;
    const list = await json(await this.call(q), 'Finding the PR for this branch');
    return list.length ? this.toPr(list[0]) : undefined;
  }

  async listThreads(pr: PrInfo) {
    const [review, issue] = await Promise.all([
      this.all(`/pulls/${pr.id}/comments`, 'Loading PR threads'),
      this.all(`/issues/${pr.id}/comments`, 'Loading PR comments'),
    ]);
    const threads = new Map<number, ForgeThread>();
    const toComment = (c: any): ForgeComment => ({
      id: `fc${c.id}`,
      author: c.user?.login ?? 'unknown',
      body: c.body ?? '',
      ts: Date.parse(c.created_at) || 0,
    });
    for (const c of review) {
      if (c.in_reply_to_id) continue;
      const t: ForgeThread = { id: String(c.id), file: c.path, comments: [toComment(c)] };
      if (c.subject_type === 'file') {
        // file-level comment: no range
      } else if (c.line == null) {
        t.note = 'outdated: the code it was on has changed';
      } else if (c.side === 'LEFT') {
        t.note = `on removed line ${c.line}`;
      } else {
        t.range = [c.start_line ?? c.line, c.line];
      }
      threads.set(c.id, t);
    }
    for (const c of review) {
      if (c.in_reply_to_id) threads.get(c.in_reply_to_id)?.comments.push(toComment(c));
    }
    const out = [...threads.values()];
    for (const c of issue) out.push({ id: `i${c.id}`, comments: [toComment(c)] });
    return out;
  }

  async createThread(pr: PrInfo, a: Anchor, body: string) {
    if (!a.file) {
      await json(await this.call(`/issues/${pr.id}/comments`, post({ body })), 'Posting the comment');
      return;
    }
    const payload: Record<string, unknown> = { body, commit_id: pr.headSha, path: a.file };
    if (a.range) {
      payload.line = a.range[1];
      payload.side = 'RIGHT';
      if (a.range[0] < a.range[1]) {
        payload.start_line = a.range[0];
        payload.start_side = 'RIGHT';
      }
    } else {
      payload.subject_type = 'file';
    }
    await json(await this.call(`/pulls/${pr.id}/comments`, post(payload)), 'Posting the comment');
  }

  async reply(pr: PrInfo, threadId: string, body: string) {
    const path = threadId.startsWith('i')
      ? `/issues/${pr.id}/comments` // PR-level comments have no threads on GitHub
      : `/pulls/${pr.id}/comments/${threadId}/replies`;
    await json(await this.call(path, post({ body })), 'Posting the reply');
  }
}

// ---------------------------------------------------------- Azure DevOps

const API = 'api-version=7.1';

class AzureDevOps implements Forge {
  readonly kind = 'ado' as const;
  private base: string;
  private web: string;
  private org: string;

  constructor(
    r: Extract<Remote, { kind: 'ado' }>,
    private fetchFn: FetchFn,
  ) {
    const e = encodeURIComponent;
    this.org = `https://dev.azure.com/${e(r.org)}`;
    this.base = `https://dev.azure.com/${e(r.org)}/${e(r.project)}/_apis/git/repositories/${e(r.repo)}`;
    this.web = `https://dev.azure.com/${e(r.org)}/${e(r.project)}/_git/${e(r.repo)}`;
  }

  private call(path: string, init?: RequestInit) {
    const sep = path.includes('?') ? '&' : '?';
    return this.fetchFn(`${this.base}${path}${sep}${API}`, {
      ...init,
      headers: { Accept: 'application/json', ...(init?.headers ?? {}) },
    });
  }

  private toPr(p: any): PrInfo {
    const branch = (ref: string) => (ref ?? '').replace(/^refs\/heads\//, '');
    return {
      id: p.pullRequestId,
      title: p.title ?? '',
      description: p.description ?? '',
      url: `${this.web}/pullrequest/${p.pullRequestId}`,
      sourceRef: branch(p.sourceRefName),
      targetRef: branch(p.targetRefName),
      headSha: p.lastMergeSourceCommit?.commitId ?? '',
      targetSha: p.lastMergeTargetCommit?.commitId,
      author: p.createdBy?.displayName,
      fork: !!p.forkSource,
    };
  }

  async reviewerId() {
    const r = await json(await this.fetchFn(`${this.org}/_apis/connectionData?api-version=7.1-preview.1`), 'Loading Azure DevOps account');
    return r.authenticatedUser?.id as string | undefined;
  }

  async listOpenPrs(limit: number, page = 1) {
    const r = await json(await this.call(`/pullrequests?searchCriteria.status=active&$top=${limit}&$skip=${(page - 1) * limit}`), 'Listing open PRs');
    return (r.value ?? []).map((p: any) => ({
      ...this.toPr(p), date: p.creationDate, draft: p.isDraft,
      reviewers: (p.reviewers ?? []).filter((v: any) => !v.vote || v.vote === -5).map((v: any) => v.id),
    }));
  }

  async getPr(id: number) {
    return this.toPr(await json(await this.call(`/pullrequests/${id}`), `Loading PR ${id}`));
  }

  async findPrForBranch(branch: string) {
    const q = `/pullrequests?searchCriteria.status=active&searchCriteria.sourceRefName=${encodeURIComponent(`refs/heads/${branch}`)}`;
    const r = await json(await this.call(q), 'Finding the PR for this branch');
    return r.value?.length ? this.toPr(r.value[0]) : undefined;
  }

  async listThreads(pr: PrInfo) {
    const r = await json(await this.call(`/pullRequests/${pr.id}/threads`), 'Loading PR threads');
    const out: ForgeThread[] = [];
    for (const t of r.value ?? []) {
      if (t.isDeleted) continue;
      const comments: ForgeComment[] = (t.comments ?? [])
        .filter((c: any) => !c.isDeleted && c.commentType !== 'system')
        .map((c: any) => ({
          id: `fc${t.id}-${c.id}`,
          author: c.author?.displayName ?? 'unknown',
          body: c.content ?? '',
          ts: Date.parse(c.publishedDate) || 0,
        }));
      if (!comments.length) continue;
      const ctx = t.threadContext;
      const thread: ForgeThread = {
        id: String(t.id),
        comments,
        resolved: t.status ? !['active', 'pending', 'unknown'].includes(t.status) : false,
      };
      if (ctx?.filePath) {
        thread.file = String(ctx.filePath).replace(/^\/+/, '');
        if (ctx.rightFileStart?.line) {
          thread.range = [ctx.rightFileStart.line, ctx.rightFileEnd?.line ?? ctx.rightFileStart.line];
        } else if (ctx.leftFileStart?.line) {
          thread.note = `on removed line ${ctx.leftFileStart.line}`;
        }
      }
      out.push(thread);
    }
    return out;
  }

  async createThread(pr: PrInfo, a: Anchor, body: string) {
    const payload: Record<string, unknown> = {
      comments: [{ parentCommentId: 0, content: body, commentType: 1 }],
      status: 1, // active
    };
    if (a.file) {
      const ctx: Record<string, unknown> = { filePath: '/' + a.file };
      if (a.range) {
        ctx.rightFileStart = { line: a.range[0], offset: 1 };
        ctx.rightFileEnd = { line: a.range[1], offset: (a.endLineLength ?? 0) + 1 };
      }
      payload.threadContext = ctx;
    }
    await json(await this.call(`/pullRequests/${pr.id}/threads`, post(payload)), 'Posting the comment');
  }

  async reply(pr: PrInfo, threadId: string, body: string) {
    // Azure DevOps replies hang off the thread's first comment, which has id 1.
    const payload = { content: body, parentCommentId: 1, commentType: 1 };
    await json(await this.call(`/pullRequests/${pr.id}/threads/${threadId}/comments`, post(payload)), 'Posting the reply');
  }
}
