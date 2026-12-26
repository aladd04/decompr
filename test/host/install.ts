// Two editor launches per trial. The only runtime imports are VS Code and Node.
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Api } from '../../src/extension';

async function until<T>(label: string, read: () => T | undefined | false): Promise<T> {
  for (let i = 0; i < 150; i++) {
    const value = read();
    if (value) return value;
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + label);
}

export async function run() {
  const step = process.env.DECOMPR_STEP!;
  const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
  const work = path.dirname(root);
  const id = 'aladd04.decompr';
  const ext = vscode.extensions.getExtension<Api>(id);
  assert.ok(ext);
  assert.equal(path.dirname(ext.extensionPath), path.join(work, 'extensions'));
  const config = vscode.workspace.getConfiguration('decompr');
  assert.equal(config.get('hcPath'), path.join(work, 'no-hc'));
  const file = 'retry.js';
  const draft = 'Does the retry budget allow three attempts?';
  const first = step === 'fresh';
  assert.equal(fs.existsSync(path.join(root, '.decompr')), !first);
  await vscode.commands.executeCommand('decompr.start');
  const api = await ext.activate();
  const registered = new Set(await vscode.commands.getCommands(true));
  for (const { command } of ext.packageJSON.contributes.commands) assert.ok(registered.has(command), command);
  assert.equal(api.session(), undefined);
  const browser = (await api.browse())!;
  const click = (selector: string) => browser.navigator!.webview.postMessage({ type: 'click', selector });
  if (first) {
    assert.equal(config.get('defaultAgent'), '');
    await until('local review shortcut', () => browser.navShown?.localStart);
    assert.equal(browser.navShown?.error, '');
    await click('.localStart button');
    // HEAD is the first entry in the real comparison picker.
    await delay(800);
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
    const s = await until('working tree review', () => api.session());
    assert.equal(s.state.baseRef, 'HEAD');
    assert.match(s.title, /^Working tree.* against HEAD$/);
    assert.ok(!api.tree.getChildren().some((node) => node.kind === 'uncommitted'));
    const tab = await until('native diff', () => {
      const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
      return input instanceof vscode.TabInputTextDiff && input;
    });
    assert.equal(tab.modified.fsPath, path.join(root, file));
    const thread = api.threads.controller.createCommentThread(tab.modified, new vscode.Range(0, 0, 0, 0), []);
    await vscode.commands.executeCommand('decompr.thread.draft', { thread, text: draft });
    s.setViewed(file, true);
    assert.equal(s.state.agent, undefined);
    await config.update('defaultAgent', 'Codex', vscode.ConfigurationTarget.Global);
    await api.pause();
    await until('review to pause', () => !api.session());
  } else {
    await until('local navigator', () => browser.navShown?.localStart);
    await click('[data-a="saved"]');
    await until('saved review', () => browser.navShown?.reviews === 1);
    await click('[data-a="resume"]');
    const s = await until('resume after restart', () => api.session());
    await until('restored changed files', () => s.changed.length > 0);
    assert.equal(s.isViewed(file), true);
    assert.equal(s.state.agent, undefined);
    // Check the clipboard payload without overwriting the user's clipboard.
    const markdown = s.draftsMarkdown();
    assert.equal(markdown.count, 1);
    assert.ok(markdown.text.includes(draft) && markdown.text.includes('retry.js:1'));
    assert.equal(config.get('defaultAgent'), 'Codex');
  }
  fs.writeFileSync(path.join(work, step + '.ok'), 'ok   ' + step + ' · ' + id + ' ' + ext.packageJSON.version + '\n');
}
