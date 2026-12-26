import { ForgeError, type Anchor, type Forge } from './forge';
import type { Remote } from './remote';

/** Everything that affects a public write, captured again after the user decides. */
export interface Post {
  remote: Remote;
  id: number;
  body: string;
  anchor: Anchor;
  thread?: string;
  note?: string;
  checkout: string;
  reviewed: string;
  fileHash?: string;
  dirty?: boolean;
}

export type ConfirmPost = (title: string, body: string, warning?: string) => Promise<boolean>;

function location({ file, range }: Anchor) {
  if (!file) return 'PR-level comment';
  return file + (range ? ':' + (range[0] === range[1] ? range[0] : range.join('-')) : ' (whole file)');
}

function destination(p: Post) {
  if (!p.thread) return location(p.anchor);
  if (p.remote.kind === 'github' && p.thread.startsWith('i')) return 'new PR-level comment (GitHub has no threaded replies here)';
  return 'reply to thread ' + p.thread + (p.anchor.file ? ' on ' + location(p.anchor) : '');
}

const changed = () => new Error('The review, text or destination changed. Check the draft and try again.');

/** A rejected line or file may be submitted elsewhere only with a new preview and decision. */
export async function confirmAndPost(forge: Forge, read: () => Promise<Post | undefined>, confirm: ConfirmPost): Promise<boolean> {
  const original = await read();
  if (!original || !original.body.trim() || original.remote.kind !== forge.kind) throw changed();
  const { remote, id, thread, checkout, reviewed } = original;
  const repo = remote.kind === 'ado' ? `Azure DevOps ${remote.org}/${remote.project}/${remote.repo}` : `GitHub ${remote.owner}/${remote.repo}`;
  const pr = await forge.getPr(id);
  if (pr.id !== id || !pr.headSha) throw changed();
  const before = JSON.stringify(original);
  const verify = async () => {
    const latest = await forge.getPr(id);
    if (latest.id !== id || latest.headSha !== pr.headSha || latest.targetRef !== pr.targetRef ||
        latest.sourceRef !== pr.sourceRef || latest.targetSha !== pr.targetSha) throw changed();
    if (thread && !(await forge.listThreads(latest)).some(t => t.id === thread)) throw changed();
    if (JSON.stringify(await read()) !== before) throw changed();
  };
  const send = async (post: Post, warning?: string): Promise<boolean> => {
    if (!await confirm(`${repo} · PR #${id} · ${destination(post)}`, post.body, warning)) return false;
    await verify();
    try {
      if (thread) await forge.reply(pr, thread, post.body);
      else await forge.createThread(pr, post.anchor, post.body);
      return true;
    } catch (e) {
      if (e instanceof ForgeError && e.status >= 400 && e.status < 500 && e.status !== 408) {
        if (!thread && post.anchor.file && [400, 422].includes(e.status)) {
          const body = '`' + location(post.anchor) + '`\n\n' + post.body;
          return send({ ...post, anchor: {}, body }, 'The provider rejected that location. Post this text on the whole PR instead?');
        }
        throw e;
      }
      throw new Error('Delivery uncertain. Check the PR before retrying. ' + (e instanceof Error ? e.message : String(e)));
    }
  };
  const stale = original.anchor.file && (checkout !== pr.headSha || reviewed !== pr.headSha || original.dirty);
  return send(original, [original.note, stale && 'Local files or the reviewed commit differ from the latest PR. Check the location.'].filter(Boolean).join('\n'));
}
