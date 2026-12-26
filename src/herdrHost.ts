// Terminal identity, readiness and polling belong here. The review only observes agent state.
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { DeliveryUnknown, type AgentBinding, type AgentHost, type AgentSnapshot, type Launch, type Subscription, type Target, type Turn } from './agentHost';
import { Hc, HcError, atShell, isAgent, newHerdrId, type HcTerminal } from './hc';
import { HerdrApp, spaceIdFor } from './herdrApp';
import { CodexResume, codexId } from './codexResume';

const within = (dirs: string[], cwd?: string) => dirs.some((d) => cwd === d || cwd?.startsWith(d + path.sep));
const label = 'decompr.binding';
const stockCodex = (args?: string[]) => args?.length === 2 && args[0] === 'codex' && args[1] === '--no-daemon';
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const missing = (e: unknown) => e instanceof HcError && e.kind === 'not_found';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A kept terminal may come back with another program. Its address alone is insufficient. */
function identity(t: HcTerminal) {
  if (!t.createdMs || !t.pid) return '';
  // A borrowed terminal can be a long-lived shell. Pin its foreground process too.
  const token = t.labels?.[label];
  if (!token && !t.foregroundPid) return '';
  return [t.createdMs, t.pid, token ?? t.foregroundPid].join(':');
}

function matches(a: AgentBinding, t: HcTerminal) {
  return t.address === a.handle && !!a.identity && a.identity === identity(t) &&
    (!a.started || uuid.test(t.labels?.[label] ?? ''));
}

export interface HerdrSettings {
  agents: Record<string, string[]>;
  group: string;
  requireStatus: boolean;
  hcPath?: string;
  appPath?: string;
  codex?: CodexResume;
  setupCodex?: () => Promise<void>;
}

export class HerdrHost implements AgentHost {
  readonly name = 'herdr';

  constructor(
    private settings: () => HerdrSettings,
    private log: (s: string) => void,
    private client = () => new Hc(this.settings().hcPath || 'hc'),
    private desktop = () => new HerdrApp(this.settings().appPath || 'herdr-app'),
  ) {}

  agents() { return Object.keys(this.settings().agents); }

  async discover(dirs: string[]) {
    const hc = this.client();
    return (await hc.ls()).filter(isAgent)
      .sort((a, b) => Number(within(dirs, b.cwd)) - Number(within(dirs, a.cwd)))
      .map((t) => ({
        handle: t.address, cli: t.agent ?? 'agent',
        async resolve(): Promise<Target> {
          const selected = await hc.get(t.address);
          if (!isAgent(selected) || !identity(selected) || atShell(selected)) throw new Error('The selected agent is no longer available.');
          return { handle: selected.address, identity: identity(selected), cli: selected.agent ?? 'agent' };
        },
        description: [t.status, within(dirs, t.cwd) ? 'this repo' : ''].filter(Boolean).join(' · '),
        detail: [t.where, t.cwd].filter(Boolean).join(' — '),
      }));
  }

  private command(cli: string) {
    const args = this.settings().agents[cli];
    if (!Array.isArray(args) || !args.length || args.some((v) => typeof v !== 'string')) {
      throw new Error('Check the selected command in decompr.agents.');
    }
    return args;
  }

  start(options: Launch, first: Turn) {
    const args = this.command(options.cli);
    // Only the stock interactive profile. Never rewrite custom arguments or session selectors.
    if (args.length === 1 && args[0] === 'claude') {
      const id = randomUUID();
      return this.launch(options, [...args, '--session-id', id, first.text], 'claude', id);
    }
    if (stockCodex(args)) {
      try {
        if (this.settings().codex?.shouldCapture()) return this.launch(options, [...args, first.text], 'codex');
      } catch (e) {
        this.log(`Codex resume unavailable. ${message(e)}`);
      }
    }
    return this.launch(options, [...args, first.text]);
  }

  private async launch(o: Launch, argv: string[], conversationProvider?: string, conversationId?: string): Promise<AgentBinding> {
    const hc = this.client();
    const group = this.settings().group.trim();
    const tab = newHerdrId('tb');
    const space = group ? spaceIdFor(group) : ((await this.spaceNear(hc, o.nearDirs)) ?? newHerdrId('sp'));
    const token = randomUUID();
    if (conversationProvider === 'codex' && !conversationId) {
      argv = ['/usr/bin/env', 'DECOMPR_CODEX_BINDING=' + token, ...argv];
    }
    const labels = { 'herdr.space': space, 'herdr.tab': tab, decompr: path.basename(o.root), [label]: token };
    const t = await hc.run({ cwd: o.root, argv, labels });
    if (t.state !== 'live') throw new Error(`The agent in ${t.address} exited during startup. Check its command in Herdr.`);
    if (t.labels?.[label] !== token || !identity(t)) {
      throw new Error(`Cannot verify the new terminal ${t.address}. Check it in Herdr before trying again.`);
    }
    if (group) {
      // Desktop naming is optional. Core owns the connection.
      const problem = await this.desktop().name({ space, spaceName: group, tab, tabName: o.title });
      if (problem) this.log(`herdr-app did not name the agent's space and tab: ${problem}`);
    }
    const binding = {
      integration: this.name, handle: t.address, identity: identity(t), cli: o.cli,
      root: o.root, started: true, conversationProvider, conversationId,
    };
    // A login shell can start successfully even when the configured command doesn't exist.
    // Don't discard a working agent for a replacement that already exited.
    const live = await hc.get(t.address);
    if (live.state !== 'live' || !matches(binding, live)) {
      throw new Error(`The new agent in ${t.address} did not stay running. Check Herdr before trying again.`);
    }
    return binding;
  }

  private async spaceNear(hc: Hc, dirs: string[]) {
    try {
      const near = (await hc.ls()).find((t) => t.state === 'live' && within(dirs, t.cwd));
      return near ? (await hc.get(near.address)).labels?.['herdr.space'] : undefined;
    } catch { return undefined; }
  }

  private inspect(a: AgentBinding, t: HcTerminal): AgentSnapshot {
    if (t.state !== 'live') return { status: 'lost', statusMsg: 'The agent has ended.' };
    if (t.reason || !t.pid) return { status: 'disconnected', statusMsg: 'Herdr is recovering the terminal.' };
    if (!matches(a, t)) return { status: 'lost', statusMsg: 'The original program is no longer in this terminal.' };
    if (atShell(t)) {
      if (Date.now() - (t.createdMs ?? 0) < 20_000) return { where: t.where };
      return { status: 'lost', statusMsg: 'The terminal is at a shell prompt.' };
    }
    return { status: t.status === 'error' ? 'failed' : t.status, statusMsg: t.statusMsg, where: t.where };
  }

  observe(a: AgentBinding, emit: (snapshot: AgentSnapshot) => void): Subscription {
    let timer: NodeJS.Timeout | undefined;
    let closed = false;
    let seq = 0;
    let delay = 4000;
    const refresh = async () => {
      if (closed) return;
      clearTimeout(timer);
      const request = ++seq;
      let next: AgentSnapshot;
      try {
        next = this.inspect(a, await this.client().get(a.handle));
      } catch (e) {
        next = { status: missing(e) ? 'lost' : 'disconnected', statusMsg: message(e) };
      }
      if (closed || request !== seq) return;
      // Check even when the terminal has already disappeared. The hook can beat our first poll.
      const capture = a.started && a.conversationProvider === 'codex' && !a.conversationId
        ? this.settings().codex?.capture(a.identity.split(':')[2], a.handle) : undefined;
      if (capture) next.conversationId = capture.id;
      emit(next);
      if (!closed && capture && a.conversationId === capture.id) {
        try { capture.acknowledge(); } catch (e) { this.log(`Codex receipt cleanup failed. ${message(e)}`); }
      }
      if (closed || request !== seq || next.status === 'lost') return;
      if (next.status !== 'disconnected') delay = 4000;
      timer = setTimeout(refresh, delay);
      delay = Math.min(delay * 2, 32_000);
    };
    return { refresh, dispose() { closed = true; clearTimeout(timer); } };
  }

  async submit(a: AgentBinding, turn: Turn) {
    const hc = this.client();
    const t = await hc.get(a.handle);
    const state = this.inspect(a, t);
    if (state.status === 'lost' || state.status === 'disconnected') throw new Error(state.statusMsg);
    if (atShell(t) || (!t.foreground && !t.status)) throw new Error('No running agent confirmed. Check the terminal in Herdr.');
    if (t.status === 'blocked' || (!t.status && this.settings().requireStatus)) {
      throw new Error('The agent is starting or waiting on a prompt. Check Herdr before sending again.');
    }
    try {
      await hc.send(a.handle, turn.text);
    } catch (e) {
      if (e instanceof HcError && (e.kind === 'blocked' || e.kind === 'not_found')) throw e;
      throw new DeliveryUnknown('Delivery uncertain. Check for a reply or edits before retrying.');
    }
  }

  async show(a: AgentBinding) {
    const t = await this.client().get(a.handle);
    if (!matches(a, t)) throw new Error('The original terminal could not be verified.');
    return this.desktop().show(a.handle);
  }

  canResume(a: AgentBinding) {
    if (!a.started || a.moved || typeof a.conversationId !== 'string') return false;
    if (a.conversationProvider === 'codex') return codexId.test(a.conversationId);
    // Before Codex capture, only plain Claude launches had a saved ID.
    return (a.conversationProvider === 'claude' || a.conversationProvider === undefined) && uuid.test(a.conversationId);
  }

  resumeSetup(a: AgentBinding) {
    const { agents, setupCodex } = this.settings();
    if (!setupCodex || !a.started || a.conversationId || a.moved) return;
    if (a.conversationProvider === 'codex' || (!a.conversationProvider && stockCodex(agents[a.cli]))) {
      return { label: 'Set Up Codex Resume…', run: setupCodex };
    }
  }

  async resume(a: AgentBinding, o: Launch) {
    if (!this.canResume(a) || o.root !== a.root) throw new Error('No verified conversation for this checkout.');
    try {
      const t = await this.client().get(a.handle);
      if (t.state === 'live' && !atShell(t)) throw new Error('Check the previous terminal before resuming. It may still be running.');
    } catch (e) {
      if (!missing(e)) throw e;
    }
    const argv = a.conversationProvider === 'codex' ? ['codex', '--no-daemon', 'resume'] : ['claude', '--resume'];
    return this.launch({ ...o, cli: a.cli }, [...argv, a.conversationId!], a.conversationProvider ?? 'claude', a.conversationId);
  }

  async end(a: AgentBinding) {
    if (!a.started) return;
    const hc = this.client();
    try {
      const t = await hc.get(a.handle);
      if (!matches(a, t)) throw new Error('Cannot verify ownership of this terminal. Check Herdr.');
      await hc.end(a.handle);
    } catch (e) {
      if (!missing(e)) throw e;
    }
  }
}
