// The integration boundary. Only the adapter interprets a handle or its identity.
import type { Scope } from './agentText';

export interface AgentBinding {
  integration: string;
  cli: string;
  root: string;
  handle: string;
  identity: string;
  started: boolean;
  /** Identifies the saved conversation format independently of a renamed CLI profile. */
  conversationProvider?: string;
  conversationId?: string;
  moved?: boolean;
  pending?: { id: string; intent: Turn['intent']; commentId?: string; since: number };
}

export interface Turn {
  id: string;
  intent: 'start' | 'guide' | 'update' | 'sections' | 'ask' | 'fix';
  scope: Scope;
  text: string;
  commentId?: string;
}

export interface AgentSnapshot {
  /** An exact ID may become available only after the first turn starts. */
  conversationId?: string;
  /** No state yet means startup. A completed turn leaves the conversation open. */
  status?: 'working' | 'blocked' | 'idle' | 'done' | 'failed' | 'disconnected' | 'lost';
  statusMsg?: string;
  where?: string;
}

export interface Target {
  handle: string;
  identity: string;
  cli: string;
}

export interface AgentChoice {
  handle: string;
  cli: string;
  description?: string;
  detail?: string;
  resolve(): Promise<Target>;
}

export interface Launch {
  cli: string;
  root: string;
  title?: string;
  nearDirs: string[];
}

export interface Subscription {
  refresh(): Promise<void>;
  dispose(): void;
}

export interface AgentHost {
  readonly name: string;
  agents(): string[];
  start(options: Launch, first: Turn): Promise<AgentBinding>;
  /** Restoring observation never submits a turn. */
  observe(binding: AgentBinding, emit: (snapshot: AgentSnapshot) => void): Subscription;
  /** Resolves at acceptance. Completion comes separately through observation and review entries. */
  submit(binding: AgentBinding, turn: Turn): Promise<void>;
  end(binding: AgentBinding): Promise<void>;
  discover?(dirs: string[]): Promise<AgentChoice[]>;
  show?(binding: AgentBinding): Promise<string | undefined>;
  canResume?(binding: AgentBinding): boolean;
  resumeSetup?(binding: AgentBinding): { label: string; run(): Promise<void> } | undefined;
  resume?(binding: AgentBinding, options: Launch): Promise<AgentBinding>;
}

export class AgentRegistry {
  private factories = new Map<string, () => AgentHost>();
  private instances = new Map<string, AgentHost>();

  constructor(private preference: () => string) {}

  get ids(): string[] { return [...this.factories.keys()]; }

  selected(): string {
    // A preference left by a different build must not disable the sole integration.
    return this.factories.size === 1 ? this.ids[0] : this.preference();
  }

  register(id: string, create: () => AgentHost): void {
    this.factories.set(id, create);
  }

  get(id: string): AgentHost | undefined {
    if (!this.instances.has(id)) {
      const create = this.factories.get(id);
      if (create) this.instances.set(id, create());
    }
    return this.instances.get(id);
  }

  require(id: string): AgentHost {
    const host = this.get(id);
    if (!host) throw new Error(`Integration "${id}" is unavailable. Use Recover Agent to replace the agent.`);
    return host;
  }

  async end(binding?: AgentBinding): Promise<void> {
    if (binding?.started) await this.require(binding.integration).end(binding);
  }
}

/** The provider might have accepted a request even though the transport didn't acknowledge it. */
export class DeliveryUnknown extends Error {}
