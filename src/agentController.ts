import { AgentRegistry, DeliveryUnknown, type AgentBinding, type AgentSnapshot, type Launch, type Subscription, type Target, type Turn } from './agentHost';

export interface ReviewBinding {
  agent?: AgentBinding;
}

export function sameAgent(a?: AgentBinding, b?: AgentBinding): boolean {
  return a === b || !!(a && b && a.integration === b.integration && a.handle === b.handle && a.identity === b.identity);
}

/** One live subscription per review. The state holds only what survives a window reload. */
export class AgentController {
  snapshot?: AgentSnapshot;
  private watcher?: Subscription;
  private disposed = false;
  private busy = false;
  private delivery?: Promise<void>;
  private generation = 0;

  constructor(
    private state: ReviewBinding,
    readonly registry: AgentRegistry,
    private current: () => boolean,
    private save: () => void,
    private changed: (before?: AgentSnapshot) => void,
    private warn: (message: string) => void,
  ) {}

  get host() {
    const a = this.state.agent;
    return this.registry.get(a ? a.integration : this.registry.selected());
  }

  private check() {
    if (this.disposed || !this.current()) throw new Error('This review is no longer current. Reopen it to continue.');
  }

  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    this.check();
    if (this.busy) throw new Error('Another agent action is in progress. Try again in a moment.');
    this.busy = true;
    try { return await fn(); } finally { this.busy = false; }
  }

  private release() {
    ++this.generation;
    this.watcher?.dispose();
    this.watcher = undefined;
    this.snapshot = undefined;
  }

  dispose() {
    this.disposed = true;
    this.release();
  }

  async refresh() {
    const a = this.state.agent;
    if (!a || a.moved || this.disposed) return;
    if (!this.watcher) {
      const generation = this.generation;
      const emit = (next: AgentSnapshot) => {
        if (this.disposed || generation !== this.generation || a !== this.state.agent || !this.current()) return;
        if (a.started && !a.conversationId && next.conversationId) {
          a.conversationId = next.conversationId;
          try {
            this.save();
          } catch (e) {
            delete a.conversationId;
            this.warn(`Could not save the conversation ID. ${message(e)}`);
          }
        }
        const before = this.snapshot;
        this.snapshot = next;
        this.changed(before);
      };
      const host = this.host;
      if (!host) return emit({ status: 'lost', statusMsg: 'Integration unavailable. Replace or detach the agent.' });
      this.watcher = host.observe(a, emit);
    }
    await this.watcher.refresh();
  }

  private async end(a?: AgentBinding) {
    try {
      await this.registry.end(a);
    } catch (e) {
      this.warn(`Could not end ${a?.handle}. It may still be running. ${message(e)}`);
    }
  }

  /** Commit the new binding before retiring anything. Never close an attached target. */
  private async install(next: AgentBinding) {
    const previous = this.state.agent;
    try {
      this.check();
      // A replacement cannot establish whether a previous request was delivered.
      if (previous?.pending) next.pending = previous.pending;
      this.state.agent = next;
      this.save();
    } catch (e) {
      this.state.agent = previous;
      if (!sameAgent(previous, next)) await this.end(next);
      throw e;
    }
    this.release();
    this.changed();
    if (!sameAgent(previous, next)) await this.end(previous);
    await this.refresh();
    return next;
  }

  start(id: string, options: Launch, first: Turn) {
    return this.exclusive(async () => this.install(await this.registry.require(id).start(options, first)));
  }

  connect(id: string, root: string, target: Target, first: Turn) {
    return this.exclusive(async () => {
      const host = this.registry.require(id);
      if (!host.discover) throw new Error('This integration cannot connect to a running agent.');
      const { handle, identity, cli } = target;
      const candidate = { integration: id, handle, identity, cli, root, started: false };
      const previous = this.state.agent;
      const same = sameAgent(previous, candidate);
      if (same && previous?.moved) throw new Error('Choose another agent. This one has the old review path.');
      const next = same ? previous! : candidate;
      await host.submit(next, first);
      return this.install(next);
    });
  }

  get canResume() {
    const a = this.state.agent;
    return !!(a && !a.moved && this.snapshot?.status === 'lost' && this.host?.resume && this.host.canResume?.(a));
  }

  resume(options: Launch) {
    return this.exclusive(async () => {
      if (!this.canResume) throw new Error('This conversation cannot be resumed. Connect or start fresh.');
      return this.install(await this.host!.resume!(this.state.agent!, options));
    });
  }

  detach() {
    if (this.busy) throw new Error('Wait for the current agent action to finish.');
    this.check();
    this.release();
    delete this.state.agent;
    this.save();
    this.changed();
  }

  /** A reply may arrive before the transport acknowledges the send. Wait only for that acknowledgment. */
  async readyFor(intent: Turn['intent'], commentId?: string) {
    if (!this.delivery) return true;
    const pending = this.state.agent?.pending;
    if (pending?.intent === intent && pending.commentId === commentId) return false;
    try { await this.delivery; } catch { return false; }
    return true;
  }

  async send(turn: Turn) {
    if (this.delivery) throw new Error('A request is already being sent.');
    this.delivery = this.exclusive(async () => {
      const a = this.state.agent;
      if (!a || a.moved || a.root !== turn.scope.root) throw new Error('Replace the agent before sending from this checkout.');
      const host = this.registry.require(a.integration);
      const previous = a.pending;
      a.pending = { id: turn.id, intent: turn.intent, commentId: turn.commentId, since: Date.now() };
      this.save();
      try {
        await host.submit(a, turn);
        this.check();
        delete a.pending;
        this.save();
      } catch (e) {
        if (!(e instanceof DeliveryUnknown)) a.pending = previous;
        if (!this.disposed && this.current()) {
          this.save();
          void this.refresh();
        }
        throw e;
      }
    });
    try {
      await this.delivery;
    } finally {
      this.delivery = undefined;
    }
  }
}

function message(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
