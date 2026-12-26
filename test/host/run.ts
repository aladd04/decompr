// End-to-end check inside a real VS Code extension host, against a real
// herdr-core terminal running a stand-in agent (test/host/fake-agent.js).
// Started by test/host/run.sh; not part of `npm test`.

import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Session } from '../../src/session';
import { AgentRegistry } from '../../src/agentHost';
import { parseRemote } from '../../src/remote';
import type { Auth } from '../../src/auth';
import { keyFor, newState, prIdentity } from '../../src/model';
import { Hc } from '../../src/hc';
import { spaceIdFor } from '../../src/herdrApp';
import type { Api } from '../../src/extension';
import type { Forge, PrInfo } from '../../src/forge';
import type { Shown } from '../../src/guidePanel';
import { removeWorktree, startReview, vscodeUi, type PickOptions, type StartDeps, type Ui } from '../../src/startReview';
import type { RComment } from '../../src/threads';

const HC = process.env.DECOMPR_HC ?? 'hc';
const hc = (...args: string[]) => {
  const env = { ...process.env };
  delete env.HC_TERMINAL_ID;
  delete env.HC_SCOPE;
  return execFileSync(HC, args, { encoding: 'utf8', env });
};

async function until<T>(what: string, fn: () => T | undefined | false, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

export async function run(): Promise<void> {
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const resultFile = path.join(path.dirname(root), 'host-result.txt');
  const steps: string[] = [];
  const ok = (s: string) => {
    steps.push(`ok   ${s}`);
    fs.writeFileSync(resultFile, steps.join('\n') + '\n');
  };
  let terminal: string | undefined;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../package.json'), 'utf8'));
    const ext = vscode.extensions.getExtension(`${manifest.publisher}.${manifest.name}`);
    assert.ok(ext, 'extension is installed in the host');
    const api = (await ext.activate()) as Api;
    const s = await until('the saved review to open on startup', () => api.session());
    const tv = api.threads;
    const vsThread = (id: string) => (tv as any).threads.get(id) as vscode.CommentThread | undefined;
    const file = (p: string) => path.join(root, p);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
    /** The key of the review that is current in a checkout, and a saved review's state: the current one, or the one named. */
    const currentIn = (dir: string) => fs.readFileSync(path.join(dir, '.decompr', 'current'), 'utf8').trim();
    const reviewIn = (dir: string, key = currentIn(dir)) => path.join(dir, '.decompr', 'reviews', key);
    const savedIn = (dir: string, key?: string) => JSON.parse(fs.readFileSync(path.join(reviewIn(dir, key), 'state.json'), 'utf8'));
    const keysIn = (dir: string) => (fs.existsSync(path.join(dir, '.decompr', 'reviews')) ? fs.readdirSync(path.join(dir, '.decompr', 'reviews')).sort() : []);
    /** The commit a review's pin holds, or '' when it has none. */
    const pinOf = (key: string) => git('for-each-ref', '--format=%(objectname)', `refs/decompr/${key}`).trim();
    ok('extension activated from .decompr/current and opened the review');

    // VS Code reads the Settings picker from the static manifest before activation.
    const ids = s['integrations'].ids;
    const picker = manifest.contributes.configuration.properties['decompr.integration'];
    assert.deepEqual(picker.enum, ids);
    assert.equal(picker.included !== false, ids.length > 1);
    assert.equal(vscode.workspace.getConfiguration('decompr').inspect('integration')?.defaultValue,
      ids.length > 1 ? picker.default : undefined);
    ok('Settings offers the integration picker only when multiple integrations are registered');

    const initialKey = keyFor(['branch', 'feature', 'refs/heads/main']);
    assert.deepEqual(fs.readdirSync(file('.decompr')).sort(), ['.gitignore', 'current', 'reviews']);
    assert.deepEqual([currentIn(root), keysIn(root)], [initialKey, [initialKey]]);
    assert.deepEqual([s.key, s.dir, s.agentFile], [initialKey, reviewIn(root), path.join(reviewIn(root), 'agent.jsonl')]);
    assert.equal(savedIn(root).key, initialKey);
    // Its commit is pinned by a local ref, so git keeps it when the branch is deleted.
    await until('the review’s commit to be pinned', () => pinOf(initialKey) === git('rev-parse', 'HEAD').trim());
    assert.equal(savedIn(root).head, git('rev-parse', 'HEAD').trim());
    assert.equal(git('for-each-ref', 'refs/decompr').trim().split('\n').length, 1);
    ok('the current review reopens from its own directory and its commit is pinned');

    // Changed files and the diff's base side.
    await until('changed files', () => s.changed.length > 0);
    assert.deepEqual(
      s.changed.map((f) => `${f.status} ${f.path}`),
      ['M a.ts', 'A b.ts', 'D old.ts'],
    );
    const baseDoc = await vscode.workspace.openTextDocument(
      vscode.Uri.file(file('a.ts')).with({ scheme: 'decompr-base', query: s.state.mergeBase }),
    );
    assert.equal(baseDoc.getText(), 'one\ntwo\nthree\nfour\n');
    await vscode.commands.executeCommand('decompr.openFile', s.changed[0]);
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    assert.ok(tab?.input instanceof vscode.TabInputTextDiff, 'a diff editor opened');
    assert.equal((tab.input as vscode.TabInputTextDiff).modified.fsPath, file('a.ts'));
    ok('changed files listed (M/A/D); diff opens with the real file on the right');
    // The guide, tours and thread links open a file by path. A deleted file has no working file, and still opens.
    await vscode.commands.executeCommand('decompr.openAt', 'old.ts');
    const gone = vscode.window.tabGroups.activeTabGroup.activeTab;
    assert.ok(gone?.input instanceof vscode.TabInputTextDiff, 'a deleted file opens as a diff');
    assert.equal((gone.input as vscode.TabInputTextDiff).original.query, s.state.mergeBase);
    assert.equal((gone.input as vscode.TabInputTextDiff).original.fsPath, file('old.ts'));
    ok('a deleted file opens by path as a diff of its old text against nothing');
    await vscode.commands.executeCommand('decompr.openAllChanges');
    await until('the all-changes editor', () =>
      vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => t.label.includes('all changes'))),
    );
    ok('all-changes editor opens');

    // Commenting is offered on review files and the overview, not elsewhere.
    const provider = tv.controller.commentingRangeProvider!;
    const aDoc = await vscode.workspace.openTextDocument(file('a.ts'));
    const token = new vscode.CancellationTokenSource().token;
    assert.ok(await provider.provideCommentingRanges(aDoc, token));
    const stateDoc = await vscode.workspace.openTextDocument(path.join(s.dir, 'state.json'));
    assert.equal(await provider.provideCommentingRanges(stateDoc, token), undefined);
    ok('commenting ranges: on for repo files, off for .decompr');

    // The overview opens as a rendered page; its text, where whole-review threads go, is one command away.
    const front = () => vscode.window.tabGroups.activeTabGroup.activeTab;
    await vscode.commands.executeCommand('decompr.openOverview');
    await until('the overview as a rendered page', () => front()?.input instanceof vscode.TabInputWebview && front()!.label.endsWith('Review Overview.md'));
    await vscode.commands.executeCommand('decompr.openOverviewText');
    await until('the overview as text', () => vscode.window.activeTextEditor?.document.uri.scheme === 'decompr-overview');
    assert.match(vscode.window.activeTextEditor!.document.getText(), /read and written on this page as text/);
    ok('the overview opens rendered, for reading, and as text, for threads about the whole review');

    const configure = (key: string, value: unknown) =>
      vscode.workspace.getConfiguration('decompr').update(key, value, vscode.ConfigurationTarget.Global);
    assert.match(vscode.workspace.getConfiguration('decompr').get<string>('hcPath')!, /missing-hc$/);
    assert.equal(s.state.agent, undefined);
    ok('manual review opens diffs and overview with neither Herdr executable available');
    await configure('hcPath', HC);
    await configure('herdrAppPath', undefined);

    // A stand-in agent in a real herdr-core terminal.
    // The stand-in never reports a state to herdr-core the way real agents do.
    await vscode.workspace.getConfiguration('decompr').update('requireAgentStatus', false, vscode.ConfigurationTarget.Global);
    const fake = (agentFile: string) => ['node', path.join(__dirname, 'fake-agent.js'), agentFile];
    const setup = async (review: typeof s) => {
      await configure('agents', { fake: fake(review.agentFile) });
      review.agentUi.pick = async (items) => items.find((item) => item.label === 'fake' || item.label.endsWith('Start fresh'));
      review.agentUi.input = async () => '';
    };
    await setup(s);
    await vscode.commands.executeCommand('decompr.startAgent');
    const binding = savedIn(root).agent;
    assert.ok(binding?.started, 'Start Agent created an owned binding');
    terminal = binding.handle as string;
    await until('the stand-in agent to be in the foreground', () => /node/.test(JSON.parse(hc('get', terminal!, '--json')).foreground?.name ?? ''), 20000);
    await s.pollAgent();
    assert.ok(s.agent);
    assert.equal(s.agent.status, undefined);
    await configure('hcPath', file('missing-hc'));
    await s.pollAgent();
    assert.equal(s.agentView?.text, 'disconnected');
    assert.equal(s.panelModel().agent?.action, 'Recover Agent…');
    assert.deepEqual(savedIn(root).agent, binding);
    await configure('hcPath', HC);
    s.agentUi.pick = async (items) => items.find((item) => item.label.endsWith('Retry connection'));
    await vscode.commands.executeCommand('decompr.recoverAgent');
    assert.equal(s.agentView?.replace, undefined);
    assert.deepEqual(savedIn(root).agent, binding);
    assert.ok(!fs.existsSync(s.agentFile + '.inbox'), 'reconnecting sends nothing');
    ok('a transient core outage keeps the verified binding and reconnects without a preamble');
    ok(`stand-in agent running in herdr-core terminal ${terminal}, started through the login shell`);

    // The gutter flow: VS Code creates the thread, the reply box's "Send to Agent" runs our command.
    const made = tv.controller.createCommentThread(vscode.Uri.file(file('a.ts')), new vscode.Range(1, 0, 1, 5), []);
    await vscode.commands.executeCommand('decompr.thread.send', { thread: made, text: 'Why TWO here?' });
    const draftId = tv.idOf(made);
    assert.ok(draftId, 'thread was adopted');
    const mine = s.state.comments.find((c) => c.threadId === draftId)!;
    assert.equal(mine.sent, true, 'comment marked as sent');
    assert.deepEqual(s.state.threads.find((t) => t.id === draftId), { id: draftId, file: 'a.ts', range: [2, 2], anchorText: 'TWO' });
    ok(`"Send to Agent" on a new gutter thread created ${draftId} and sent it through hc`);

    const answered = await until('the agent answer to appear in the thread', () => {
      const t = s.thread(draftId);
      return t && t.comments.length === 2 ? t : undefined;
    });
    assert.deepEqual(answered.comments.map((c) => c.author), ['me', 'agent']);
    assert.match(answered.comments[1].body, /echo: .*thread=.*file=a\.ts lines=2-2/);
    await until('the answer to be drawn', () => vsThread(draftId)?.comments.length === 2);
    assert.equal(vsThread(draftId)!.comments[1].author.name, 'Agent');
    assert.equal(vsThread(draftId)!.contextValue, 'draft');
    // The same comment can be handed to any agent as Markdown.
    assert.match(s.draftsMarkdown().text, /^Review comments on .* \(1\):\n\n1\. \*\*`a\.ts:2`\*\*\n/);
    ok('agent wrote to agent.jsonl; watcher drew the answer in the same thread');

    await until('unread reply badge', () => api.panel.shown.unread === 1);
    assert.equal(savedIn(root).seen[answered.comments[1].id].unread, true);
    await vscode.commands.executeCommand('decompr.openThreads');
    await until('threads without a guide', () => api.panel.shown.results === draftId);
    api.panel.click('[data-filter="My chats"]');
    api.panel.typeInto('search', 'no matches');
    await until('search to exclude the thread', () => api.panel.shown.results === '');
    api.panel.typeInto('search', 'ECHO:');
    await until('search within an agent reply', () => api.panel.shown.results === draftId);
    api.panel.click('[data-filter="Unread"]');
    await until('one unread chat in the search', () => api.panel.shown.filters?.includes('Unread 1'));
    api.panel.click('.result');
    await until('the exact reply in the sidebar', () => api.panel.shown.conversation === draftId && api.panel.shown.entries === 2 && api.panel.shown.unread === 0);
    assert.equal(api.panel.shown.results, draftId, 'opening an unread result keeps the row in place');
    assert.match(api.panel.shown.filters!, /Unread 0/);
    assert.equal(savedIn(root).seen[answered.comments[1].id].unread, undefined);
    assert.equal(vscode.window.activeTextEditor?.selection.active.line, 1);
    api.panel.click('.result[aria-expanded=true]');
    await until('read thread hidden from unread filter', () => api.panel.shown.results === '');
    api.panel.click('[data-filter="My chats"]');
    await until('the chat is still searchable', () => api.panel.shown.results === draftId);
    api.panel.click('.result');
    await until('the conversation expands again', () => api.panel.shown.conversation === draftId);
    api.panel.typeInto('reply', 'A sidebar draft');
    api.panel.click('.result[aria-expanded=true]');
    await until('collapse the conversation', () => api.panel.shown.conversation === null && api.panel.shown.entries === 0);
    api.panel.click('.result');
    await until('recover unsaved text on expansion', () => api.panel.shown.conversation === draftId && api.panel.shown.replyLength === 'A sidebar draft'.length);
    api.panel.click('[data-act="draft"]');
    const extra = await until('draft saved on that thread', () => s.state.comments.find((c) => c.body === 'A sidebar draft'));
    assert.equal(extra.threadId, draftId);
    assert.ok(!extra.sent);
    s.removeComment(extra.id);
    api.panel.typeInto('reply', 'Can you explain this again?');
    api.panel.click('[data-act="send"]');
    await until('sidebar follow-up and its answer', () => api.panel.shown.entries === 4 && api.panel.shown.unread === 1 && api.panel.shown.results === draftId);
    const [followUp, answer] = s.thread(draftId)!.comments.slice(2);
    assert.equal(followUp.sent, true);
    assert.equal(answer.author, 'agent');
    api.panel.click('[data-act="read"]');
    await until('mark the new response read', () => api.panel.shown.unread === 0);
    s.removeComment(followUp.id);
    s.removeComment(answer.id);
    api.panel.click('[data-act="whole"]');
    await until('back to file', () => api.panel.shown.conversation === null && api.panel.shown.results === null);
    ok('thread search includes replies, opening clears unread on disk, and a sidebar draft stays local');

    // While a sent comment is unanswered, the thread ends with a line saying what the agent is doing.
    {
      const live = s.agent!;
      const c = s.addComment(draftId, 'And why upper case?');
      c.sent = true;
      c.sentTs = Date.now();
      const last = () => vsThread(draftId)!.comments.at(-1)!;
      const text = (x: vscode.Comment) => (x.body as vscode.MarkdownString).value;
      s.controller.snapshot = { ...live, status: 'working' };
      s.rebuild();
      assert.equal(last().contextValue, 'waiting');
      assert.equal(text(last()), '$(loading~spin) Agent is working · [Show in herdr](command:decompr.showAgent)');
      s.controller.snapshot = { ...live, status: 'blocked' };
      s.rebuild();
      assert.match(text(last()), /waiting on a prompt in herdr/);
      // Finished without answering: just after the send it still counts as on its way.
      s.controller.snapshot = { ...live, status: 'done' };
      s.rebuild();
      assert.match(text(last()), /Sent to the agent/);
      // Later the line goes and the comment itself says there was no reply.
      // (The earlier answer is moved back too, so it still comes before this comment was sent.)
      const earlier = Object.values(s.state.seen)[0];
      const earlierTs = earlier.ts;
      earlier.ts = Date.now() - 120_000;
      c.sentTs = Date.now() - 60_000;
      s.rebuild();
      assert.equal(vsThread(draftId)!.comments.length, 3);
      assert.equal(last().label, 'draft · sent to agent · no reply');
      // An answer ends the wait.
      earlier.ts = earlierTs;
      c.sentTs = Date.now();
      s.controller.snapshot = { ...live, status: 'working' };
      s.rebuild();
      assert.equal(last().contextValue, 'waiting');
      fs.appendFileSync(s.agentFile, JSON.stringify({ replyTo: draftId, body: 'Because.' }) + '\n');
      const reply = await until('the answer to replace the waiting line', () => {
        const all = vsThread(draftId)!.comments;
        return all.length === 4 && all[3].contextValue !== 'waiting' ? all[3] : undefined;
      });
      assert.equal(text(reply), 'Because.');
      s.controller.snapshot = live;
      // Leave the thread as the later steps expect it.
      s.removeComment(c.id);
      s.removeComment((reply as any).id);
      assert.equal(s.thread(draftId)!.comments.length, 2);
      ok('a thread waiting on the agent ends with a status line and a link to herdr; an answer or a finished agent removes it');
    }

    // With the default setting, an agent that has not reported a state is not typed into.
    await vscode.workspace.getConfiguration('decompr').update('requireAgentStatus', true, vscode.ConfigurationTarget.Global);
    const linesBefore = fs.readFileSync(s.agentFile, 'utf8');
    assert.equal(await s.sendToAgent('[decompr thread=zz] should not arrive'), false);
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(fs.readFileSync(s.agentFile, 'utf8'), linesBefore);
    await vscode.workspace.getConfiguration('decompr').update('requireAgentStatus', false, vscode.ConfigurationTarget.Global);
    ok('an agent with no reported state (startup dialog) is not typed into by default');

    // The agent's own finding, and a malformed line.
    fs.appendFileSync(s.agentFile, '{"file":"b.ts","lines":[1,1],"body":"Finding on b"}\nthis is not json\n{"body":"About the whole review"}\n');
    await until('agent finding thread', () => s.view.some((t) => t.kind === 'agent' && t.file === 'b.ts'));
    await until('malformed line reported', () => s.agentErrors.length === 1);
    const general = s.view.find((t) => t.kind === 'agent' && !t.file)!;
    assert.equal(vsThread(general.id)!.uri.scheme, 'decompr-overview');
    assert.equal(vsThread(general.id)!.range, undefined);
    ok('agent findings become agent-draft threads; whole-review entry sits on the overview; bad line skipped and counted');

    // Draft only (not sent), edit, then delete.
    const made2 = tv.controller.createCommentThread(vscode.Uri.file(file('b.ts')), new vscode.Range(0, 0, 0, 0), []);
    await vscode.commands.executeCommand('decompr.thread.draft', { thread: made2, text: 'Just a note' });
    const d2 = tv.idOf(made2)!;
    const rc = vsThread(d2)!.comments[0] as RComment;
    assert.equal(rc.label, 'draft');
    assert.equal(rc.contextValue, 'local mine unsent', 'no promote on a branch diff; send offered');
    await vscode.commands.executeCommand('decompr.comment.edit', rc);
    assert.equal(rc.mode, vscode.CommentMode.Editing);
    rc.body = 'Just a better note';
    await vscode.commands.executeCommand('decompr.comment.save', rc);
    assert.equal(s.state.comments.find((c) => c.threadId === d2)!.body, 'Just a better note');
    await vscode.commands.executeCommand('decompr.comment.delete', vsThread(d2)!.comments[0]);
    assert.equal(s.thread(d2), undefined);
    assert.equal(vsThread(d2), undefined);
    ok('save draft, edit, delete; promote is not offered on a branch diff');

    // Following lines: code moves down, then is rewritten, then the file goes away.
    fs.writeFileSync(file('a.ts'), 'zero\nzero\none\nTWO\nthree\nfour\n');
    await s.refreshLocal();
    assert.deepEqual(s.thread(draftId)!.range, [4, 4]);
    assert.equal(vsThread(draftId)!.range!.start.line, 3);
    fs.writeFileSync(file('a.ts'), 'zero\nzero\none\nthree\nfour\n');
    await s.refreshLocal();
    assert.equal(s.thread(draftId)!.range, undefined);
    assert.equal(s.thread(draftId)!.file, 'a.ts');
    assert.match(vsThread(draftId)!.label!, /was on line 2/);
    assert.equal(vsThread(draftId)!.range, undefined);
    await api.panelAct({ type: 'thread', thread: draftId });
    await until('the rewritten diff to reload', () => vscode.window.activeTextEditor?.document.getText() === 'zero\nzero\none\nthree\nfour\n');
    await until('original line shown after a rewrite', () => api.panel.shown.origin === 'was on line 2 (code changed)');
    assert.equal(vscode.window.activeTextEditor?.selection.active.line, 1);
    fs.rmSync(file('a.ts'));
    await s.refreshLocal();
    assert.equal(s.thread(draftId)!.file, undefined);
    assert.equal(vsThread(draftId)!.uri.scheme, 'decompr-overview');
    assert.equal(s.thread(draftId)!.comments.length, 2, 'nothing was dropped');
    await api.panelAct({ type: 'thread', thread: draftId });
    await until('missing file thread opens on the overview', () => api.panel.shown.origin?.includes('file is gone') && vscode.window.activeTextEditor?.document.uri.scheme === 'decompr-overview');
    await vscode.commands.executeCommand('decompr.openGuide');
    await until('return to the guide', () => api.panel.shown.results === null);
    ok('thread followed its lines, fell back to the file, then to the whole review');

    // Drafts survive a restart: a fresh read of the saved state has them.
    const saved = savedIn(root);
    assert.equal(saved.threads.length, 1);
    assert.equal(saved.comments.length, 1);
    assert.equal(saved.agent.handle, terminal);
    ok('state.json holds drafts and the agent binding');

    // The agent exits. herdr-core keeps the terminal and puts a shell in it;
    // review text must never be typed at that shell prompt.
    hc('kill', terminal);
    const after = await until('the terminal to end or fall back to a shell', () => {
      const t = JSON.parse(hc('get', terminal!, '--json'));
      return t.state !== 'live' || /sh$/.test(t.foreground?.name ?? '') ? t : undefined;
    }, 20000);
    const before = fs.readFileSync(s.agentFile, 'utf8');
    assert.equal(await s.sendToAgent('echo SHOULD-NOT-RUN'), false);
    assert.ok(!hc('read', terminal, '--lines', '30').includes('SHOULD-NOT-RUN'), 'nothing was typed');
    assert.equal(fs.readFileSync(s.agentFile, 'utf8'), before);
    ok(`agent exited (terminal ${after.state}, foreground ${after.foreground?.name ?? 'none'}); send refused, nothing typed`);

    // Recovery changes the binding on loss. The draft and answer must survive either way.
    await s.pollAgent();
    assert.deepEqual(savedIn(root).agent, binding);
    assert.equal(s.agentView?.replace, true);
    assert.equal(s.canResume, false);
    // Exercise the menu without starting a real provider or editing user hooks.
    assert.ok((await vscode.commands.getCommands()).includes('decompr.setupCodexResume'));
    const lost = api.session()!.state.agent!;
    const rows: string[] = [];
    s.agentUi.pick = async (items) => { rows.splice(0, rows.length, ...items.map((i) => i.label)); return undefined; };
    lost.conversationProvider = 'codex';
    await vscode.commands.executeCommand('decompr.recoverAgent');
    assert.ok(rows.some((r) => r.endsWith('Set Up Codex Resume…')));
    assert.ok(!rows.some((r) => r.endsWith('Resume conversation')));
    lost.conversationId = '01912345-6789-7abc-8123-000000000001';
    await vscode.commands.executeCommand('decompr.recoverAgent');
    assert.ok(rows.some((r) => r.endsWith('Resume conversation')));
    assert.ok(!rows.some((r) => r.endsWith('Set Up Codex Resume…')));
    delete lost.conversationProvider;
    delete lost.conversationId;
    await setup(s);
    ok('Codex recovery offers setup for future reviews or resume for a saved ID');
    await vscode.commands.executeCommand('decompr.detachAgent');
    assert.equal(savedIn(root).agent, undefined);
    assert.equal(s.thread(draftId)!.comments.length, 2);
    ok('a lost terminal offers recovery, explicit detach keeps drafts');

    // Leaving the review's branch takes the review off screen; coming back restores it.
    const ourTabs = () =>
      vscode.window.tabGroups.all
        .flatMap((g) => g.tabs)
        .filter((t) => {
          const i = t.input;
          const uris = i instanceof vscode.TabInputText ? [i.uri] : i instanceof vscode.TabInputTextDiff ? [i.original, i.modified] : [];
          return t.label.includes('all changes') || t.label.endsWith('Review Overview.md') || uris.some((u) => u.scheme.startsWith('decompr-'));
        });
    assert.ok(ourTabs().length > 0, 'review tabs are open before the switch');
    git('checkout', '-q', '-f', 'main');
    await api.sync();
    assert.equal(api.session(), undefined, 'review is off screen on another branch');
    assert.equal((tv as any).threads.size, 0, 'no threads are drawn');
    assert.equal(
      ourTabs().length,
      0,
      `review tabs were closed; still open: ${ourTabs().map((t) => `${t.label} [${t.input?.constructor?.name}]`).join(', ')}`,
    );
    assert.ok(fs.existsSync(path.join(reviewIn(root), 'state.json')), 'nothing was deleted');
    git('checkout', '-q', '-f', 'feature');
    await api.sync();
    const back = await until('the review to return on its branch', () => api.session());
    await until('the draft to be drawn again', () => back.thread(draftId)?.comments.length === 2);
    assert.deepEqual(back.thread(draftId)!.range, [2, 2], 'thread is back on its line');
    ok('switching branches hides the review and closes its tabs; switching back restores it with drafts');

    // A change made behind VS Code's back (the diff editor's revert arrow, a discard in Source Control)
    // reaches the file list without a refresh, and is flagged as uncommitted.
    // VS Code's git extension, which reports the change, waits until this window has focus. With the test window
    // in the background nothing would arrive, so the list is then refreshed by hand and the step says so.
    const inFront = vscode.window.state.focused;
    const settle = async () => {
      if (!inFront) await api.session()!.refreshLocal();
    };
    const paths = () => api.session()?.changed.map((f) => f.path).join(',');
    assert.equal(paths(), 'a.ts,b.ts,old.ts');
    assert.deepEqual(api.session()!.uncommitted, []);
    fs.writeFileSync(file('a.ts'), git('show', 'main:a.ts')); // same as the base: no longer a change
    await settle();
    await until('the reverted file to leave the list', () => paths() === 'b.ts,old.ts');
    await until('the uncommitted edit to be flagged', () => api.session()!.uncommitted.join(',') === 'a.ts');
    const warning = api.tree.getChildren().find((node) => node.kind === 'uncommitted');
    assert.ok(warning);
    assert.doesNotMatch(String(api.tree.getTreeItem(warning).tooltip), /discard/i);
    git('checkout', '--', 'a.ts'); // discard
    await settle();
    await until('the file to return to the list', () => paths() === 'a.ts,b.ts,old.ts');
    await until('the flag to clear', () => api.session()!.uncommitted.length === 0);
    ok(
      inFront
        ? 'edits and discards made outside the editor update the file list on their own and are flagged as uncommitted'
        : 'edits and discards made outside the editor are listed and flagged as uncommitted (window in the background: refreshed by hand, so "on their own" was not checked)',
    );

    // End Review → Pause, then Resume.
    await api.pause();
    assert.equal(api.session(), undefined);
    // A message on the view would hide its welcome content, which is where Resume Review is.
    assert.ok(!api.view.message, 'no view message while paused');
    assert.match(String(api.view.description), /diff against main · paused/);
    assert.equal(savedIn(root).closed, true);
    await api.sync();
    assert.equal(api.session(), undefined, 'a paused review stays paused');
    await api.resume();
    assert.equal((await until('the resumed review', () => api.session())).thread(draftId)!.comments.length, 2);
    assert.equal(api.view.description, '0 of 3 viewed');
    ok('End Review (pause) hides it and keeps it on disk; Resume brings it back');

    // A paused review found from another branch: resuming switches to its branch first.
    await api.pause();
    git('checkout', '-q', 'main');
    await api.sync();
    assert.equal(api.view.description, 'diff against main · paused · on branch feature');
    // Uncommitted work is not carried across: the switch is refused and nothing changes.
    fs.writeFileSync(file('scratch.txt'), 'work in progress\n');
    assert.match((await api.switchBranch()) ?? '', /1 uncommitted file\. Commit, stash or discard it, then switch to feature\./);
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
    assert.equal(savedIn(root).closed, true);
    fs.rmSync(file('scratch.txt'));
    assert.equal(await api.switchBranch(), undefined);
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'feature');
    assert.equal((await until('the review resumed on its branch', () => api.session())).thread(draftId)!.comments.length, 2);
    assert.equal(savedIn(root).closed, false);
    // An open review left behind by a branch switch comes back the same way.
    git('checkout', '-q', 'main');
    await api.sync();
    assert.equal(api.session(), undefined);
    assert.equal(api.view.description, 'diff against main · on branch feature');
    assert.equal(await api.switchBranch(), undefined);
    await until('the review to return after switching back', () => api.session());
    assert.equal(api.view.description, '0 of 3 viewed');
    ok('from another branch, one action switches to the review’s branch and resumes it; uncommitted changes stop the switch');

    // End Review → Archive. The review is done: off screen, and its branch no longer brings it back. It is kept whole.
    const draftsBefore = savedIn(root).comments.length;
    await api.archive();
    assert.equal(api.session(), undefined);
    assert.equal((tv as any).threads.size, 0);
    assert.equal(api.view.description, '1 archived');
    assert.ok(!fs.existsSync(file('.decompr/current')), 'no review is current in the folder');
    const shelved = savedIn(root, initialKey);
    assert.ok(shelved.archived > Date.now() - 60_000, 'it says when it was archived');
    assert.deepEqual([shelved.closed, shelved.comments.length], [false, draftsBefore]);
    assert.equal(pinOf(initialKey), git('rev-parse', 'HEAD').trim(), 'an archived review keeps its pin');
    await api.sync();
    assert.equal(api.session(), undefined, 'the checkout is on its branch, and an archived review stays put away');
    // Only an archived review is deleted, and this one is not the folder's current review: nothing here deletes it.
    await api.remove();
    assert.deepEqual(keysIn(root), [initialKey]);
    ok('End Review (archive) takes the review off screen and keeps it, with its drafts and its pin; its branch does not bring it back');

    // The real picker widget: rows that load later replace the first ones; Escape answers nothing.
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const loading = vscodeUi.pick({
      title: 'picker test',
      items: [{ label: 'early row' }],
      later: pause(300).then(() => [{ label: 'late row one' }, { label: 'late row two' }]),
    });
    await pause(1200);
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    assert.equal((await loading)?.label, 'late row one');
    const cancelled = vscodeUi.pick({ title: 'picker test', items: [{ label: 'only row' }] });
    await pause(600);
    await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
    assert.equal(await cancelled, undefined);
    ok('picker widget: late-loading rows replace the placeholder; dismissing it answers nothing');

    // ---- Start Review, driven through a scripted UI and a stand-in forge.
    const worktrees = path.join(path.dirname(root), 'worktrees');
    await vscode.workspace.getConfiguration('decompr').update('worktreeDir', worktrees, vscode.ConfigurationTarget.Global);
    const sha = (ref: string) => git('rev-parse', ref).trim();
    const fakePr = (id: number, source: string): PrInfo => ({
      id,
      title: `Change ${source}`,
      description: '',
      url: `https://example.invalid/pr/${id}`,
      sourceRef: source,
      targetRef: 'main',
      headSha: sha(`origin/${source}`),
      targetSha: sha('origin/main'),
      author: 'sam',
    });
    const pr7 = keyFor(prIdentity(undefined, 7));
    const pr8 = keyFor(prIdentity(undefined, 8));
    const branchKey = (branch: string, target: string) => keyFor(['branch', branch, 'refs/remotes/origin/' + target]);
    const featureOther = branchKey('feature', 'other');
    const openPrs = [fakePr(7, 'feature'), fakePr(8, 'other')];
    const forge: Forge = {
      kind: 'ado',
      reviewerId: async () => 'me',
      listOpenPrs: async () => openPrs,
      getPr: async (id) => {
        const p = openPrs.find((x) => x.id === id);
        if (!p) throw new Error(`no PR ${id}`);
        return p;
      },
      findPrForBranch: async (b) => openPrs.find((x) => x.sourceRef === b),
      listThreads: async () => [],
      createThread: async () => undefined,
      reply: async () => undefined,
    };
    // No remote: the review must not try to reach a real forge from this test.
    const forgeFor = async () => ({ forge });

    type Choose = (items: any[], o: PickOptions<any>) => any;
    const script: Choose[] = [];
    const asked: string[] = [];
    const opened: string[] = [];
    const infos: string[] = [];
    const typed: string[] = [];
    /** What was asked with a yes or no, and the answer the next one gets. */
    const confirms: string[] = [];
    let agree = true;
    /** Errors Start Review may report without failing the test, when a step expects one. */
    const errors: string[] = [];
    let expectError = false;
    const ui: Ui = {
      input: async (o) => {
        asked.push(o.title);
        assert.ok(typed.length, `unexpected question: ${o.title}`);
        return typed.shift();
      },
      pick: async (o) => {
        asked.push(o.title);
        const choose = script.shift();
        assert.ok(choose, `unexpected question: ${o.title}`);
        const picked = choose(o.later ? await o.later : o.items, o);
        // A script answers null to dismiss the list, as Escape does.
        if (picked === null) return undefined;
        assert.ok(picked, `nothing to choose for: ${o.title}`);
        return picked;
      },
      confirm: async (m) => {
        confirms.push(m);
        return agree;
      },
      info: (m) => void infos.push(m),
      error: (m) => {
        if (!expectError) throw new Error(`Start Review reported: ${m}`);
        errors.push(m);
      },
      busy: (_title, task) => task(),
      openFolder: async (dir) => void opened.push(dir),
    };
    /** Anything else of Start Review a step stands in for. */
    let over: Partial<StartDeps> = {};
    const run = async (...choices: Choose[]) => {
      script.push(...choices);
      asked.length = 0;
      await api.start({ ui, forgeFor, ...over });
      assert.equal(script.length, 0, 'every scripted answer was used');
    };
    const labels = (items: any[]) => items.map((i) => `${i.label}${i.description ? ` | ${i.description}` : ''}`);
    /** The row of Start Review that opens the archived reviews, and a row of that list. */
    const archiveRow: Choose = (items) => items.find((i) => i.archived);
    const archivedReview =
      (key: string): Choose =>
      (items) =>
        items.find((i) => i.saved?.key === key);

    // Local review management works even if the forge is unavailable.
    {
      const offline = { ...forge, listOpenPrs: async () => { throw new Error('offline'); } };
      const browser = (await api.browse({ ui, forgeFor: async () => ({ forge: offline }) }))!;
      try {
        await until('the offline navigator', () => browser.navShown?.error);
        assert.equal(browser.navShown?.localStart, true, 'offer local review alongside a provider error');
        await browser.navigator!.webview.postMessage({ type: 'click', selector: '[data-a="archived"]' });
        await until('the archived branch review', () => browser.navShown?.reviews === 1);
        agree = false;
        await browser.navigator!.webview.postMessage({ type: 'click', selector: '[data-a="delete"]' });
        await until('confirmation for the archived review', () => confirms.length > 0);
        assert.match(confirms[0], /^Delete the archived review of feature against main/);
        assert.ok(pinOf(initialKey));
        ok('archived branch reviews are accessible offline and canceling deletion keeps the review and pin');
      } finally {
        browser.closePreview();
        agree = true;
        confirms.length = 0;
      }
    }

    // Delete that same archived review from Quick Pick.
    let withArchive: string[] = [];
    let archiveList: string[] = [];
    await run(
      (items) => {
        withArchive = labels(items);
        return items.find((i) => i.archived);
      },
      (items, o) => {
        archiveList = labels(items);
        return o.button!(items[0]);
      },
    );
    assert.deepEqual(withArchive.slice(0, 3), ['Saved reviews', '$(archive) Archived reviews (1)… | look at one as it was, resume it, or delete it', 'Start a new review']);
    assert.deepEqual(asked, ['Start Review: what are you reviewing?', 'Start Review: archived reviews']);
    assert.equal(archiveList.length, 1);
    assert.match(archiveList[0], /^\$\(archive\) feature against main \| archived (just now|1 minute ago) {2}· {2}\d+ drafts?$/);
    assert.deepEqual(confirms, ['Delete the archived review of feature against main? Drafts that were never promoted are lost.']);
    assert.ok(!fs.existsSync(file('.decompr')), '.decompr is gone with its only review');
    assert.equal(pinOf(initialKey), '', 'the pin is gone');
    assert.equal(git('status', '--porcelain').trim(), '', 'the checkout is clean');
    ok('an archived review is listed behind one row of Start Review; its delete button removes the review and its pin, and leaves the checkout clean');

    // Drive the actual browser page against our local Git origin. Even a dirty file is unrelated to its preview.
    {
      fs.writeFileSync(file('local-only.txt'), 'keep me');
      const before = git('status', '--porcelain');
      openPrs.push({ ...fakePr(9, 'feature'), headSha: sha('refs/test/large') });
      const browser = (await api.browse({ ui, forgeFor }))!;
      const click = (selector: string) => (selector.includes('data-a="pr"') ? browser.navigator! : browser.panel!).webview.postMessage({ type: 'click', selector });
      try {
        await until('PRs in the Activity Bar navigator', () => browser.navShown?.count === 3);
        assert.equal(browser.navShown?.localStart, false, 'keep open pull requests in focus');
        assert.equal(browser.panel, undefined);
        await click('[data-a="pr"][data-v="7"]');
        await until('browser preview from the PR head', () => browser.shown?.file === 'a.ts' && browser.shown.rows > 0);
        await click('[data-a="next"]');
        await until('the second file', () => browser.shown?.file === 'b.ts' && browser.shown.rows > 0);
        const previewPanel = browser.panel;
        await click('[data-a="view"][data-v="1"]');
        await until('split diff', () => browser.shown?.split);
        await click('[data-a="focus"]');
        await until('diff only', () => browser.shown?.focus);
        await click('[data-a="focus"]');
        await until('restored tree', () => !browser.shown?.focus);
        await click('[data-a="pr"][data-v="8"]');
        await until('a different branch without checkout', () => browser.shown?.file === 'c.ts' && browser.shown.rows > 0);
        await click('[data-a="pr"][data-v="7"]');
        assert.equal(browser.panel, previewPanel);
        await until('remembered selection', () => browser.shown?.file === 'b.ts' && browser.shown.rows > 0);
        await click('[data-a="pr"][data-v="9"]');
        await until('all 60 files open', () => browser.shown?.entries === 60 && browser.shown.rows > 0);
        await click('.children .folder[title="src/api"]');
        await until('only the client subtree remains', () => browser.shown?.entries === 30);
        await click('[data-a="foldall"]');
        await until('all folders collapsed', () => browser.shown?.entries === 0);
        await click('[data-a="next"]');
        await until('navigation opens the full ancestor path', () => browser.shown?.entries === 10 && browser.shown.file === 'src/api/one/1.ts');
        ok('large nested browser tree opens fully and can collapse a subtree or reveal a file through folded ancestors');
        await click('[data-a="pr"][data-v="8"]');
        await until('second PR selected', () => browser.shown?.pr === 8);
        asked.length = 0;
        script.push(() => null);
        await click('[data-a="start"]');
        await until('the existing worktree choice', () => asked.length > 0);
        assert.deepEqual(asked, ['Start Review: where should PR #8 open?']);
        assert.equal(git('branch', '--show-current').trim(), 'feature');
        assert.equal(git('status', '--porcelain'), before);
        assert.ok(!fs.existsSync(file('.decompr')));
        assert.equal(api.session(), undefined);
        ok('PR browser previews committed diffs, keeps the selection and hands off without changing the checkout on cancel');
      } finally {
        browser.closePreview();
        openPrs.pop();
        fs.unlinkSync(file('local-only.txt'));
      }
    }

    // Current branch → its PR's target is offered first and attaches the PR. Reviewed in place, two questions.
    let firstList: string[] = [];
    let targetList: string[] = [];
    await run(
      (items) => {
        firstList = labels(items);
        return items.find((i) => i.branch?.name === 'feature');
      },
      (items) => {
        targetList = labels(items);
        return items[0];
      },
    );
    assert.match(firstList[0], /feature \| current branch/);
    assert.ok(firstList.some((l) => /#7 Change feature \| feature → main {2}· {2}current branch/.test(l)), firstList.join('\n'));
    assert.ok(firstList.some((l) => /#8 Change other \| other → main/.test(l)));
    assert.ok(firstList.some((l) => /\$\(git-branch\) other \| on origin only/.test(l)), firstList.join('\n'));
    assert.ok(firstList.some((l) => /\$\(git-branch\) main/.test(l)));
    assert.match(targetList[0], /origin\/main \| target of PR #7/);
    assert.equal(asked.length, 2, 'no "where" question for the current branch');
    let st = savedIn(root);
    assert.deepEqual([st.kind, st.pr.id, st.branch, st.baseRef], ['pr', 7, 'feature', 'origin/main']);
    assert.deepEqual((await until('review to open', () => api.session())).changed.map((f) => f.path), ['a.ts', 'b.ts', 'old.ts']);
    ok('Start Review lists the current branch, open PRs and branches; current branch + PR target reviews in place with the PR attached');

    assert.deepEqual([st.key, currentIn(root), keysIn(root)], [pr7, pr7, [pr7]]);
    await until('the PR review’s commit to be pinned', () => pinOf(pr7) === sha('HEAD'));

    // A saved PR can be resumed directly, with no second PR selection.
    await api.pause();
    {
      const browser = (await api.browse({ ui, forgeFor }))!;
      try {
        await until('the saved PR in the navigator', () => browser.navShown?.count === 2);
        const clickNav = (selector: string) => browser.navigator!.webview.postMessage({ type: 'click', selector });
        await browser.navigator!.webview.postMessage({ type: 'input', selector: '.prpane input', value: '#7' });
        await until('search by PR number', () => browser.navShown?.query === '#7');
        await clickNav('[data-a="pr"][data-v="7"]');
        await until('the saved PR in the browser', () => browser.shown?.pr === 7 && browser.shown.rows > 0);
        await browser.panel!.webview.postMessage({ type: 'click', selector: '[data-a="next"]' });
        await until('preview before resume', () => browser.shown?.file === 'b.ts' && browser.shown.rows > 0);
        asked.length = 0;
        await clickNav('[data-a="saved"]');
        await until('the paused review in saved reviews', () => browser.navShown?.reviews === 1);
        await browser.navigator!.webview.postMessage({ type: 'click', selector: '[data-a="resume"]' });
        await until('resume from the PR browser', () => api.session()?.state.pr?.id === 7);
        assert.deepEqual(asked, []);
        await until('native review mode', () => !browser.panel && api.view.visible && api.panel.visible);
        await until('the previewed file as a native diff', () => {
          const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
          return input instanceof vscode.TabInputTextDiff && fs.realpathSync(input.modified.fsPath) === fs.realpathSync(file('b.ts'));
        });
        assert.equal(savedIn(root).closed, false);
        await api.pause();
        await until('pause restores navigator and preview', () => browser.navigator?.visible && browser.panel && browser.shown?.file === 'b.ts' && browser.shown.rows > 0 && !api.panel.visible);
        assert.equal(browser.navShown?.query, '#7');
        await browser.panel!.webview.postMessage({ type: 'click', selector: '[data-a="start"]' });
        await until('back in review mode', () => api.session()?.state.pr?.id === 7 && api.view.visible && api.panel.visible);
        ok('PR browser resumes a paused review from saved reviews without opening the picker');
        await vscode.commands.executeCommand('decompr.browse');
        await until('browse without leaving review', () => browser.navigator?.visible && browser.panel && browser.shown?.file === 'b.ts' && !api.panel.visible);
        assert.equal(api.session()?.key, pr7);
        await vscode.commands.executeCommand('workbench.view.scm');
        await until('navigator to hide', () => !browser.navigator?.visible);
        await vscode.commands.executeCommand('workbench.view.extension.decompr-browser');
        await until('Activity Bar to restore the navigator', () => browser.navigator?.visible);
        await clickNav('[data-a="return"]');
        await until('return to the existing review', () => !browser.panel && api.view.visible && api.panel.visible);
        assert.equal(api.session()?.key, pr7);
        ok('Browse Other PRs keeps the session alive and the Activity Bar brings the navigator back');
      } finally {
        browser.closePreview();
      }
    }

    // Start Review lists a saved review that is off screen first. Picking it brings the review back.
    await api.pause();
    let resumeList: string[] = [];
    await run((items) => {
      resumeList = labels(items);
      return items.find((i) => i.saved);
    });
    assert.equal(resumeList[0], 'Saved reviews');
    assert.match(resumeList[1], /^\$\(debug-continue\) PR #7 Change feature \| feature → main {2}· {2}0 drafts {2}· {2}open (just now|1 minute ago) {2}· {2}paused$/);
    assert.equal(resumeList[2], 'Start a new review');
    assert.equal(asked.length, 1, 'resuming asks nothing else');
    assert.equal(savedIn(root).closed, false);
    assert.equal((await until('the review resumed from Start Review', () => api.session())).state.pr?.id, 7);
    ok('Start Review lists a saved review that is off screen first, with what it is of; picking it brings the review back');

    // An agent started for a PR review lands in the shared herdr-app space, in a tab named after the repo and PR.
    assert.equal(vscode.workspace.getConfiguration('decompr').get('herdrSpace'), 'decompr', 'the shared space is the default');
    await vscode.workspace.getConfiguration('decompr').update('herdrSpace', 'decompr-test', vscode.ConfigurationTarget.Global);
    const prSession = api.session()!;
    const agentRow = () => {
      const node = api.tree.getChildren().find((n) => n.kind === 'agent')!;
      const item = api.tree.getTreeItem(node);
      return `${(item.iconPath as vscode.ThemeIcon).id} | ${item.label} | ${item.command?.command}`;
    };
    assert.equal(agentRow(), 'hubot | No agent | decompr.startAgent');
    await setup(prSession);
    await configure('defaultAgent', 'fake');
    await vscode.commands.executeCommand('decompr.startAgent');
    const launched = { address: savedIn(root).agent.handle, where: prSession.agent?.where };
    let second: string | undefined;
    const endTerminal = (t: string) => {
      for (const args of [['keep', t, '--off'], ['kill', t], ['wait', t], ['rm', t]]) {
        try {
          hc(...args);
        } catch {
          /* already ended */
        }
      }
    };
    try {
      // The review list says what the agent is doing; the stand-in reports nothing, like an agent at a startup dialog.
      assert.equal(agentRow(), 'bell-dot | fake: starting: check herdr | decompr.showAgent');
      const real = prSession.agent!;
      const looks = (status: any) => {
        prSession.controller.snapshot = { ...real, status };
        return agentRow();
      };
      assert.equal(looks('working'), 'loading~spin | fake: working | decompr.showAgent');
      assert.equal(looks('blocked'), 'bell-dot | fake: needs you in herdr | decompr.showAgent');
      assert.equal(looks('done'), 'check | fake: finished its turn | decompr.showAgent');
      prSession.controller.snapshot = real;
      ok('the review list has an agent row: what it is doing (spinner while working), and a click that shows it in herdr');

      // An agent that was told the old place for its notes cannot be heard. The row and the panel say so and offer
      // to replace it, and nothing is sent to it.
      prSession.state.agent!.moved = true;
      assert.equal(agentRow(), 'warning | fake: started before the review’s files moved | decompr.replaceAgent');
      assert.deepEqual([prSession.panelModel().agent?.text, prSession.panelModel().agent?.replace], ['started before the review’s files moved', true]);
      assert.equal(await prSession.sendToAgent('[decompr thread=zz] should not be sent'), false);
      delete prSession.state.agent!.moved;
      assert.equal(prSession.panelModel().agent?.replace, undefined);
      ok('an agent started before the review’s files moved is not sent to; its row and the panel offer Replace Agent');

      // Guided mode. The stand-in agent keeps what it is sent, so requests can be checked.
      {
        const g = prSession;
        const inbox = () => (fs.existsSync(g.agentFile + '.inbox') ? fs.readFileSync(g.agentFile + '.inbox', 'utf8') : '');
        const say = (...entries: object[]) => fs.appendFileSync(g.agentFile, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
        const show = (n: any) => {
          const it = api.tree.getTreeItem(n);
          return `${n.kind}: ${it.label}${it.description ? ` | ${it.description}` : ''}`;
        };
        const rows = () => api.tree.getChildren().map(show);
        const kids = (kind: string) => api.tree.getChildren(api.tree.getChildren().find((n) => n.kind === kind)).map(show);
        const row = (kind: string) => rows().find((r) => r.startsWith(kind + ':'));

        // The agent is handed the full rules and the PR's own words as files.
        assert.match(fs.readFileSync(path.join(g.dir, 'AGENT.md'), 'utf8'), /Review agent instructions/);
        assert.match(fs.readFileSync(path.join(g.dir, 'pr.md'), 'utf8'), /^# PR #7: Change feature/);
        // The rules name the notes file where it is now, in the review's own folder.
        assert.ok(fs.readFileSync(path.join(g.dir, 'AGENT.md'), 'utf8').includes(path.join(reviewIn(root, pr7), 'agent.jsonl')));

        // The PR's title and description are read again from the forge on every refresh. A PR picked from a list has what
        // the list says of it, which Azure DevOps cuts off at 400 characters, and its author may have edited them since.
        // (This review has no remote, so it is given a stand-in forge for the step.)
        {
          const whole = `${'A long description of the change. '.repeat(30)}The last line.`;
          const saying = (title: string, description: string) => ({ ...forge, getPr: async () => ({ ...fakePr(7, 'feature'), title, description, headSha: 'not-this-checkout' }) });
          const was = { ...g.state.pr! };
          const prText = () => fs.readFileSync(path.join(g.dir, 'pr.md'), 'utf8');
          (g as any).forge = saying('Change feature, retitled', whole);
          try {
            await g.refresh();
            // The words follow the PR. What the review knows of the checkout does not.
            assert.deepEqual([g.state.pr!.title, g.state.pr!.description, g.state.pr!.headSha], ['Change feature, retitled', whole, was.headSha]);
            assert.equal(savedIn(root).pr.description, whole);
            assert.ok(prText().startsWith('# PR #7: Change feature, retitled\n') && prText().includes('The last line.'), 'the agent’s copy has all of it');
            assert.ok(g.overviewText().includes('# PR #7: Change feature, retitled') && g.overviewText().includes('The last line.'), 'the overview has all of it');
            assert.equal(row('overview'), 'overview: PR #7: Change feature, retitled');
            // A forge that cannot be reached leaves the review with what it has.
            (g as any).forge = { ...forge, getPr: async () => Promise.reject(new Error('offline')) };
            await g.refresh();
            assert.equal(g.state.pr!.description, whole);
            (g as any).forge = saying(was.title, was.description);
            await g.refresh();
            assert.deepEqual(g.state.pr, was);
            assert.match(prText(), /^# PR #7: Change feature\n/);
          } finally {
            (g as any).forge = undefined;
          }
          ok('a refresh reads the PR’s title and description again: the saved review, the overview and the agent’s copy have all of it');
        }

        // Without a guide the list is the plain one, and one click asks for a guide.
        assert.equal(row('guide'), 'guide: No guide yet | click for a guided review');
        assert.deepEqual(rows().filter((r) => r.startsWith('file:')).map((r) => r.split(' |')[0]), ['file: a.ts', 'file: b.ts', 'file: old.ts']);
        // The stand-in starts through a login shell; nothing is typed into a terminal that is still at the shell.
        await until('the stand-in agent to be in the foreground', () => /node/.test(JSON.parse(hc('get', launched.address, '--json')).foreground?.name ?? ''), 20000);
        await g.requestGuide();
        await until('the guide request to reach the agent', () => /\[decompr guide\].*AGENT\.md/.test(inbox()));
        ok('with no guide the list is the plain file list; Guided Review asks the agent for one');

        say(
          { type: 'section', id: 'core', title: 'Core', level: 'focus', reason: 'The behavior change.', files: [{ path: 'a.ts', note: 'Upper-cases line two.' }, { path: 'helper.ts', note: 'Calls it.' }] },
          { type: 'section', title: 'Leftovers', level: 'skip', reason: 'Removed file.', files: ['old.ts'] },
          { file: 'a.ts', lines: [2, 2], kind: 'risk', recommendation: 'block', body: 'Callers compare in lower case.', fix: 'Lower-case both sides.' },
          { file: 'a.ts', lines: [2, 2], kind: 'question', recommendation: 'verify', body: 'Why upper case?' },
          { type: 'tour', title: 'Read a line', start: 'Someone opens the file', steps: [{ label: 'File', name: 'TWO', file: 'a.ts', line: 1, status: 'modified', note: 'Was lower case.' }, { name: 'missing', file: 'b.ts', line: 1 }] },
          { type: 'goals', against: 'PR description', items: [{ text: 'Upper-case line two', status: 'met', file: 'a.ts', line: 2 }, { text: 'Add b.ts', status: 'unasked' }] },
        );
        await until('the guide to be read', () => g.guide.sections.length === 2 && g.guide.goals && g.view.some((t) => t.comments[0]?.kind === 'question'));
        assert.equal(row('guide'), 'guide: Guide: being written | 2 sections so far');
        // The list is for finding your way: a row is a name and a count. What the guide says is in the panel.
        assert.equal(row('section'), 'section: Core | 0/1');
        assert.ok(rows().includes('section: Leftovers | 0/1'), rows().join('\n'));
        assert.ok(rows().includes('rest: Not in the guide | 1'), rows().join('\n'));
        assert.deepEqual(kids('section'), ['file: a.ts | 2 💬', 'outside: helper.ts | not found']);
        assert.deepEqual(kids('rest'), ['file: b.ts']);
        assert.equal(row('goals'), 'goals: Goals | 1 met · 1 not asked for');
        // (The scratch repo's origin is a folder, not a forge, so nothing here can be promoted.)
        assert.equal(row('questions'), 'questions: Questions for the author | 1');
        ok('a guide regroups the list into sections in reading order, with files it missed, the goals and questions for the author');

        // The Review Guide panel is handed the same guide as data, with every sentence whole.
        const pm = () => api.panel.model!;
        assert.deepEqual(pm().sections.map((x) => [x.title, x.level, x.reason, x.files]), [
          ['Core', 'focus', 'The behavior change.', ['a.ts', 'helper.ts']],
          ['Leftovers', 'skip', 'Removed file.', ['old.ts']],
          ['Not in the guide', undefined, 'Changed files the guide does not mention.', ['b.ts']],
        ]);
        assert.deepEqual(pm().order, ['a.ts', 'old.ts', 'b.ts']);
        assert.deepEqual(pm().progress, { viewed: 0, total: 3, focus: 1, glance: 0, skip: 1 });
        assert.equal(pm().files['a.ts'].note, 'Upper-cases line two.');
        assert.deepEqual(pm().files['a.ts'].findings.map((f) => [f.kind, f.line, f.text, f.fix]), [
          ['risk', 2, 'Callers compare in lower case.', 'Lower-case both sides.'],
          ['question', 2, 'Why upper case?', undefined],
        ]);
        assert.equal(pm().files['helper.ts'].outside, true);
        // What git says of a file follows its name, and a section sums its files: old.ts was one line, and is gone.
        const old = pm().files['old.ts'];
        assert.deepEqual([old.status, old.added, old.deleted], ['D', 0, 1]);
        assert.deepEqual([pm().sections[1].added, pm().sections[1].deleted], [0, 1]);
        assert.deepEqual(pm().tours[0].steps.map((x) => [x.name, x.line, x.found]), [['TWO', 2, true], ['missing', 1, false]]);
        assert.equal(pm().guide.state, 'writing');
        await vscode.commands.executeCommand('decompr.openGuide', 'goals');
        ok('the Review Guide panel gets the whole guide: sections with their reasons, file notes, findings with fixes, and tours');

        // A finding's thread says its kind and carries its fix. The file's note is not a thread: the panel shows it.
        const risk = g.view.find((t) => t.comments[0]?.kind === 'risk')!;
        const riskComment = vsThread(risk.id)!.comments[0] as RComment;
        assert.equal(vsThread(risk.id)!.label, 'Agent draft · risk');
        assert.equal(riskComment.label, 'agent draft · risk');
        assert.equal(riskComment.text, 'Callers compare in lower case.\n\n**Proposed fix:** Lower-case both sides.');
        assert.equal(riskComment.contextValue, 'local agent');
        assert.ok(!g.view.some((t) => t.comments[0]?.authorName === 'Guide'), 'no note threads');
        ok('typed findings are drawn as threads; file notes stay out of the editor');

        // A tour walks the editor through the change; a step follows its name, or says it could not find it.
        assert.equal(row('tour'), 'tour: Tour: Read a line | 2 steps');
        // (macOS reaches the temp folder through a link, so compare the real paths.)
        const editing = () => fs.realpathSync(vscode.window.activeTextEditor!.document.uri.fsPath);
        await vscode.commands.executeCommand('decompr.tour.go', 'read-a-line', 0);
        assert.deepEqual(api.tree.tourAt, { id: 'read-a-line', index: 0 });
        assert.equal(editing(), fs.realpathSync(file('a.ts')));
        assert.equal(vscode.window.activeTextEditor?.selection.active.line, 1, 'the step moved to the line that names the name');
        assert.equal(row('tour'), 'tour: Tour: Read a line | step 1 of 2');
        assert.deepEqual(pm().tourAt, { id: 'read-a-line', index: 0 });
        await vscode.commands.executeCommand('decompr.tour.next');
        assert.deepEqual(api.tree.tourAt, { id: 'read-a-line', index: 1 });
        assert.equal(editing(), fs.realpathSync(file('b.ts')));
        await until('the panel to follow the tour step', () => pm().current === 'b.ts');
        await vscode.commands.executeCommand('decompr.tour.next');
        assert.equal(api.tree.tourAt?.index, 1, 'the tour stops at its last step');
        ok('a tour steps the editor through the change, the panel follows it, and it flags a step whose name is not in the file');

        // Clicks in the panel: opening a file moves the editor, and the panel then follows the editor to that file.
        await api.panelAct({ type: 'open', file: 'a.ts', line: 2 });
        assert.equal(editing(), fs.realpathSync(file('a.ts')));
        await until('the panel to follow the editor', () => pm().current === 'a.ts');
        await api.panelAct({ type: 'viewed', file: 'b.ts', on: true });
        assert.deepEqual([pm().files['b.ts'].viewed, pm().progress.viewed], [true, 1]);
        await api.panelAct({ type: 'viewed', file: 'b.ts', on: false });
        ok('the panel opens files in the editor, follows the file the editor is on, and marks files viewed');

        // A section's files open together as one diff, and the panel then shows the section. A single file takes it back.
        const tabLabel = () => vscode.window.tabGroups.activeTabGroup.activeTab?.label ?? '';
        fs.writeFileSync(file('c.ts'), 'another new file\n');
        await g.refreshLocal();
        await until('the new file to be listed', () => pm().sections[2]?.files.length === 2);
        await api.panelAct({ type: 'section', id: '(rest)' });
        await until('the section to open as one diff', () => tabLabel().startsWith('DecomPR: Not in the guide'));
        assert.equal(pm().group, 2);
        assert.ok(
          vscode.window.visibleTextEditors.some((e) => e.document.uri.scheme === 'file' && e.document.uri.fsPath.endsWith('c.ts')),
          'the files are real editors, so their threads show',
        );
        await api.panelAct({ type: 'viewed', file: ['b.ts', 'c.ts'], on: true });
        assert.deepEqual([pm().files['b.ts'].viewed, pm().files['c.ts'].viewed], [true, true]);
        await api.panelAct({ type: 'viewed', file: ['b.ts', 'c.ts'], on: false });
        await vscode.commands.executeCommand('decompr.openSection', 'core');
        await until('another section to take its place', () => pm().group === 0 && tabLabel().startsWith('DecomPR: Core'));
        await api.panelAct({ type: 'open', file: 'a.ts' });
        await until('a single file to take the panel back', () => pm().group === undefined && pm().current === 'a.ts');
        // A deleted file's diff holds no working file. The panel is on it all the same, so "Mark viewed, next file" there marks that file and moves on.
        await api.panelAct({ type: 'open', file: 'old.ts' });
        await until('the panel to be on the deleted file', () => pm().current === 'old.ts');
        await api.panelAct({ type: 'viewed', file: 'old.ts', on: true });
        assert.equal(pm().files['old.ts'].viewed, true);
        await api.panelAct({ type: 'viewed', file: 'old.ts', on: false });
        await api.panelAct({ type: 'open', file: 'a.ts' });
        await until('the panel to leave the deleted file', () => pm().current === 'a.ts');
        fs.rmSync(file('c.ts'));
        await g.refreshLocal();
        await until('the list to be as it was', () => pm().sections[2]?.files.length === 1);
        ok('a section opens as one diff with the panel on the section; opening one file returns to that file');

        // The review keeps its own Back and Forward, since VS Code's cannot reopen a diff whose tab was taken.
        const on = () => (pm().group !== undefined ? `section ${pm().sections[pm().group!].id}` : pm().current);
        const go = async (m: Parameters<typeof api.panelAct>[0], want: string) => {
          await api.panelAct(m);
          await until(`the panel to be on ${want}`, () => on() === want);
        };
        // Back and Forward are buttons in the "This File" header, which run these commands.
        const travel = async (way: 'back' | 'forward', want: string) => {
          await vscode.commands.executeCommand(`decompr.${way}`);
          await until(`the panel to be on ${want}`, () => on() === want);
        };
        await go({ type: 'open', file: 'b.ts' }, 'b.ts');
        await go({ type: 'open', file: 'a.ts', line: 3 }, 'a.ts');
        await until('the cursor to be on line 3', () => vscode.window.activeTextEditor?.selection.active.line === 2);
        await go({ type: 'section', id: 'core' }, 'section core');
        await go({ type: 'open', file: 'b.ts' }, 'b.ts');
        assert.deepEqual(pm().nav, { back: true, forward: false });
        await travel('back', 'section core');
        assert.ok(tabLabel().startsWith('DecomPR: Core'), tabLabel());
        assert.deepEqual(pm().nav, { back: true, forward: true });
        await travel('back', 'a.ts');
        assert.equal(editing(), fs.realpathSync(file('a.ts')));
        await until('Back to return to the line it left', () => vscode.window.activeTextEditor?.selection.active.line === 2);
        await vscode.commands.executeCommand('decompr.forward');
        await until('Forward to return to the section', () => on() === 'section core');
        await travel('forward', 'b.ts');
        assert.deepEqual(pm().nav, { back: true, forward: false });
        // Going somewhere new from the middle drops what was ahead.
        await travel('back', 'section core');
        await go({ type: 'open', file: 'a.ts' }, 'a.ts');
        assert.deepEqual(pm().nav, { back: true, forward: false });
        ok('Back and Forward walk the files and sections the review has been on, returning to the line that was left');

        // Tours in the panel, through the real page: it says what it is showing, and it takes clicks.
        say({
          type: 'tour',
          id: 'walk',
          title: 'Walk',
          steps: [
            { name: 'TWO', file: 'a.ts', line: 2, status: 'modified' },
            { name: 'shared', file: 'shared/lib.ts', line: 1, status: 'untouched' },
            { name: 'new', file: 'b.ts', line: 1, status: 'added' },
            { name: 'Somewhere else' },
          ],
        });
        await until('the second tour to be read', () => g.guide.tours.length === 2);
        const see = (what: string, want: Partial<Shown>) =>
          until(what, () => Object.entries(want).every(([k, v]) => (api.panel.shown as any)[k] === v) && api.panel.shown);
        const click = (selector: string) => api.panel.click(selector);
        const nextStep = '.touring .seq button:last-of-type';
        const prevStep = '.touring .seq button:first-of-type';
        // The tour walked earlier is still the one in hand until it is left.
        assert.equal(pm().tourAt?.id, 'read-a-line');
        await vscode.commands.executeCommand('decompr.tour.end');
        assert.equal(pm().tourAt, undefined);
        await vscode.commands.executeCommand('decompr.openGuide');
        // The whole guide marks where the editor is: the section glows, and the open file's row is tinted.
        await see('the whole guide, glowing on the section of the open file', { ring: null, here: '1. Core', cur: 'a.ts', glow: true });
        // Both views are on screen at once, and each shows its own part: the whole guide stays as it is while "This
        // File" follows the editor. The section is opened by the message its link sends, since this section has one
        // changed file and so no link; the file is opened by its link on the page.
        await see('"This File" on the open file while the whole guide glows', { path: 'a.ts', here: '1. Core' });
        assert.deepEqual(api.panel.fileTitle, { title: 'This File', description: 'a.ts' });
        await see('bubble counts both findings', { bubble: '2' });
        click('.f.cur .bubble');
        const sibling = g.view.find((t) => t.comments[0]?.kind === 'question')!;
        await until('file filter shows both threads', () => api.panel.shown.results?.split(' ').sort().join(' ') === [risk.id, sibling.id].sort().join(' '));
        click(`.result[data-thread="${sibling.id}"]`);
        await see('the second of two threads on the same line', { conversation: sibling.id });
        assert.equal(api.panel.shown.entries, 1);
        await until('the thread list takes the full sidebar', () => !api.panel.fileVisible);
        api.panel.typeInto('reply', 'Keep this here');
        click(`.result[data-thread="${risk.id}"]`);
        await see('the first thread on the same line', { conversation: risk.id });
        assert.equal(api.panel.shown.entries, 1);
        assert.equal(api.panel.shown.replyLength, 0);
        click(`.result[data-thread="${sibling.id}"]`);
        await see('the other draft stayed with its thread', { conversation: sibling.id, replyLength: 'Keep this here'.length });
        click('[data-act="whole"]');
        await until('This File is visible again', () => api.panel.fileVisible);
        await see('return to the guide and file', { results: null, conversation: null, path: 'a.ts' });
        ok('file bubbles lead to distinct threads even on the same line');
        await api.panelAct({ type: 'section', id: 'core' });
        await until('the section to be open as one diff', () => pm().group === 0);
        await see('the section glowing with no row marked, since all of it is open', { here: '1. Core', cur: null, glow: true });
        assert.deepEqual(api.panel.fileTitle, { title: 'This Section', description: 'Core' });
        // "This Section" lists only the files with something on them. The rest are in the whole guide above it.
        await see('the section view listing the one file with findings', { path: 'a.ts', cards: 1, quiet: '1 other file has no findings or threads.' });
        await see('a line for each tour through the section\'s files', { onTour: 2 });
        click('.sec:not(.here) [data-act="open"][data-file="b.ts"]');
        await until('a file outside that section to be open', () => pm().group === undefined && pm().current === 'b.ts');
        await see('the glow to have moved to the other section, and "This File" with it', { here: 'Not in the guide', cur: 'b.ts', glow: true, path: 'b.ts' });
        await vscode.commands.executeCommand('decompr.openFile', g.changed.find((f) => f.path === 'a.ts'));
        await until('the first file to be open again, from the list', () => pm().current === 'a.ts');
        await see('both views on the file opened from the list, its row in sight in the whole guide', { ring: null, cur: 'a.ts', path: 'a.ts', seen: true });
        ok('the whole guide glows on the section the editor is in and tints the open file; a section open as one diff glows with no row tinted');
        ok('two views side by side: the whole guide keeps the open file in sight while "This File" follows the editor and is named for what it shows');
        // A jump to a card by name marks the card it landed on. The editor has not moved, so "This File" has not either.
        await vscode.commands.executeCommand('decompr.openGuide', 'goals');
        await see('the band of light on the Goals card', { arrived: 'goals', path: 'a.ts', cur: 'a.ts' });
        // With every editor closed the panel is on nothing, and Back returns to what was closed.
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await until('the panel to be on nothing', () => pm().current === undefined && pm().group === undefined);
        await see('"This File" empty and nothing glowing', { path: null, here: null, cur: null });
        assert.equal(pm().nav.back, true);
        await vscode.commands.executeCommand('decompr.back');
        await until('Back to reopen the file that was closed', () => pm().current === 'a.ts' && editing() === fs.realpathSync(file('a.ts')));
        ok('a jump in the whole guide marks its card; closing every editor clears "This File", and Back reopens what was closed');
        await see('"This file", with a line for each tour through the file', { path: 'a.ts', touring: null, onTour: 2 });
        // The line starts the tour from this file, and becomes a strip showing the step.
        click('.ontour [data-tour="walk"]');
        await see('the strip on the first step, no folder for a file at the top', { path: 'a.ts', dir: null, touring: 'TWO', onTour: 1 });
        assert.deepEqual(pm().tourAt, { id: 'walk', index: 0 });
        // A step in a file that is otherwise no part of the review: the panel goes there with the tour.
        click(nextStep);
        await see('the strip on a step outside the review, the file\'s folder after its name', { path: 'shared/lib.ts', dir: 'shared', touring: 'shared' });
        assert.equal(editing(), fs.realpathSync(file('shared/lib.ts')));
        click(nextStep);
        await see('the strip on the third step', { path: 'b.ts', touring: 'new' });
        // A step that names no file: the editor stays where it is and the strip moves on.
        click(nextStep);
        await see('the strip on a step with no file', { path: 'b.ts', touring: 'Somewhere else' });
        assert.equal(editing(), fs.realpathSync(file('b.ts')));
        click(prevStep);
        await see('the strip back on the third step', { path: 'b.ts', touring: 'new' });
        // Back and Forward return to a tour step as a tour step.
        await vscode.commands.executeCommand('decompr.back');
        await see('Back, to the second step', { path: 'shared/lib.ts', touring: 'shared' });
        assert.deepEqual(pm().tourAt, { id: 'walk', index: 1 });
        await vscode.commands.executeCommand('decompr.forward');
        await see('Forward, to the third step', { path: 'b.ts', touring: 'new' });
        // A file opened by hand during a tour: the strip stays, still on the tour's step.
        await api.panelAct({ type: 'open', file: 'a.ts' });
        await see('a file opened by hand, the tour still in reach', { path: 'a.ts', touring: 'new', onTour: 1 });
        // The tour's name leads to its timeline in the whole guide, where the step is ringed.
        click('.touring [data-act="toTour"]');
        await see('the timeline, with the step ringed', { ring: 'new' });
        click('#tour-walk [data-act="step"][data-index="1"]');
        await see('a step clicked on the timeline', { ring: 'shared' });
        await until('the editor to reach that step', () => editing() === fs.realpathSync(file('shared/lib.ts')));
        // A step clicked on the timeline leaves the whole guide where it is, though the step's file has a row
        // further up: while the editor is on a step, the ringed step is what the guide keeps in sight.
        const stayed = api.panel.shown.y;
        click('#tour-walk [data-act="step"][data-index="0"]');
        await see('the first step ringed, its file open, and the guide not moved', { ring: 'TWO', cur: 'a.ts', seen: true, y: stayed });
        // A step taken from somewhere else brings the timeline into sight, not the file's row.
        await vscode.commands.executeCommand('decompr.openGuide');
        await see('the whole guide back at its top', { y: 0 });
        await vscode.commands.executeCommand('decompr.tour.go', 'walk', 2);
        await see('the ringed step in sight after a step taken by command', { ring: 'new', cur: 'b.ts', seen: true });
        const onTimeline = api.panel.shown.y;
        // Leaving the tour takes the ring and the strip away, and the lines come back. The editor has not moved, so the guide does not either.
        click('#tour-walk [data-act="endTour"]');
        await see('no step ringed, and the guide not moved', { ring: null, cur: 'b.ts', y: onTimeline });
        assert.equal(pm().tourAt, undefined);
        // The meter has a cell for each file. The open file's cell is marked; the pointer on a cell shows what the
        // file's row says; a click opens the file and leaves the guide where it is, though the row is out of sight.
        await see('the open file\'s cell marked in the meter', { meter: 'b.ts' });
        api.panel.hover('.meter button[data-file="a.ts"]');
        await until('a card over the cell, saying what the file\'s row says', () => /^a\.ts \+1 −1 1\. Core Focus · file 1 of 3 not viewed/.test(api.panel.shown.tip ?? '') && /risk/.test(api.panel.shown.tip ?? ''));
        click('.meter button[data-file="a.ts"]');
        await see('the file opened from its cell, the cell marked, and the guide not moved', { cur: 'a.ts', meter: 'a.ts', y: onTimeline });
        api.panel.hover();
        await see('the card gone with the pointer', { tip: null });
        await vscode.commands.executeCommand('decompr.openSection', 'core');
        await see('every cell of a section open as one diff marked', { meter: 'a.ts', cur: null });
        await api.panelAct({ type: 'open', file: 'a.ts' });
        await see('the lines back on the file', { path: 'a.ts', touring: null, onTour: 2 });
        ok('a tour in the panel: started from a file, walked through files in and outside the review, kept by Back and Forward, and left');
        ok('the meter: a cell for each file that marks the open one, says what it is under the pointer, and opens it without moving the guide');

        // Viewed marks: counted, shown on the section, and cleared when the file changes.
        g.setViewed('a.ts', true);
        assert.equal(api.view.description, '1 of 3 viewed');
        assert.equal(row('section'), 'section: Core | 1/1');
        fs.appendFileSync(file('a.ts'), 'five\n');
        await g.refreshLocal();
        assert.equal(g.isViewed('a.ts'), false);
        assert.match(kids('section')[0], /changed since viewed/);
        assert.equal(api.view.description, '0 of 3 viewed');
        git('checkout', '--', 'a.ts');
        await g.refreshLocal();
        assert.equal(g.isViewed('a.ts'), true, 'the same content counts as viewed again');
        ok('a file marked viewed counts toward progress and becomes unviewed when it changes');

        // The summary finishes the guide and fills the overview.
        say({ type: 'summary', title: 'Upper-case line two', summary: 'Line two is now upper case.', checklist: [{ text: 'Tell the callers', file: 'a.ts', line: 2 }], untested: ['No test reads the file'] });
        await until('the summary', () => g.guide.summary);
        assert.equal(row('guide'), 'guide: Guide: Upper-case line two | 2 sections');
        assert.match(g.overviewText(), /## Upper-case line two\n\nLine two is now upper case\.\n\n### Merge checklist\n\n- Tell the callers \(`a\.ts:2`\)\n\n### Not tested\n\n- No test reads the file/);
        assert.match(g.overviewText(), /1\. \*\*Core\*\*: focus\. The behavior change\. \(2 files\)/);
        ok('the summary completes the guide and shows on the overview with the merge checklist and what is not tested');

        // Dismissing a finding hides it, and the agent hears about it with the next message.
        await see('recommendations on both findings', { path: 'a.ts', recommendations: 'Resolve before merge | Verify' });
        await api.panelAct({ type: 'dismiss', thread: risk.id, comment: risk.comments[0].id });
        await see('only the open finding keeps its label', { path: 'a.ts', recommendations: 'Verify' });
        assert.equal(g.thread(risk.id), undefined);
        assert.deepEqual(g.state.dismissed, [{ id: risk.id }]);
        // It is listed as dismissed, and Restore puts it back as it was.
        assert.deepEqual(pm().dismissed.map((d) => [d.commentId, d.kind, d.file]), [[risk.id, 'risk', risk.file]]);
        await api.panelAct({ type: 'restore', comment: risk.id });
        await see('the restored finding has its label again', { path: 'a.ts', recommendations: 'Resolve before merge | Verify' });
        assert.equal(g.thread(risk.id)?.comments.length, 1);
        assert.deepEqual([pm().dismissed, g.state.dismissed, g.state.hidden.includes(risk.id)], [[], [], false]);
        await api.panelAct({ type: 'dismiss', thread: risk.id, comment: risk.comments[0].id });
        // Asking for a fix on the agent's question: the request is a comment in its thread, sent as a fix.
        const question = g.view.find((t) => t.comments[0]?.kind === 'question')!;
        await api.panelAct({ type: 'fix', thread: question.id, comment: question.comments[0].id });
        await until('the fix request to reach the agent', () => inbox().includes(`[decompr thread=${question.id} fix file=a.ts lines=2-2]`));
        assert.match(inbox(), new RegExp(`Dismissed: I accepted your entry on line ${risk.id.slice(1)} of the review file as fine\\.`));
        assert.equal(g.state.dismissed![0].told, true);
        assert.deepEqual(g.state.comments.filter((c) => c.threadId === question.id).map((c) => [c.body, c.sent]), [['Please fix this.', true]]);
        await until('the stand-in to answer', () => g.thread(question.id)?.comments.length === 3);
        assert.equal(api.session(), g, 'the open review is kept across syncs, not reopened');
        say({ replyTo: question.id, body: 'Lower-cased it.', status: 'fixed' });
        await until('the thread to be resolved', () => vsThread(question.id)?.state === vscode.CommentThreadState.Resolved);
        assert.match(vsThread(question.id)!.label!, /^Agent draft · question \(resolved\)/);
        assert.equal(vsThread(question.id)!.comments.at(-1)!.label, 'agent draft · fixed');
        assert.equal(row('questions'), undefined, 'a settled question leaves the list');
        assert.deepEqual(pm().files['a.ts'].findings.map((f) => [f.kind, f.resolved, f.status]), [['question', true, 'fixed']]);
        await see('the resolved finding loses its label', { path: 'a.ts', recommendations: null });
        await see('single resolved bubble with unread reply', { bubble: '1 ✓', unread: 1 });
        await api.panelAct({ type: 'open', file: 'b.ts' });
        await see('move away before opening a fixed reply', { path: 'b.ts', unread: 1 });
        click('.bubble[data-file="a.ts"]');
        await see('jump directly to the fixed conversation', { conversation: question.id, unread: 0 });
        assert.equal(api.panel.shown.entries, 4);
        await until('the fixed conversation gets the full sidebar', () => !api.panel.fileVisible);
        assert.equal(editing(), fs.realpathSync(file('a.ts')));
        assert.equal(vscode.window.activeTextEditor?.selection.active.line, 1);
        click('[data-act="threads"]');
        await see('thread index', { results: question.id });
        click('[data-filter="Open"]');
        await see('a fixed thread leaves Open', { results: '' });
        click('[data-filter="Fixed"]');
        await see('the same conversation under Fixed', { results: question.id });
        assert.match(api.panel.shown.filters!, /Fixed 1/);
        click('.result');
        await see('expand the fixed reply in place', { conversation: question.id, entries: 4 });
        click('[data-act="whole"]');
        await see('restore file actions', { results: null, conversation: null, path: 'a.ts' });
        ok('fixed threads stay visible and open at the code with the agent reply');
        ok('finding recommendations follow dismissal and restore and disappear on resolution');
        ok('Dismiss hides a finding, lists it as dismissed and Restore puts it back; a dismissal is told to the agent with the next message; asking for a fix sends the request and a fixed reply resolves the thread');

        // Sections reviewed in depth: their changed files go into a list, and one message names the sections and my method.
        {
          const size = await g.size();
          assert.ok(size.files >= 3 && (size.byFile.get('a.ts')?.added ?? 0) > 0, `the change is counted: ${size.files} files, ${size.lines} lines`);
          const cfg = () => vscode.workspace.getConfiguration('decompr');
          assert.equal(await g.reviewMethod(), '', 'no method unless I set one');
          await cfg().update('reviewMethod', { '*': 'Use the widgets-review skill.' }, vscode.ConfigurationTarget.Global);
          assert.equal(await g.reviewMethod(), 'Use the widgets-review skill.');
          const core = g.sections.sections.find((x) => x.id === 'core')!;
          const want = [...core.files.filter((f) => f.change).map((f) => f.path), ...g.sections.rest.map((f) => f.path)];
          assert.ok(want.length >= 2 && !want.includes('helper.ts'), `changed files only: ${want.join(', ')}`);
          assert.equal(await g.reviewSections(['core', '(rest)'], await g.reviewMethod()), true);
          const reviews = () => inbox().split('[decompr review]').slice(1);
          const received = (index: number) => {
            const request = reviews()[index];
            return request?.includes('Method: Use the widgets-review skill.') && request;
          };
          const both = await until('the review request to reach the agent', () => received(0));
          assert.match(both, /"Core" \(\d+ files?\), "Not in the guide" \(\d+ files?\)/);
          assert.ok(both.includes(path.join(g.dir, 'review-files.txt')));
          assert.equal(fs.readFileSync(path.join(g.dir, 'review-files.txt'), 'utf8'), want.join('\n') + '\n');
          assert.equal(await g.reviewSections(['no-such-section']), false, 'nothing to review, nothing sent');

          // The same through the real page and the real dialogs: the link above the reading order opens the
          // section picker with the focus section ticked, Enter accepts it, and Enter in the method box sends.
          const had = reviews().length;
          await vscode.commands.executeCommand('decompr.openGuide', 'order');
          await until('the whole guide to be drawn', () => api.panel.shown.here !== undefined);
          api.panel.click('[data-act="reviewSections"]');
          await pause(1200);
          await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
          await pause(1200);
          await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
          const selected = await until('the review request from the panel link to reach the agent', () => received(had));
          assert.equal(reviews().length, had + 1);
          assert.match(selected, /"Core" \(\d+ files?\)/);
          assert.doesNotMatch(selected, /"Not in the guide"/);
          await cfg().update('reviewMethod', undefined, vscode.ConfigurationTarget.Global);
          ok('sections are sent for an in-depth review as one message with a file list and my standing method for the repo, also from the link in the panel through the real dialogs');
        }

        // When the code moves on, the guide says it is old, and one click asks for an update.
        git('commit', '-q', '--allow-empty', '-m', 'more work');
        await g.refreshLocal();
        assert.equal(row('guide')!.split(' |')[0], 'guide: Guide is from an older commit');
        await g.requestGuide();
        await until('the update request to reach the agent', () => /\[decompr update from=[0-9a-f]{10} to=[0-9a-f]{10}\]/.test(inbox()));
        assert.equal(row('guide'), 'guide: Guide: Upper-case line two | 2 sections');
        git('reset', '-q', '--hard', 'HEAD~1');
        await g.refreshLocal();
        ok('a guide written at an older commit says so, and asking again sends an update request for what changed');
      }
      const labelsOf = () => JSON.parse(hc('get', launched.address, '--json')).labels ?? {};
      assert.equal(labelsOf()['herdr.space'], spaceIdFor('decompr-test'));
      let appWindow = true;
      try {
        execFileSync('herdr-app', ['ls'], { encoding: 'utf8' });
      } catch {
        appWindow = false;
      }
      if (appWindow) {
        assert.equal(launched.where, 'decompr-test / repo #7');
        // herdr-app writes the names back onto the terminal as its "where" label.
        await until('herdr-app to show the names', () => labelsOf().where === 'decompr-test / repo #7');
        ok('a started agent is placed in the "decompr-test" space of herdr-app, in a tab named "repo #7"');
        if (process.env.DECOMPR_TEST_FOCUS === '1') {
          await vscode.commands.executeCommand('decompr.showAgent');
          const labels = labelsOf();
          await until('the test tab to receive focus', () => {
            const status = JSON.parse(execFileSync('herdr-app', ['status'], { encoding: 'utf8' }));
            return [labels['herdr.tab'], 'repo #7'].includes(status.tab) &&
              [labels['herdr.space'], 'decompr-test'].includes(status.space);
          });
          ok('Show Agent focuses the review tab in the Herdr desktop app');
        }
      } else {
        assert.equal(launched.where, undefined);
        ok('a started agent is labelled for the shared space; naming skipped because no herdr-app window is open');
      }
      // Archiving the review ends the agent it started, which closes its tab in herdr-app. Pausing it does not.
      assert.equal(savedIn(root).agent.started, true);
      const all = () => JSON.parse(hc('ls', '--all', '--json')).terminals.map((t: any) => t.address);
      // A second agent takes the first one's place; the first is ended, not left running untracked.
      // (The first is marked as unable to be heard, which is when Replace Agent is offered. The mark goes with it.)
      prSession.state.agent!.moved = true;
      await vscode.commands.executeCommand('decompr.replaceAgent');
      second = savedIn(root).agent.handle as string;
      const args = JSON.parse(hc('get', second, '--json')).argv as string[];
      assert.ok(args.at(-1)?.includes('untrusted history only'), 'fresh start includes the review context');
      assert.ok(!args.at(-1)?.includes('[decompr thread=' + draftId + ' fix'), 'no old fix is replayed');
      assert.ok(!all().includes(launched.address), 'the replaced agent is gone from herdr-core');
      assert.equal(savedIn(root).agent.handle, second);
      assert.equal(savedIn(root).agent.started, true);
      ok('starting another agent replaces the first and ends it');
      // A paused review keeps its agent, as a review does when another takes the screen.
      await api.pause();
      assert.ok(all().includes(second), 'the agent of a paused review keeps running');
      assert.equal(savedIn(root).agent.handle, second);
      assert.equal(savedIn(root).agent.started, true);
      await api.resume();
      assert.equal((await until('the paused review to come back', () => api.session())).state.agent?.handle, second);
      ok('pausing a review leaves the agent it started running, and the review bound to it');

      await api.archive();
      assert.ok(!all().includes(second), 'the agent terminal is gone from herdr-core');
      assert.equal(savedIn(root, pr7).agent, undefined);
      if (appWindow) {
        await until('its space to leave herdr-app', () => !execFileSync('herdr-app', ['ls'], { encoding: 'utf8' }).includes(spaceIdFor('decompr-test')));
      }
      // Resumed from the archive, it is a saved review again, on screen here: its branch is the one checked out.
      const fromArchive: Choose[] = [archiveRow, archivedReview(pr7), (items) => items.find((i) => i.id === 'resume')];
      await run(...fromArchive);
      assert.deepEqual(asked.slice(1), ['Start Review: archived reviews', 'Start Review: PR #7 Change feature']);
      const resumed = await until('the review to come back from the archive', () => api.session());
      assert.deepEqual([resumed.key, savedIn(root).archived, savedIn(root).agent], [pr7, undefined, undefined]);
      // An agent the review only connected to is not ours to end. The archived review lets go of it.
      const other = (await new Hc(HC).run({ cwd: root, argv: [...fake(resumed.agentFile), '--report'] })).address;
      try {
        // The program can report idle before Herdr refreshes the login shell's foreground job.
        await until('stand-in status and foreground identity', () => {
          const t = JSON.parse(hc('get', other, '--json'));
          return t.status?.state === 'idle' && t.foreground?.pid === t.pid && /node/.test(t.foreground.name);
        });
        resumed.agentUi.pick = async (items) => items.find((item) => item.label.startsWith(other + ' '));
        resumed.agentUi.input = async () => '';
        await vscode.commands.executeCommand('decompr.connectAgent');
        assert.equal(savedIn(root).agent?.handle, other);
        assert.equal(savedIn(root).agent?.started, false);
        await api.archive();
        assert.equal(JSON.parse(hc('get', other, '--json')).state, 'live', 'a connected agent keeps running');
        assert.equal(savedIn(root, pr7).agent, undefined, 'and the archived review is no longer bound to it');
      } finally {
        endTerminal(other);
      }
      await run(...fromArchive);
      await until('the review to come back again', () => api.session());
      ok('archiving a review ends the agent it started and its herdr tab; a connected agent is left running; Resume takes it out of the archive');
    } finally {
      endTerminal(launched.address);
      if (second) endTerminal(second);
    }

    // Same branch, a different target: a plain diff, the PR is not attached.
    // It is another review, so the PR's review steps aside. It stays saved with its drafts, and the agent it started keeps running.
    const parked = api.session()!;
    assert.equal(parked.key, pr7);
    await setup(parked);
    await parked.startAgent();
    const keptAgent = savedIn(root).agent.handle as string;
    const keep = parked.newThread('b.ts', [1, 1]);
    parked.addComment(keep, 'Keep this while I look at something else');
    parked.rebuild();
    const parkedDrafts = savedIn(root).comments.length;
    confirms.length = 0;
    try {
      await run(
        (items) => {
          assert.ok(!items.some((i) => i.saved), 'the review on screen is not listed as a saved one');
          return items.find((i) => i.branch?.name === 'feature');
        },
        (items) => items.find((i) => i.ref === 'origin/other'),
      );
      st = savedIn(root);
      assert.deepEqual([st.kind, st.pr, st.branch, st.baseRef], ['branch', undefined, 'feature', 'origin/other']);
      const onScreen = await until('the second review on screen', () => (api.session()?.key === featureOther ? api.session() : undefined));
      assert.equal(onScreen.canPromote, false);
      ok('choosing a target other than the PR target gives a branch diff with nothing to promote');

      assert.deepEqual(confirms, [], 'nothing is asked: nothing is discarded');
      assert.deepEqual([currentIn(root), keysIn(root)], [featureOther, [featureOther, pr7]]);
      assert.equal(savedIn(root, pr7).comments.length, parkedDrafts, 'the first review kept its drafts');
      assert.equal(savedIn(root, pr7).agent.handle, keptAgent);
      assert.equal(JSON.parse(hc('get', keptAgent, '--json')).state, 'live', 'the agent of the review that stepped aside keeps running');
      assert.equal(onScreen.view.length, 0, 'the second review starts with no threads of the first');
      ok('starting another review in place keeps the first one saved, with its drafts and its agent still running');

      // The saved one is the first row of Start Review. Picking it brings it back.
      await until('the second review’s commit to be pinned', () => pinOf(featureOther) === sha('HEAD'));
      assert.equal(pinOf(pr7), sha('HEAD'));
      let savedList: string[] = [];
      await run((items) => {
        savedList = labels(items.filter((i) => i.saved));
        return items.find((i) => i.saved?.key === pr7);
      });
      assert.equal(savedList.length, 1);
      assert.match(savedList[0], new RegExp(`PR #7 Change feature \\| feature → main {2}· {2}${parkedDrafts} drafts? {2}· {2}open `));
      const back = await until('the first review back on screen', () => (api.session()?.key === pr7 ? api.session() : undefined));
      assert.ok(back.thread(keep)?.comments.some((c) => c.body === 'Keep this while I look at something else'), 'its drafts are drawn again');
      assert.equal(currentIn(root), pr7);
      ok('picking a saved review in Start Review brings it back with its drafts');

      // The button on a saved review's row archives that review alone. It asks first only because an agent is ended.
      // (That review is given an agent it started, as if one had been left running when it stepped aside.)
      const token = randomUUID();
      const sleeper = await new Hc(HC).run({ cwd: root, argv: ['sleep', '300'], labels: { 'decompr.binding': token } });
      const doomed = sleeper.address;
      const isLive = (t: string) => JSON.parse(hc('ls', '--all', '--json')).terminals.some((x: any) => x.address === t);
      const otherKey = featureOther;
      try {
        const stateOfOther = path.join(reviewIn(root, otherKey), 'state.json');
        fs.writeFileSync(stateOfOther, JSON.stringify({ ...savedIn(root, otherKey), agent: { integration: 'herdr', handle: doomed, cli: 'fake', root, started: true, identity: [sleeper.createdMs, sleeper.pid, token].join(':') } }));
        assert.ok(isLive(doomed));
        confirms.length = 0;
        infos.length = 0;
        agree = false;
        await run((items, o) => o.button!(items.find((i) => i.saved?.key === otherKey)));
        assert.deepEqual(confirms, [`Archive the review of feature against origin/other? The agent it started (${doomed}) is ended.`]);
        assert.deepEqual([isLive(doomed), savedIn(root, otherKey).archived], [true, undefined], 'Cancel: nothing is archived and the agent runs on');
        agree = true;
        await run((items, o) => o.button!(items.find((i) => i.saved?.key === otherKey)));
        assert.ok(!isLive(doomed), 'the agent that review started is ended with it');
        assert.deepEqual(infos, ['archived the review of feature against origin/other. Quick Pick lists it under Archived reviews.']);
      } finally {
        agree = true;
        endTerminal(doomed);
      }
      // Archived, it is kept whole: its files and its pin. It is out of the saved reviews, and the review on screen is untouched.
      assert.deepEqual([currentIn(root), keysIn(root)], [pr7, [otherKey, pr7]]);
      assert.ok(savedIn(root, otherKey).archived > 0);
      assert.equal(savedIn(root, otherKey).agent, undefined);
      assert.equal(pinOf(otherKey), sha('HEAD'), 'an archived review keeps its pin');
      assert.equal(api.session()?.key, pr7, 'the review on screen is untouched');
      ok('the archive button on a saved review archives that review and ends the agent it started; it is kept with its pin');

      // The delete button on its row in the list of archived reviews removes it, with its pin.
      confirms.length = 0;
      let afterArchive: string[] = [];
      await run(
        (items) => {
          afterArchive = labels(items.filter((i) => i.saved || i.archived));
          return items.find((i) => i.archived);
        },
        (items, o) => o.button!(items.find((i) => i.saved?.key === otherKey)),
      );
      assert.deepEqual(afterArchive, ['$(archive) Archived reviews (1)… | look at one as it was, resume it, or delete it'], 'an archived review is not a row of the saved ones');
      assert.deepEqual(confirms, ['Delete the archived review of feature against origin/other? Drafts that were never promoted are lost.']);
      assert.deepEqual([currentIn(root), keysIn(root)], [pr7, [pr7]]);
      assert.equal(pinOf(otherKey), '', 'its pin is gone');
      assert.equal(pinOf(pr7), sha('HEAD'), 'the other review’s pin is not');
      assert.equal(api.session()?.key, pr7, 'the review on screen is untouched');
      ok('the delete button on an archived review removes that review and its pin, and nothing else');
    } finally {
      endTerminal(keptAgent);
    }
    // A removed terminal leaves the saved review recoverable until explicit detach.
    await api.session()!.pollAgent();
    assert.equal(savedIn(root).agent.handle, keptAgent);
    assert.equal(api.session()!.agentView?.replace, true);
    api.session()!.detachAgent();
    assert.equal(savedIn(root).agent, undefined);

    // The same again, to leave a second review on screen for the steps below.
    await run(
      (items) => items.find((i) => i.branch?.name === 'feature'),
      (items) => items.find((i) => i.ref === 'origin/other'),
    );
    await until('the second review on screen again', () => api.session()?.key === featureOther);

    // A PR whose branch is not checked out → asked where; worktree leaves this checkout alone.
    await run(
      (items) => items.find((i) => i.pr?.id === 8),
      (items) => items.find((i) => i.id === 'worktree'),
    );
    assert.match(asked[1], /where should PR #8 open/);
    const wt = opened[0];
    assert.equal(path.dirname(wt), worktrees);
    assert.deepEqual(opened, [wt]);
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8' }).trim(), sha('origin/other'));
    st = savedIn(wt);
    assert.deepEqual([st.kind, st.pr.id, st.branch, st.baseRef], ['pr', 8, undefined, 'origin/main']);
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'feature', 'this checkout did not move');
    assert.deepEqual([st.key, keysIn(wt)], [pr8, [pr8]]);
    assert.equal(savedIn(root).baseRef, 'origin/other', 'the review in this window is untouched');
    ok('a PR on another branch opens in a worktree at the PR head; this checkout and its review are untouched');

    // Typing a PR number finds PRs that are not in the list.
    await run(
      (_items, o) => o.dynamic!('#8'),
      (items) => items.find((i) => i.id === 'worktree'),
    );
    assert.deepEqual(opened, [wt, wt]);
    ok('typing a PR number looks that PR up; an existing worktree is reused');

    // The second head deletes c.ts. Git must not overwrite the reviewer's edit.
    {
      const key = currentIn(wt);
      const dir = reviewIn(wt);
      const state = path.join(dir, 'state.json');
      const notes = path.join(dir, 'agent.jsonl');
      const edit = path.join(wt, 'c.ts');
      const old = fs.readFileSync(state);
      const oldText = fs.readFileSync(edit);
      const head = sha('origin/other');
      git('update-ref', 'refs/decompr/' + key, head);
      fs.writeFileSync(state, JSON.stringify({ ...savedIn(wt), head,
        threads: [{ id: 'd1' }], comments: [{ id: 'c1', threadId: 'd1', body: 'keep me', ts: 1 }],
        viewed: { 'c.ts': { hash: 'old', head } },
        agent: { integration: 'fake', cli: 'test', root: wt, started: true, handle: 'fake', identity: 'original' },
      }));
      fs.writeFileSync(notes, '{"body":"keep this finding"}\n');
      fs.writeFileSync(edit, 'local edit\n');
      const snapshot = () => [currentIn(root), currentIn(wt), pinOf(key), ...[edit, state, notes].map(f => fs.readFileSync(f, 'utf8')),
        execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8' }).trim()];
      const before = snapshot();
      const count = opened.length;
      const n = errors.length;
      openPrs[1].headSha = sha('feature');
      expectError = true;
      let ended = 0;
      over = { endAgent: async () => { ended++; } };
      await run((_items, o) => o.dynamic!('#8'), items => items.find(i => i.id === 'worktree'));
      assert.equal(opened.length, count, 'refused checkout must not open the wrong worktree');
      assert.match(errors[n], /uncommitted|local changes/i);
      errors.length = n;
      assert.deepEqual(snapshot(), before);
      assert.equal(ended, 0);
      expectError = false;
      over = {};
      openPrs[1].headSha = head;
      fs.writeFileSync(state, old);
      fs.writeFileSync(notes, '');
      fs.writeFileSync(edit, oldText);
      ok('a conflicting PR update preserves HEAD, local edits, review files, pointers, pin and agent');

      const checkout = (sha: string) => execFileSync('git', ['checkout', '-q', '--detach', sha], { cwd: wt });
      checkout(sha('feature'));
      expectError = true;
      const row: Choose = items => items.find(i => i.saved?.key === key);
      await run(row);
      await run((items, o) => o.button!(row(items, o)));
      assert.equal(opened.length, count);
      assert.equal(errors.length, n + 2);
      assert.ok(errors.slice(n).every(message => message.includes('Cannot verify')));
      assert.deepEqual(fs.readFileSync(state), old);
      assert.equal(pinOf(key), head);
      errors.length = n;
      expectError = false;
      checkout(head);
      ok('resume and archive refuse an externally switched worktree without changing its review or pin');
    }

    // A branch that only exists on origin, switching this checkout to it.
    // The review on screen has an agent at work in these files, so the switch asks first. Cancel leaves everything as it was.
    const toOther: Choose[] = [(items) => items.find((i) => i.branch?.name === 'other'), (items) => items.find((i) => i.attach), (items) => items.find((i) => i.id === 'switch')];
    try {
      over = { working: () => 'w1:t9' };
      confirms.length = 0;
      agree = false;
      await run(...toOther);
      assert.deepEqual(confirms, ['The review agent (w1:t9) is working. Switching branches changes the files under it.']);
      assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'feature', 'Cancel: the checkout did not move');
      assert.deepEqual([api.session()?.key, currentIn(root)], [featureOther, featureOther]);
      agree = true;
      await run(...toOther);
      assert.equal(confirms.length, 2);
      ok('leaving a branch whose review has an agent at work asks first; Cancel changes nothing');
    } finally {
      agree = true;
      over = {};
    }
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'other');
    st = savedIn(root);
    assert.deepEqual([st.kind, st.pr.id, st.branch, st.baseRef], ['pr', 8, 'other', 'origin/main']);
    // PR #8 was reviewed in a worktree before. There is one review of it, and it came to where it is open now.
    assert.deepEqual([currentIn(root), keysIn(root), keysIn(wt)], [pr8, [featureOther, pr7, pr8], []]);
    const switched = await until('the review on the switched branch', () => (api.session()?.state.branch === 'other' ? api.session() : undefined));
    assert.deepEqual(switched.changed.map((f) => `${f.status} ${f.path}`), ['A c.ts']);
    ok('a branch on origin only: switching checks it out here and reviews it in place');

    // Any two commits. The newer one is what is checked out: reviewed here, against the older commit itself.
    typed.push('HEAD', 'main');
    await run((items) => items.find((i) => i.compare));
    assert.deepEqual(asked.slice(1), ['Start Review: review the code as of…', 'Start Review: compare HEAD with…']);
    st = savedIn(root);
    assert.deepEqual([st.kind, st.pr, st.branch, st.baseRef, st.mergeBase], ['branch', undefined, 'other', 'main', sha('main')]);
    const compared = await until('the review of two commits', () => (api.session()?.state.baseRef === 'main' ? api.session() : undefined));
    assert.deepEqual(compared.changed.map((f) => `${f.status} ${f.path}`), ['A c.ts']);
    assert.equal(compared.canPromote, false);
    // The newer one is somewhere else: a worktree at that commit, compared with the older one.
    opened.length = 0;
    typed.push('feature', sha('main'));
    await run((items) => items.find((i) => i.compare));
    const at = opened[0];
    assert.deepEqual(opened, [at]);
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: at, encoding: 'utf8' }).trim(), sha('feature'));
    assert.deepEqual([savedIn(at).mergeBase, savedIn(at).branch], [sha('main'), undefined]);
    assert.equal(savedIn(root).baseRef, 'main', 'the review in this window is untouched');
    const twoCommits = keyFor(['commits', sha('main'), sha('other')]);
    assert.deepEqual([currentIn(root), savedIn(at).key], [twoCommits, keyFor(['commits', sha('main'), sha('feature')])]);
    ok('two commits or refs can be reviewed: here when the newer one is checked out, in a worktree at it otherwise');

    // ---- Several reviews saved in one folder.
    // The checkout moves to a branch: the saved review of that branch comes on screen, the one opened last if there are several.
    assert.deepEqual(keysIn(root), [featureOther, twoCommits, pr7, pr8].sort());
    await until('the review on screen to be pinned', () => pinOf(twoCommits) === sha('HEAD'));
    git('checkout', '-q', 'feature');
    await api.sync();
    await until('the review of the branch now checked out', () => api.session()?.key === featureOther);
    assert.equal(currentIn(root), featureOther);
    git('checkout', '-q', 'other');
    await api.sync();
    await until('the review last open on the other branch', () => api.session()?.key === twoCommits);
    ok('switching branches brings up the saved review of the branch checked out: the one opened last when there are several');

    // A saved review of another branch, picked in Start Review: the checkout switches to its branch. Uncommitted files stop it.
    const pick7: Choose = (items) => items.find((i) => i.saved?.key === pr7);
    fs.writeFileSync(file('scratch.txt'), 'work in progress\n');
    expectError = true;
    await run(pick7);
    expectError = false;
    assert.deepEqual(errors, ['This checkout has 1 uncommitted file. Commit, stash or discard it, then switch to feature.']);
    assert.deepEqual([git('rev-parse', '--abbrev-ref', 'HEAD').trim(), api.session()?.key], ['other', twoCommits]);
    fs.rmSync(file('scratch.txt'));
    await run(pick7);
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'feature');
    const again = await until('the saved PR review on its branch', () => (api.session()?.key === pr7 ? api.session() : undefined));
    assert.ok(again.thread(keep)?.comments.some((c) => c.body === 'Keep this while I look at something else'));
    ok('a saved review of another branch opens after switching to its branch; uncommitted files stop the switch');

    // A review opened again at one commit says so at the top of the whole guide. (Such a review opens in a worktree,
    // which is another window, so here the review on screen is told it is one.)
    await vscode.commands.executeCommand('decompr.openGuide');
    await until('the whole guide of a review that follows its branch', () => api.panel.shown.asOf === null);
    again.state.asOf = sha('HEAD');
    again.rebuild();
    assert.equal(api.panel.model?.review, pr7);
    await until('the whole guide to say it is shown as it was', () => api.panel.shown.asOf === `Shown as it was at ${sha('HEAD').slice(0, 7)}`);
    again.state.asOf = undefined;
    again.rebuild();
    await until('the line to go', () => api.panel.shown.asOf === null);
    ok('the whole guide of a review opened again at one commit says which commit it is shown at');

    // Only an archived review can be deleted. One on screen is being looked at, and End Review puts it away again, still archived.
    // (Looking opens a worktree in another window too, so here the review on screen is told it is archived.)
    await vscode.commands.executeCommand('decompr.delete');
    assert.ok(keysIn(root).includes(pr7), 'a review that is not archived is not deleted');
    again.state.archived = Date.now();
    again.save();
    await api.putAway();
    assert.notEqual(api.session()?.key, pr7, 'it is off screen');
    assert.ok(savedIn(root, pr7).archived > 0, 'and still archived');
    await run(archiveRow, archivedReview(pr7), (items) => items.find((i) => i.id === 'resume'));
    await until('the review back from the archive', () => api.session()?.key === pr7);
    assert.equal(savedIn(root).archived, undefined);
    ok('a review that is not archived is not deleted; an archived one on screen is put away by End Review and stays archived');

    // ---- An archived review: looked at as it was, resumed, and archived again once its worktree is not needed.
    // PR #8 was last seen at the tip of its branch, which is still there. Archived from its row with no agent to end, it asks nothing.
    await until('the review of PR #8 to be pinned', () => pinOf(pr8) === sha('other'));
    const wasOn = api.session()!.key;
    confirms.length = 0;
    await run((items, o) => o.button!(items.find((i) => i.saved?.key === pr8)));
    assert.deepEqual(confirms, [], 'archiving loses nothing, so nothing is asked');
    assert.ok(savedIn(root, pr8).archived > 0);
    // Looked at: a worktree at the commit it last saw, in another window. It stays archived, and keeps the name of its branch.
    opened.length = 0;
    let howList: string[] = [];
    await run(archiveRow, archivedReview(pr8), (items) => {
      howList = items.map((i) => `${i.label} | ${i.detail}`);
      return items.find((i) => i.id === 'look');
    });
    assert.deepEqual(howList, [
      `$(history) Look at it as it was | Opens a worktree at ${sha('other').slice(0, 7)}, the commit it last saw, in a new window. It stays archived.`,
      '$(debug-continue) Resume it | Takes it out of the archive and puts it back on screen, where it was left, with its drafts.',
    ]);
    assert.deepEqual(opened, [wt]);
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8' }).trim(), sha('other'));
    st = savedIn(wt);
    assert.deepEqual([st.key, st.asOf, st.branch, st.closed, st.agent, st.archived > 0], [pr8, sha('other'), 'other', false, undefined, true]);
    assert.ok(!keysIn(root).includes(pr8), 'the review went to the worktree: it is in one place');
    assert.deepEqual([api.session()?.key, currentIn(root)], [wasOn, wasOn], 'the review in this window is untouched');
    ok('an archived review is looked at in a worktree at the commit it last saw; it stays archived, and this checkout is untouched');

    // Resumed, it is a saved review again, where it was left: here that is the worktree it was looked at in.
    let lookedRow = '';
    await run(
      archiveRow,
      (items) => {
        const row = items.find((i) => i.saved?.key === pr8);
        lookedRow = labels([row])[0];
        return row;
      },
      (items) => items.find((i) => i.id === 'resume'),
    );
    assert.match(lookedRow, new RegExp(`^\\$\\(archive\\) PR #8 Change other \\| archived .* {2}· {2}other → main {2}· {2}0 drafts {2}· {2}in a worktree {2}· {2}as it was at ${sha('other').slice(0, 7)}$`));
    // (Git names the worktree by its real path, which is how a review saved there is found.)
    assert.deepEqual(opened.map((p) => fs.realpathSync(p)), [fs.realpathSync(wt), fs.realpathSync(wt)]);
    assert.deepEqual([savedIn(wt).archived, savedIn(wt).closed], [undefined, false]);
    ok('resuming an archived review takes it out of the archive and opens it where it was left');

    // Archived again from this window, it has that worktree to itself, so removing the worktree is offered. The review is kept.
    confirms.length = 0;
    await run((items, o) => o.button!(items.find((i) => i.saved?.key === pr8)));
    assert.equal(confirms.length, 1);
    assert.match(confirms[0], /^Archived the review of PR #8 Change other\. Its worktree, .*repo-pr-8-.*, is not needed to keep it\. Remove the worktree\?$/);
    assert.ok(!fs.existsSync(wt), 'the worktree is gone');
    assert.ok(savedIn(root, pr8).archived > 0, 'the archived review is kept, in the main folder');
    assert.equal(pinOf(pr8), sha('other'), 'with its pin');
    ok('archiving a review that has a worktree to itself offers to remove the worktree; the review is kept in the main folder');

    // ---- A review whose branch is gone.
    git('checkout', '-q', '-b', 'gone', 'feature');
    fs.writeFileSync(file('d.ts'), 'only on the branch that goes away\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'last commit of a branch that is deleted');
    const goneSha = sha('HEAD');
    await run(
      (items) => items.find((i) => i.branch?.name === 'gone'),
      (items) => items.find((i) => i.ref === 'origin/main'),
    );
    const goneKey = branchKey('gone', 'main');
    const leaving = await until('the review of the branch that will go', () => (api.session()?.key === goneKey ? api.session() : undefined));
    const lastWord = leaving.newThread('d.ts', [1, 1]);
    leaving.addComment(lastWord, 'Written before the branch was deleted');
    leaving.rebuild();
    await until('its commit to be pinned', () => pinOf(goneKey) === goneSha);
    // The branch is merged elsewhere and deleted, and git clears out everything nothing points at.
    git('checkout', '-q', 'feature');
    await api.sync();
    git('branch', '-q', '-D', 'gone');
    git('reflog', 'expire', '--expire=now', '--all');
    git('gc', '-q', '--prune=now');
    execFileSync('git', ['cat-file', '-e', `refs/decompr/${goneKey}^{commit}`], { cwd: root });
    opened.length = 0;
    let goneRow = '';
    await run((items) => {
      const row = items.find((i) => i.saved?.key === goneKey);
      goneRow = labels([row])[0];
      return row;
    });
    assert.match(goneRow, /gone against origin\/main \| 1 draft {2}· {2}open .* {2}· {2}branch is gone$/);
    const asItWas = opened[0];
    assert.deepEqual(opened, [asItWas]);
    const inTree = (...args: string[]) => execFileSync('git', args, { cwd: asItWas, encoding: 'utf8' }).trim();
    assert.equal(inTree('rev-parse', 'HEAD'), goneSha);
    // The review went with it: one review, in one place, shown as it was at that commit and with no agent.
    assert.ok(!keysIn(root).includes(goneKey));
    st = savedIn(asItWas);
    assert.deepEqual([st.key, st.asOf, st.branch, st.agent, st.closed], [goneKey, goneSha, undefined, undefined, false]);
    assert.deepEqual(st.comments.map((c: any) => c.body), ['Written before the branch was deleted']);
    assert.deepEqual(inTree('diff', '--name-status', st.mergeBase).split('\n'), ['M\ta.ts', 'A\tb.ts', 'A\td.ts', 'D\told.ts']);
    assert.equal(api.session()?.key, pr7, 'the review in this window is untouched');
    ok('a saved review whose branch was deleted opens in a worktree at its pinned commit, with its files and drafts, after git gc');

    // Removing that worktree keeps the review: it goes back to the main folder, and is listed as it was.
    assert.deepEqual(await removeWorktree(root, asItWas), [goneKey]);
    assert.ok(!fs.existsSync(asItWas), 'the worktree is gone');
    assert.deepEqual(savedIn(root, goneKey).comments.map((c: any) => c.body), ['Written before the branch was deleted']);
    let keptRow = '';
    await run((items, o) => {
      const row = items.find((i) => i.saved?.key === goneKey);
      keptRow = labels([row])[0];
      return o.button!(row);
    });
    assert.match(keptRow, new RegExp(`as it was at ${goneSha.slice(0, 7)}`));
    // That button archived it. Deleted from the archived reviews, it is gone with its pin; the list comes back for the next one, and is dismissed.
    assert.ok(savedIn(root, goneKey).archived > 0);
    let leftInArchive: string[] = [];
    await run(archiveRow, (items, o) => o.button!(items.find((i) => i.saved?.key === goneKey)), (items) => {
      leftInArchive = items.map((i) => i.saved.key);
      return null;
    });
    assert.deepEqual(leftInArchive, [pr8], 'the other archived review is still listed');
    assert.ok(!keysIn(root).includes(goneKey));
    assert.equal(pinOf(goneKey), '');
    ok('removing a review worktree keeps its reviews in the main folder; one archived and then deleted there loses its pin');

    // ---- With no guide, the changed files are listed as folders and files: in the DecomPR list and in the whole guide.
    git('checkout', '-q', '-b', 'tree', 'feature');
    for (const p of ['src/app/core/auth/login.ts', 'src/app/shell.ts', 'src/lib/util.ts', 'docs/notes.md']) {
      fs.mkdirSync(path.dirname(file(p)), { recursive: true });
      fs.writeFileSync(file(p), `${p}\n`);
    }
    git('add', '-A');
    git('commit', '-q', '-m', 'files in folders');
    await run(
      (items) => items.find((i) => i.branch?.name === 'tree'),
      (items) => items.find((i) => i.ref === 'origin/main'),
    );
    const inFolders = await until('the review of the branch with folders', () => (api.session()?.key === branchKey('tree', 'main') && api.session()!.changed.length === 7 ? api.session() : undefined));
    /** The folders and files of the list, each row as its label and what follows it, set in by its depth. */
    const outline = (nodes: any[], depth = 0): string[] =>
      nodes
        .filter((n) => n.kind === 'folder' || n.kind === 'file')
        .flatMap((n) => {
          const it = api.tree.getTreeItem(n);
          return [`${'  '.repeat(depth)}${it.label}${it.description ? ` | ${it.description}` : ''}`, ...outline(api.tree.getChildren(n), depth + 1)];
        });
    // A chain of folders that hold only the next one is one row. A file under its folder does not say the folder again.
    assert.deepEqual(outline(api.tree.getChildren()), [
      'a.ts | modified',
      'b.ts | added',
      'docs | 0/1',
      '  notes.md | added',
      'old.ts | deleted',
      'src | 0/3',
      '  app | 0/2',
      '    core/auth | 0/1',
      '      login.ts | added',
      '    shell.ts | added',
      '  lib | 0/1',
      '    util.ts | added',
    ]);
    const srcRow = api.tree.getTreeItem(api.tree.getChildren().find((n) => n.kind === 'folder' && n.dir.dir === 'src')!);
    assert.deepEqual([srcRow.id, srcRow.collapsibleState, srcRow.iconPath], ['folder:src', vscode.TreeItemCollapsibleState.Expanded, vscode.ThemeIcon.Folder]);
    // A folder counts the files viewed under it, however deep.
    inFolders.setViewed('src/app/core/auth/login.ts', true);
    assert.deepEqual(outline(api.tree.getChildren()).filter((r) => /\d\/\d/.test(r)), ['docs | 0/1', 'src | 1/3', '  app | 1/2', '    core/auth | 1/1', '  lib | 0/1']);
    ok('with no guide the DecomPR list shows the changed files as folders and files, each folder with its viewed count');

    // The whole guide lists them the same way, and reads them in that order.
    await vscode.commands.executeCommand('decompr.openGuide');
    await until('guide to open without the duplicate file tree', () => api.panel.visible && api.panel.shown.folders === null);
    api.panel.click('.sec button[data-act="sec"]');
    await until('the whole guide to list the folders', () => api.panel.shown.folders === 'docs 0 of 1 | src 1 of 3 | app 1 of 2 | core/auth 1 of 1 | lib 0 of 1');
    assert.deepEqual(api.panel.model?.order, ['a.ts', 'b.ts', 'docs/notes.md', 'old.ts', 'src/app/core/auth/login.ts', 'src/app/shell.ts', 'src/lib/util.ts']);
    assert.equal(api.panel.model?.sections.length, 1);
    // Each level is drawn one step further in than the one above it. The rows, top to bottom:
    // a.ts, b.ts, docs, notes.md, old.ts, src, app, core/auth, login.ts, shell.ts, lib, util.ts.
    assert.equal(api.panel.shown.inset, '11 11 11 27 11 11 27 43 59 43 27 43');
    ok('with no guide the whole guide lists the changed files under their folders, each folder with its viewed count');

    // A click on a folder shuts it, with everything under it, and another opens it again. The rest of the page stays as it was.
    api.panel.click('.d[data-dir="src"]');
    await until('the folder to shut', () => api.panel.shown.folders === 'docs 0 of 1 | src 1 of 3');
    assert.equal(api.panel.shown.inset, '11 11 11 27 11 11');
    api.panel.click('.d[data-dir="src/app"]'); // not on the page while its folder is shut: nothing happens
    api.panel.click('.d[data-dir="src"]');
    await until('the folder to open again', () => api.panel.shown.folders === 'docs 0 of 1 | src 1 of 3 | app 1 of 2 | core/auth 1 of 1 | lib 0 of 1');
    // A file's check box under a folder marks it viewed, and the folder counts it.
    api.panel.click('input[data-view="docs/notes.md"]');
    await until('the folder to count the file', () => /^docs 1 of 1 \| /.test(api.panel.shown.folders ?? ''));
    assert.equal(inFolders.isViewed('docs/notes.md'), true);
    // The open file's row is marked where it sits in the tree.
    await vscode.commands.executeCommand('decompr.openAt', 'src/app/shell.ts');
    await until('the open file to be marked under its folder', () => api.panel.shown.cur === 'src/app/shell.ts');
    ok('in the whole guide a folder shuts and opens on a click, a file under it is marked viewed from its check box, and the open file is marked');
    const navigator = (await api.browse({ ui, forgeFor }))!;
    await until('comparison actions in the navigator', () => navigator.navShown?.count);
    const head = sha('HEAD');
    fs.writeFileSync(file('local-only.ts'), 'const local = true;\n');
    const name = 'WorkspaceMembershipPermissionSynchronizationIntegrationTests.ts';
    const deep = 'src/accounts/server/tests/integration/permissions/handlers/' + name;
    fs.mkdirSync(path.dirname(file(deep)), { recursive: true });
    fs.writeFileSync(file(deep), 'const first = 1;\nconst second = 2;\n');
    script.push((items) => items.find((i) => i.ref === 'origin/main'));
    await navigator.navigator!.webview.postMessage({ type: 'click', selector: '[data-a="working"]' });
    await until('working tree review', () => api.session()?.key.startsWith('working-') && api.view.visible && api.panel.visible);
    assert.equal(api.session()?.state.mergeBase, sha('origin/main'));
    assert.match(String(api.tree.getTreeItem(api.tree.getChildren()[0]).label), /Working tree on tree against origin\/main/);
    assert.equal(api.session()?.state.pr, undefined);
    assert.equal(sha('HEAD'), head);
    assert.ok(api.session()?.changed.some((f) => f.path === 'local-only.ts'));
    const working = api.session()!;
    assert.equal(working.panelModel().title, 'Working tree on tree against origin/main');
    assert.ok(!api.tree.getChildren().some((node) => node.kind === 'uncommitted'));
    const lines = working.newThread(deep, [1, 2]);
    working.addComment(lines, '**[Low]** The rewritten test only checks the saved display name. Does it still catch the case where a sync silently changes the permissions on an existing membership?\n\nPlease check `CanManageAllWorkspaces` on the saved record before the next sync.');
    const wholeFile = working.newThread(deep, undefined);
    working.addComment(wholeFile, 'Should this file also cover the case where the member already has the requested permissions?');
    working.rebuild();
    await vscode.commands.executeCommand('decompr.openThreads');
    await until('two threads on a deeply nested file', () => api.panel.shown.results?.split(' ').length === 2);
    api.panel.typeInto('search', 'saved display name');
    await until('the matched text appears in the collapsed preview', () => api.panel.shown.match === 'saved display name');
    await until('the filename and line range appear together', () => api.panel.shown.filename === name + ':1–2');
    assert.equal(api.panel.shown.overflow, false);
    api.panel.click('.result');
    await until('the long comment expands', () => api.panel.shown.conversation === lines);
    assert.equal(api.panel.shown.overflow, false);
    api.panel.typeInto('search', 'requested permissions');
    await until('no line suffix for the whole file', () => api.panel.shown.filename === name);
    assert.equal(api.panel.shown.overflow, false);
    for (let i = 0; i < 60; i++) working.addComment(working.newThread(deep, [1, 1]), 'Find this review comment ' + i);
    working.rebuild();
    api.panel.typeInto('search', 'find this review comment');
    await until('first batch of matches', () => api.panel.shown.results?.split(' ').length === 50);
    api.panel.click('[data-act="more"]');
    await until('remaining matches', () => api.panel.shown.results?.split(' ').length === 60);
    ok('long filenames, optional ranges and formatted comments fit the thread list and expanded row');
    await api.archive();
    await until('archive returns to the navigator', () => navigator.navigator?.visible && !api.panel.visible && !api.session());
    await api.sync();
    assert.equal(api.session(), undefined, 'another saved comparison on this branch stays off screen');
    ok('working tree comparison uses the remote tip, includes local files and returns to browse on archive');
    // Local GitHub-style pull refs exercise both same-repo and fork checkout without network access.
    {
      const dir = path.join(path.dirname(root), 'github');
      git('clone', '-q', '--local', root, dir);
      const remote = parseRemote('https://github.com/example/widgets')!;
      const heads = [sha('feature'), sha('main')];
      const open: string[] = [];
      const deps: StartDeps = {
        ui: { ...ui, openFolder: async p => { open.push(p); }, error: message => assert.fail(message) },
        forgeFor: async () => ({ forge: { ...forge, kind: 'github' }, remote }),
        beforeReplace: async () => assert.fail('unexpected replacement'), working: () => undefined,
        endAgent: async () => assert.fail('unexpected cleanup'), archive: async () => assert.fail('unexpected archive'),
        remove: async () => assert.fail('unexpected deletion'), log: () => {},
      };
      for (const [index, headSha] of heads.entries()) {
        const id = 100 + index;
        git('update-ref', 'refs/pull/' + id + '/head', headSha);
        const pr = { ...fakePr(id, 'feature'), fork: index === 1, headSha };
        if (!pr.fork) script.push(items => items.find(i => i.id === 'worktree'));
        await startReview(deps, dir, pr);
        assert.equal(open.length, index + 1);
        assert.equal(savedIn(open[index]).pr.headSha, headSha);
        assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: open[index], encoding: 'utf8' }).trim(), headSha);
      }
      assert.notEqual(open[0], open[1]);
      assert.equal(fs.existsSync(path.join(dir, '.decompr')), false);
      ok('GitHub same-repository and fork PRs use separate verified worktrees at the requested pull refs');
    }

    // A separate clone uses a fake transport. No real account or network is involved.
    {
      const dir = path.join(path.dirname(root), 'posting');
      git('clone', '-q', '--local', root, dir);
      const url = 'https://github.com/example/widgets';
      execFileSync('git', ['remote', 'set-url', 'origin', url], { cwd: dir });
      const remote = parseRemote(url)!;
      const pr = { ...fakePr(7, 'feature'), headSha: head };
      const identity = prIdentity(remote, 7);
      const key = keyFor(identity);
      Session.init(dir, newState({ key, identity, kind: 'pr', remote, pr, baseRef: 'main', mergeBase: sha('main') }));
      let requests = 0;
      let failRefresh = false;
      const auth = { fetch: async (_kind: string, url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          requests++;
          failRefresh = true;
          return Response.json({});
        }
        if (failRefresh) throw new Error('refresh offline');
        if (url.includes('/comments')) return Response.json(url.includes('/issues/') ? [] : [{ id: 12, body: 'Question' }]);
        return Response.json({ number: 7, head: { ref: 'feature', sha: head }, base: { ref: 'main' } });
      } } as Auth;
      const session = new Session(dir, auth, new AgentRegistry(() => ''), () => {}, 'test');
      try {
        await session.refreshForge();
        session.rebuild();
        let decisions = 0;
        session.confirmPost = async () => { decisions++; return false; };
        await Promise.all([session.replyOnPr('f12', 'draft'), session.replyOnPr('f12', 'draft')]);
        assert.deepEqual([decisions, requests, savedIn(dir).comments.length], [1, 0, 1]);
        const draft = session.state.comments[0];
        session.confirmPost = async () => {
          session.editComment(draft.id, 'revised');
          return true;
        };
        await assert.rejects(session.promote('f12', draft.id), /changed/);
        assert.equal(savedIn(dir).comments[0].body, 'revised');
        assert.equal(requests, 0);
        session.confirmPost = async () => true;
        await session.replyOnPr('f12', 'revised');
        assert.deepEqual([requests, savedIn(dir).comments.length], [1, 0]);
        await assert.rejects(session.promote('f12', draft.id), /changed/);
        assert.equal(requests, 1);
        ok('a double-clicked reply keeps one draft, edits invalidate confirmation, and refresh failure does not resend');
      } finally {
        session.dispose();
      }
    }
    steps.push('ALL PASSED');
  } catch (e) {
    steps.push(`FAIL ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    throw e;
  } finally {
    fs.writeFileSync(resultFile, steps.join('\n') + '\n');
    if (terminal) {
      for (const args of [['keep', terminal, '--off'], ['kill', terminal]]) {
        try {
          hc(...args);
        } catch {
          /* already ended */
        }
      }
      try {
        hc('rm', terminal);
      } catch {
        /* nothing to remove */
      }
    }
  }
}
