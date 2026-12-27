import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { CodexResume } from '../src/codexResume';
import { AgentController, type ReviewBinding } from '../src/agentController';
import { AgentRegistry, DeliveryUnknown, type AgentHost, type AgentSnapshot, type Launch, type Turn } from '../src/agentHost';
import { Hc, HcError, type HcTerminal } from '../src/hc';
import { HerdrHost } from '../src/herdrHost';
import { HerdrApp } from '../src/herdrApp';

const launch: Launch = { cli: 'Test', root: '/repo', nearDirs: ['/repo'] };
const request = (intent: Turn['intent']): Turn => ({
  id: 'r1', intent, text: 'synthetic ' + intent, commentId: intent === 'fix' ? 'c1' : undefined,
  scope: { root: launch.root, mergeBase: 'abc', what: 'Branch', agentFile: 'entries', instructionsFile: 'rules' },
});

// No terminal, discovery, focus, polling or provider-specific fields.
function example() {
  let selected = 'example';
  let active = true;
  const calls: string[] = [];
  const events: Array<(value: AgentSnapshot) => void> = [];
  const state: ReviewBinding = {};
  const warnings: string[] = [];
  const host: AgentHost = {
    name: 'example',
    agents: () => ['Test'],
    async start(o, first) {
      calls.push(first.intent);
      return { integration: 'example', handle: 'review', identity: String(calls.length), cli: o.cli, root: o.root, started: true };
    },
    observe(a, emit) {
      events.push(emit);
      return { async refresh() { emit({ status: 'idle' }); }, dispose() { calls.push('release ' + a.identity); } };
    },
    async submit(a, turn) { calls.push(turn.intent); },
    async end(a) { calls.push('end ' + a.identity); },
  };
  const registry = new AgentRegistry(() => selected);
  registry.register('example', () => host);
  const open = () => new AgentController(state, registry, () => active, () => {}, () => {}, (m) => warnings.push(m));
  return { controller: open(), open, host, state, events, calls, registry, warnings,
    switchDefault() { selected = 'missing'; }, leave() { active = false; } };
}

test('a sole integration ignores stale preferences and multiple integrations honor the selection', () => {
  const registry = new AgentRegistry(() => 'other');
  registry.register('example', () => assert.fail('selection must stay lazy'));
  assert.equal(registry.selected(), 'example');
  registry.register('other', () => assert.fail('selection must stay lazy'));
  assert.equal(registry.selected(), 'other');
});

test('a terminal-free integration starts a guide, handles follow-ups and survives a new default', async () => {
  const { controller, calls, events, registry, state, open, switchDefault } = example();
  registry.register('other', () => assert.fail('an existing review must use the original integration'));
  const a = await controller.start('example', launch, request('guide'));
  assert.equal(controller.host?.show, undefined);
  assert.equal(controller.host?.discover, undefined);
  await controller.send(request('ask'));
  events[0]({ status: 'working' });
  assert.equal(controller.snapshot?.status, 'working');
  events[0]({ status: 'done' });
  assert.equal(controller.snapshot?.status, 'done');
  switchDefault();
  controller.dispose();
  const restored = open();
  await restored.refresh();
  assert.equal(restored.host?.name, 'example');
  await assert.rejects(restored.start(registry.selected(), launch, request('start')), /unavailable/);
  assert.equal(state.agent, a);
  await restored.send(request('sections'));
  restored.dispose();
  await registry.end(state.agent);
  assert.deepEqual(calls, ['guide', 'ask', 'release 1', 'sections', 'release 1', 'end 1']);
});

test('uncertain fix delivery survives restart, reconnect never replays it', async () => {
  const { controller, state, host, calls, open, events } = example();
  await controller.start('example', launch, request('start'));
  host.submit = async () => { calls.push('fix'); throw new DeliveryUnknown('lost'); };
  await assert.rejects(controller.send(request('fix')), /lost/);
  assert.equal(state.agent?.pending?.commentId, 'c1');
  assert.ok(!JSON.stringify(state.agent).includes('synthetic'));
  controller.dispose();
  const restored = open();
  await restored.refresh();
  events[1]({ status: 'disconnected' });
  events[1]({ status: 'blocked' });
  assert.equal(restored.snapshot?.status, 'blocked');
  assert.equal(calls.filter((c) => c === 'fix').length, 1);
  restored.detach();
  assert.equal(state.agent, undefined);
  assert.ok(!calls.some((c) => c.startsWith('end')));
});

test('late events, failed replacement and an agent started as the review closes', async () => {
  const { controller, state, events, host, leave, calls } = example();
  await controller.start('example', launch, request('start'));
  const next = await controller.start('example', launch, request('guide'));
  events[0]({ status: 'lost' });
  assert.equal(controller.snapshot?.status, 'idle');
  assert.deepEqual(calls, ['start', 'guide', 'release 1', 'end 1']);
  host.start = async () => { throw new Error('launch failed'); };
  await assert.rejects(controller.start('example', launch, request('start')), /launch failed/);
  assert.equal(state.agent, next);
  host.start = async () => { leave(); return { ...next, identity: 'later' }; };
  await assert.rejects(controller.start('example', launch, request('start')), /no longer current/);
  assert.equal(state.agent, next);
  assert.equal(calls.at(-1), 'end later');
});

test('same-target connect preserves ownership, failed attach rolls back, borrowed agents survive', async () => {
  const { controller, state, host, calls, registry } = example();
  host.discover = async () => [];
  const owned = await controller.start('example', launch, request('start'));
  await controller.connect('example', launch.root, owned, request('start'));
  assert.equal(state.agent?.started, true);
  const target = { ...owned, identity: 'other', handle: 'another' };
  const submit = host.submit;
  host.submit = async () => { throw new Error('blocked'); };
  await assert.rejects(controller.connect('example', launch.root, target, request('start')), /blocked/);
  assert.equal(state.agent, owned);
  assert.ok(!calls.includes('end 1'));
  host.submit = submit;
  await controller.connect('example', launch.root, target, request('start'));
  assert.equal(state.agent?.started, false);
  await registry.end(state.agent);
  assert.deepEqual(calls.filter((c) => c.startsWith('end')), ['end 1']);
});

test('moved reviews and missing integrations never submit or guess another host', async () => {
  const { controller, state, calls } = example();
  const a = await controller.start('example', launch, request('guide'));
  a.moved = true;
  await assert.rejects(controller.send(request('ask')), /checkout/);
  controller.detach();
  state.agent = { ...a, moved: false, integration: 'absent' };
  await controller.refresh();
  assert.equal(controller.snapshot?.status, 'lost');
  await assert.rejects(controller.send(request('ask')), /unavailable/);
  assert.deepEqual(calls, ['guide', 'release 1']);
});

test('only the original send runs while acknowledgment is pending', async () => {
  const { controller, host, calls } = example();
  await controller.start('example', launch, request('guide'));
  let acknowledge!: () => void;
  host.submit = async () => {
    calls.push('submit');
    await new Promise<void>((resolve) => { acknowledge = resolve; });
  };
  const sending = controller.send(request('fix'));
  assert.equal(await controller.readyFor('fix', 'c1'), false);
  const next = controller.readyFor('update');
  acknowledge();
  await sending;
  assert.equal(await next, true);
  assert.deepEqual(calls, ['guide', 'submit']);
});

test('unavailable cleanup reports the owned handle without closing a borrowed connection', async () => {
  const { controller, host, warnings, registry, calls } = example();
  const first = await controller.start('example', launch, request('start'));
  host.end = async () => { calls.push('end'); throw new Error('offline'); };
  await controller.start('example', launch, request('start'));
  await registry.end({ ...first, started: false });
  assert.equal(calls.filter((c) => c === 'end').length, 1);
  assert.match(warnings[0], /review.*still be running.*offline/);
});

class ScriptedCore extends Hc {
  current: HcTerminal = { address: 't1', state: 'live', createdMs: 12, pid: 8, status: 'idle', foreground: 'node' };
  input: string[] = [];
  commands: string[][] = [];
  failure?: HcError;
  async get() {
    if (this.failure) throw this.failure;
    return this.current;
  }
  async run(o: Parameters<Hc['run']>[0]) {
    this.commands.push(o.argv);
    return this.current = { ...this.current, address: 't' + this.commands.length, state: 'live', labels: o.labels };
  }
  async send(_address: string, text: string) { this.input.push(text); }
  async end(address: string) { this.input.push('end ' + address); }
}

async function setup(args = ['claude'], codex?: CodexResume) {
  const core = new ScriptedCore();
  const settings = { group: 'reviews', agents: { Test: args }, requireStatus: true, codex, setupCodex: async () => {} };
  const desktop = new HerdrApp();
  desktop.name = async () => 'window closed';
  const host = new HerdrHost(() => settings, () => {}, () => core, () => desktop);
  const a = await host.start(launch, request('guide'));
  return { host, a, core, settings };
}

test('Herdr refuses startup, blocked, shell, changed identity and stale cleanup', async () => {
  const { core, host, a, settings } = await setup();
  const t = core.current;
  t.status = undefined;
  await assert.rejects(host.submit(a, request('ask')), /starting/);
  settings.requireStatus = false;
  t.status = 'blocked';
  await assert.rejects(host.submit(a, request('ask')), /prompt/);
  t.status = undefined;
  t.foreground = 'zsh';
  await assert.rejects(host.submit(a, request('fix')), /shell/);
  t.foreground = 'node';
  await host.submit(a, request('ask'));
  t.pid = 9;
  await assert.rejects(host.submit(a, request('fix')), /original program/);
  await assert.rejects(host.end(a), /ownership/);
  t.pid = 8;
  t.labels = {};
  await assert.rejects(host.end(a), /ownership/);
  assert.deepEqual(core.input, ['synthetic ask']);
});

test('an attached shell running a different foreground job is no longer the same agent', async () => {
  const { core, host, a } = await setup();
  core.current.labels = {};
  core.current.foregroundPid = 72;
  core.ls = async () => [core.current];
  const selected = await (await host.discover(['/repo']))[0].resolve();
  const attached = { ...a, ...selected, started: false };
  await host.submit(attached, request('ask'));
  core.current.foregroundPid = 73;
  await assert.rejects(host.submit(attached, request('fix')), /original program/);
  assert.deepEqual(core.input, ['synthetic ask']);
});

test('Herdr reconnect checks status only, discards stale probes and distinguishes permanent loss', async () => {
  const { core, host, a } = await setup();
  const states: AgentSnapshot['status'][] = [];
  const monitor = host.observe(a, (s) => states.push(s.status));
  try {
    core.failure = new HcError('offline', 'unavailable');
    await monitor.refresh();
    core.failure = undefined;
    core.current.status = 'blocked';
    await monitor.refresh();
    let finish!: (terminal: HcTerminal) => void;
    const get = core.get.bind(core);
    core.get = () => new Promise((resolve) => { finish = resolve; });
    const delayed = monitor.refresh();
    core.get = get;
    core.failure = new HcError('missing', 'not_found');
    await monitor.refresh();
    finish(core.current);
    await delayed;
    assert.deepEqual(states, ['disconnected', 'blocked', 'lost']);
    assert.deepEqual(core.input, []);
  } finally { monitor.dispose(); }
});

test('Herdr resumes only a known Claude session, with no implicit prompt', async () => {
  const { core, host, a } = await setup();
  assert.ok(a.conversationId);
  assert.deepEqual(core.commands[0], ['claude', '--session-id', a.conversationId, 'synthetic guide']);
  assert.equal(host.canResume({ ...a, started: false }), false);
  await assert.rejects(host.resume(a, launch), /still be running/);
  core.current.state = 'finished';
  const resumed = await host.resume(a, launch);
  assert.equal(resumed.conversationId, a.conversationId);
  assert.deepEqual(core.commands[1], ['claude', '--resume', a.conversationId]);
  for (const argv of [['codex', '--no-daemon'], ['claude', '--model', 'example'], ['custom']]) {
    const custom = await setup(argv);
    assert.equal(custom.host.canResume(custom.a), false);
    assert.deepEqual(custom.core.commands[0], [...argv, 'synthetic guide']);
  }
});

const posix = { skip: process.platform === 'win32' };
function profile(t: import('node:test').TestContext) {
  const home = fs.mkdtempSync(path.join(tmpdir(), "decompr test's "));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return new CodexResume(home);
}

const thread = '01912345-6789-7abc-8123-000000000001';
function hook(codex: CodexResume, token: string, terminal: string, id = thread, source = 'startup') {
  const { hooks } = JSON.parse(fs.readFileSync(codex.file, 'utf8'));
  const command = hooks.SessionStart.at(-1).hooks[0].command;
  // Untagged sessions exit without reading stdin. A pipe can race that exit and raise EPIPE.
  const event = path.join(path.dirname(codex.file), 'session-start.json');
  fs.writeFileSync(event, JSON.stringify({ hook_event_name: 'SessionStart', source, session_id: id, transcript_path: '/never/copy' }));
  const input = fs.openSync(event, 'r');
  try {
    const output = execFileSync('/bin/sh', ['-c', command], {
      env: { ...process.env, HC_TERMINAL_ID: terminal, DECOMPR_CODEX_BINDING: token },
      stdio: [input, 'pipe', 'pipe'],
      encoding: 'utf8',
    });
    assert.equal(output, '');
  } finally {
    fs.closeSync(input);
  }
}

test('Codex setup preserves unrelated hooks, survives repeated installation and can be removed', posix, (t) => {
  const codex = profile(t);
  assert.equal(codex.enabled(), false);
  assert.equal(codex.shouldCapture(), false);
  assert.ok(!fs.existsSync(codex.file));
  const before = { description: 'personal', hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'example' }] }], Stop: [] } };
  fs.writeFileSync(codex.file, JSON.stringify(before));
  codex.configure(true);
  codex.configure(true);
  const config = JSON.parse(fs.readFileSync(codex.file, 'utf8'));
  assert.equal(config.hooks.SessionStart.length, 2);
  assert.deepEqual(config.hooks.SessionStart[0], before.hooks.SessionStart[0]);
  assert.ok(codex.enabled());
  codex.configure(false);
  assert.equal(codex.enabled(), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(codex.file, 'utf8')), before);
  assert.deepEqual(fs.readdirSync(codex.directory), []);
});

test('invalid, linked or altered configuration is left alone and never blocks a normal review', posix, async (t) => {
  const codex = profile(t);
  for (const invalid of ['{', '{"hooks":{"SessionStart":{}}}', 'null']) {
    fs.writeFileSync(codex.file, invalid);
    assert.equal(codex.shouldCapture(), false);
    assert.throws(() => codex.configure(true), /safely edit/);
    assert.equal(fs.readFileSync(codex.file, 'utf8'), invalid);
  }
  const { core, host, a } = await setup(['codex', '--no-daemon'], codex);
  assert.deepEqual(core.commands[0], ['codex', '--no-daemon', 'synthetic guide']);
  assert.ok(host.resumeSetup(a));
  assert.equal(host.canResume(a), false);
  fs.renameSync(codex.file, codex.file + '.user');
  fs.symlinkSync(codex.file + '.user', codex.file);
  assert.throws(() => codex.configure(true), /regular file/);
  fs.unlinkSync(codex.file);
  codex.configure(true);
  const helper = path.join(codex.directory, 'decompr-codex-resume.cjs');
  fs.writeFileSync(helper, 'edited');
  assert.throws(() => codex.configure(true), /changed/);
  assert.equal(fs.readFileSync(helper, 'utf8'), 'edited');
  const altered = await setup(['codex', '--no-daemon'], codex);
  assert.deepEqual(altered.core.commands[0], ['codex', '--no-daemon', 'synthetic guide']);
});

test('the installed hook only records tagged startups and never replaces the original thread', posix, (t) => {
  const codex = profile(t);
  codex.configure(true);
  const token = randomUUID();
  hook(codex, '', 't1');
  hook(codex, token, '');
  hook(codex, token, 't1', thread, 'fork');
  hook(codex, token, 't1', '--last');
  hook(codex, '../ignored', 't1');
  assert.deepEqual(fs.readdirSync(codex.directory), ['decompr-codex-resume.cjs']);
  hook(codex, token, 't1');
  hook(codex, token, 't1', randomUUID());
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(codex.directory, token + '.json'), 'utf8')), { terminal: 't1', id: thread });
  assert.equal(codex.capture(token, 't2'), undefined);
  assert.equal(codex.capture(randomUUID(), 't1'), undefined);
  assert.equal(codex.capture(token, 't1')?.id, thread);
});

test('a failed save leaves the ID available for retry, with no resume while the agent is live', posix, async (t) => {
  const codex = profile(t);
  codex.configure(true);
  const { core, host, a } = await setup(['codex', '--no-daemon'], codex);
  const token = core.current.labels!['decompr.binding'];
  const registry = new AgentRegistry(() => 'herdr');
  registry.register('herdr', () => host);
  let fail = true;
  const warnings: string[] = [];
  const c = new AgentController({ agent: a }, registry, () => true, () => {
    if (fail) throw new Error('read-only');
  }, () => {}, (warning) => warnings.push(warning));
  t.after(() => c.dispose());
  await c.refresh();
  hook(codex, token, a.handle);
  await c.refresh();
  assert.match(warnings[0], /read-only/);
  assert.equal(a.conversationId, undefined);
  assert.equal(codex.capture(token, a.handle)?.id, thread);
  fail = false;
  await c.refresh();
  assert.equal(a.conversationId, thread);
  assert.equal(codex.capture(token, a.handle), undefined);
  assert.equal(c.canResume, false);
  core.failure = new HcError('offline', 'unavailable');
  await c.refresh();
  assert.equal(c.canResume, false);
  assert.deepEqual(core.input, []);
});

test('Herdr captures after reload even on terminal loss, persists before cleanup and resumes the exact Codex ID', posix, async (t) => {
  const codex = profile(t);
  codex.configure(true);
  const { core, host, a, settings } = await setup(['codex', '--no-daemon'], codex);
  const token = core.current.labels!['decompr.binding'];
  assert.deepEqual(core.commands[0], ['/usr/bin/env', 'DECOMPR_CODEX_BINDING=' + token, 'codex', '--no-daemon', 'synthetic guide']);
  assert.ok(!host.canResume(a));
  const registry = new AgentRegistry(() => 'herdr');
  registry.register('herdr', () => host);
  let disk = JSON.stringify({ agent: a });
  let state: ReviewBinding = JSON.parse(disk);
  const open = () => new AgentController(state, registry, () => true, () => { disk = JSON.stringify(state); }, () => {}, () => {});
  let controller = open();
  t.after(() => controller.dispose());
  await controller.refresh();
  controller.dispose();
  hook(codex, token, a.handle);
  core.failure = new HcError('gone', 'not_found');
  controller = open();
  await controller.refresh();
  assert.ok(controller.canResume);
  assert.equal(JSON.parse(disk).agent.conversationId, thread);
  assert.equal(codex.capture(token, a.handle), undefined);
  assert.equal(host.resumeSetup(state.agent!), undefined);
  controller.dispose();
  codex.configure(false);
  state = JSON.parse(disk);
  controller = open();
  await controller.refresh();
  core.failure = undefined;
  await assert.rejects(controller.resume(launch), /running/);
  core.current.state = 'finished';
  await assert.rejects(controller.resume({ ...launch, root: '/other' }), /checkout/);
  settings.agents.Test = ['claude'];
  const resumed = await controller.resume(launch);
  assert.equal(resumed.conversationId, thread);
  assert.deepEqual(core.commands[1], ['codex', '--no-daemon', 'resume', thread]);
  assert.ok(!core.input.length);
  assert.equal(host.canResume({ ...resumed, started: false }), false);
  assert.equal(host.canResume({ ...resumed, moved: true }), false);
  assert.equal(host.canResume({ ...resumed, conversationId: '--last' }), false);
  assert.equal(host.canResume({ ...resumed, conversationProvider: 'unknown' }), false);
  const custom = ['codex', '--no-daemon', '--model', 'other'];
  codex.configure(true);
  const other = await setup(custom, codex);
  assert.deepEqual(other.core.commands[0], [...custom, 'synthetic guide']);
  assert.equal(other.host.resumeSetup(other.a), undefined);
});
