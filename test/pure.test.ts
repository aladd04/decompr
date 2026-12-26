import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { locate, relocate } from '../src/anchor';
import { agentInstructions } from '../src/agentGuide';
import { LARGE, asksForFix, buildDismissedLine, buildGuideRequest, buildPreamble, buildReviewMarkdown, buildSectionReview, buildThreadMessage, buildUpdateRequest, isLarge } from '../src/agentText';
import { fileTree, isDir, treeFiles, type TreeEntry } from '../src/fileTree';
import { createForge, ForgeError, type Forge } from '../src/forge';
import { confirmAndPost, type Post } from '../src/posting';
import { parseHunks, previewDiff, previewFiles } from '../src/prPreview';
import { checkManaged, managedWorktrees, removeManaged, worktreeAt, worktreePath } from '../src/worktrees';
import { checkoutBranch, checkoutFile, parseNumstat, pin, pinned, unpin } from '../src/git';
import { layout, matchesPattern, placeStep } from '../src/guide';
import { spaceIdFor } from '../src/herdrApp';
import { atShell, isAgent } from '../src/hc';
import { ago, buildThreads, dismissedEntries, draftCount, keyFor, matchingReview, prIdentity, type ReviewIdentity, newState, reviewForBranch, reviewName, unanswered, whyHidden, type State } from '../src/model';
import { buildPanelModel } from '../src/panelModel';
import { parseRemote } from '../src/remote';
import { parseReviewFile } from '../src/reviewFile';
import { KINDS, RECOMMENDATIONS } from '../src/reviewTypes';
import { agentFile, archiveReview, clearCurrent, deleteReview, moveReview, prepareReviewDir, readCurrent, reviewDir, savedReviews, stateFile, writeCurrent } from '../src/store';

function sampleState(init: Pick<State, 'kind' | 'branch' | 'pr' | 'baseRef' | 'mergeBase'>) {
  const identity: ReviewIdentity = init.kind === 'pr'
    ? prIdentity(undefined, init.pr?.id ?? 1)
    : ['branch', init.branch ?? 'feature', init.baseRef];
  return newState({ ...init, identity, key: keyFor(identity) });
}

test('settings, commands and review activation share the DecomPR namespace', () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));
  const { configuration, commands, menus, keybindings } = manifest.contributes;
  assert.deepEqual(manifest.activationEvents, ['workspaceContains:.decompr/current']);
  for (const key of Object.keys(configuration.properties)) assert.ok(key.startsWith('decompr.'), key);
  assert.equal(configuration.properties['decompr.worktreeDir'].default, '~/.decompr/worktrees');
  const ids = new Set(commands.map((c: { command: string }) => c.command));
  assert.equal(ids.size, commands.length);
  for (const { command } of commands) assert.ok(command.startsWith('decompr.'), command);
  for (const { command } of [...Object.values(menus).flat(), ...keybindings]) assert.ok(ids.has(command), command);
});

test('the manifest, lockfile and latest changelog entry describe the same release', () => {
  const root = path.resolve(__dirname, '../..');
  const read = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
  const manifest = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.name, manifest.name);
  assert.equal(lock.packages[''].name, manifest.name);
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[''].version, manifest.version);
  assert.equal(lock.packages[''].license, manifest.license);
  const headings = read('CHANGELOG.md').match(/^## .+$/gm) ?? [];
  assert.equal(headings[0], '## [Unreleased]');
  assert.equal(headings.filter((h) => h === '## [Unreleased]').length, 1);
  assert.equal(headings[1]?.split(' - ')[0], `## [${manifest.version}]`);
  assert.match(headings[1], / - \d{4}-\d{2}-\d{2}$/);
});

test('the packaged README preserves the image descriptions and uses public PNGs', () => {
  const root = path.resolve(__dirname, '../..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'decompr-readme-'));
  try {
    const output = path.join(tmp, 'README.md');
    execFileSync(process.execPath, [path.join(root, 'scripts/vscode-readme.js'), output]);
    const images = (file: string) => [...fs.readFileSync(file, 'utf8').matchAll(/!\[([^\]]*)\]\(([^)]+)\)/g)];
    const source = images(path.join(root, 'README.md'));
    const packaged = images(output);
    assert.ok(source.length > 1);
    assert.deepEqual(packaged.map(m => m[1]), source.map(m => m[1]));
    for (const [, alt, url] of packaged) {
      assert.ok(alt.trim());
      assert.match(url, /^https:\/\/raw\.githubusercontent\.com\/aladd04\/decompr\/main\/docs\/images\/[\w-]+\.png$/);
      const bytes = fs.readFileSync(path.join(root, 'docs/images', path.basename(url)));
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Activity Bar and Git toolbar offer DecomPR even without an active review', () => {
  const root = path.resolve(__dirname, '../..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const { menus, views, viewsContainers } = manifest.contributes;
  const browser = viewsContainers.activitybar.find((entry: { id: string }) => entry.id === 'decompr-browser');
  assert.equal(browser.title, manifest.displayName);
  assert.ok(fs.existsSync(path.join(root, manifest.icon)));
  assert.ok(fs.existsSync(path.join(root, browser.icon)));
  assert.deepEqual(views[browser.id].map(({ id, when }: { id: string; when: string }) => [id, when]), [
    ['decompr.navigator', '!decompr.reviewing'],
    ['decompr.files', 'decompr.reviewing'],
  ]);
  assert.deepEqual(views['decompr-guide'].map(({ id, when }: { id: string; when: string }) => [id, when]), [
    ['decompr.guidePanel', 'decompr.reviewing'],
    ['decompr.filePanel', 'decompr.reviewing && !decompr.threads'],
  ]);
  assert.ok(menus['scm/title'].some((item: { command: string; when: string }) =>
    item.command === 'decompr.start' && item.when === 'scmProvider == git'));
  assert.ok(!views.scm?.some((item: { id: string }) => item.id === 'decompr.files'));
});

test('PR preview fetches only missing objects, compares committed blobs from the merge base and leaves checkout and refs alone', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const upstream = path.join(dir, 'upstream');
  const repo = path.join(dir, 'local');
  fs.mkdirSync(upstream);
  const run = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', ...args],
      { cwd, encoding: 'utf8' }).trim();
  const remote = (...args: string[]) => run(upstream, ...args);
  const write = (name: string, text: string) => fs.writeFileSync(path.join(upstream, name), text);
  remote('init', '-q', '-b', 'main');
  write('edit', 'before\n');
  write('delete', 'gone\n');
  write('old name', 'rename me\n');
  remote('add', '.');
  remote('commit', '-qm', 'base');
  remote('clone', '-q', '--no-local', '.', repo);
  remote('switch', '-qc', 'feature');
  write('edit', 'after\n');
  remote('mv', 'old name', 'new name');
  remote('rm', 'delete');
  write('empty', '');
  write('binary', 'a\0b');
  write('large', 'line\n'.repeat(5001));
  write('new file', 'added');
  remote('add', '.');
  remote('commit', '-qm', 'change');
  const headSha = remote('rev-parse', 'HEAD');
  remote('switch', '-q', 'main');
  write('only-on-target', 'target moved\n');
  remote('add', '.');
  remote('commit', '-qm', 'advance target');
  const targetSha = remote('rev-parse', 'HEAD');
  const pr = { id: 9, title: 'Example', description: '', url: '', sourceRef: 'feature', targetRef: 'main', headSha, targetSha };
  fs.writeFileSync(path.join(repo, 'edit'), 'local edits');
  const fetchHead = path.join(repo, '.git', 'FETCH_HEAD');
  fs.writeFileSync(fetchHead, 'preserve');
  const snapshot = () => [run(repo, 'show-ref', '--head'), run(repo, 'status', '--porcelain'), run(repo, 'diff'),
    fs.readFileSync(fetchHead, 'utf8'), fs.existsSync(path.join(repo, '.decompr'))];
  const original = snapshot();
  const files = await previewFiles(repo, 'ado', pr);
  const file = (name: string) => files.find((f) => f.path === name)!;
  const diff = (name: string) => previewDiff(repo, file(name), false);
  assert.equal(files.length, 7);
  assert.equal(file('only-on-target'), undefined);
  assert.deepEqual([file('edit').added, file('edit').deleted], [1, 1]);
  assert.deepEqual((await diff('edit')).hunks, [{ old: 1, now: 1, lines: ['-before', '+after'] }]);
  assert.deepEqual((await diff('delete')).hunks?.[0].lines, ['-gone']);
  assert.deepEqual((await diff('new file')).hunks?.[0].lines, ['+added', '\\ No newline at end of file']);
  assert.equal(file('new name').oldPath, 'old name');
  assert.match((await diff('new name')).note!, /No text changes/);
  assert.match((await diff('empty')).note!, /Empty/);
  assert.match((await diff('large')).note!, /too large/);
  assert.match((await diff('binary')).note!, /Binary/);

  remote('switch', '-q', 'feature');
  for (let i = 0; i < 12; i++) {
    fs.mkdirSync(path.join(upstream, 'folder-' + i));
    for (let j = 0; j < 5; j++) write(`folder-${i}/file-${j}.ts`, `export const id = ${i * 5 + j};\n`);
  }
  remote('add', '.');
  remote('commit', '-qm', 'fork');
  const fork = { ...pr, fork: true, sourceRef: 'not-on-origin', headSha: remote('rev-parse', 'HEAD') };
  remote('update-ref', 'refs/pull/9/head', fork.headSha);
  await assert.rejects(previewFiles(repo, 'ado', fork), /fork/);
  const largePr = await previewFiles(repo, 'github', fork);
  assert.equal(largePr.length, 67);
  const selected = largePr.find((f) => f.path === 'folder-11/file-4.ts')!;
  assert.deepEqual((await previewDiff(repo, selected, false)).hunks?.[0].lines, ['+export const id = 59;']);
  await assert.rejects(previewFiles(repo, 'github', { ...pr, headSha: '1'.repeat(40) }), /unavailable/);
  assert.deepEqual(snapshot(), original);
});

test('preview keeps hunk coordinates, empty context lines and code resembling patch headers', () => {
  assert.deepEqual(parseHunks('--- a\n+++ b\n@@ -3 +3,2 @@ fn\r\n ---\r\n+++\n@@ -12,0 +14 @@\n+\n'), [
    { old: 3, now: 3, lines: [' ---', '+++'] }, { old: 12, now: 14, lines: ['+'] },
  ]);
});

test('browser pages map direct review requests and target commits from both providers', async () => {
  const github = createForge(parseRemote('https://github.com/acme/web')!, async (url) => {
    if (url.endsWith('/user')) return Response.json({ id: 23 });
    assert.equal(new URL(url).searchParams.get('page'), '2');
    return Response.json([{ number: 3, head: { ref: 'feature', sha: 'h' }, base: { ref: 'main', sha: 'b' },
      requested_reviewers: [{ id: 23 }], draft: true }]);
  });
  const ado = createForge(parseRemote('https://dev.azure.com/acme/project/_git/web')!, async (url) => {
    if (url.includes('connectionData')) return Response.json({ authenticatedUser: { id: 'me' } });
    assert.equal(new URL(url).searchParams.get('$skip'), '50');
    return Response.json({ value: [{ pullRequestId: 3, lastMergeTargetCommit: { commitId: 'b' }, isDraft: true,
      reviewers: [{ id: 'me', vote: 0 }, { id: 'approved', vote: 10 }] }] });
  });
  for (const forge of [github, ado]) {
    const [pr] = await forge.listOpenPrs(50, 2);
    assert.equal(pr.targetSha, 'b');
    assert.equal(pr.draft, true);
    assert.deepEqual(pr.reviewers, [await forge.reviewerId()]);
  }
});

test('parseRemote: GitHub forms', () => {
  const want = { kind: 'github', host: 'github.com', owner: 'acme', repo: 'web' };
  assert.deepEqual(parseRemote('https://github.com/acme/web.git'), want);
  assert.deepEqual(parseRemote('https://github.com/acme/web'), want);
  assert.deepEqual(parseRemote('git@github.com:acme/web.git'), want);
  assert.deepEqual(parseRemote('ssh://git@github.com/acme/web.git'), want);
  assert.deepEqual(parseRemote('https://token@github.com/acme/web.git'), want);
});

test('GitHub credentials are scoped to GitHub.com for both new and saved reviews', async () => {
  assert.equal(parseRemote('git@github.acme.com:team/app.git'), undefined);
  assert.equal(parseRemote('https://github.com.example.invalid/team/app.git'), undefined);
  const remote = { kind: 'github' as const, host: 'github.acme.com', owner: 'team', repo: 'app' };
  assert.throws(() => createForge(remote, async () => assert.fail('unexpected request')), /Only github.com/);
  const forge = createForge({ ...remote, host: 'github.com' }, async (url) => {
    assert.equal(new URL(url).origin, 'https://api.github.com');
    return Response.json([]);
  });
  await forge.listOpenPrs(10);
});

test('parseRemote: Azure DevOps forms', () => {
  const want = { kind: 'ado', org: 'acme', project: 'My Project', repo: 'widgets' };
  assert.deepEqual(parseRemote('https://dev.azure.com/acme/My%20Project/_git/widgets'), want);
  assert.deepEqual(parseRemote('https://acme@dev.azure.com/acme/My%20Project/_git/widgets'), want);
  assert.deepEqual(parseRemote('git@ssh.dev.azure.com:v3/acme/My%20Project/widgets'), want);
  assert.deepEqual(parseRemote('https://acme.visualstudio.com/My%20Project/_git/widgets'), want);
  assert.deepEqual(parseRemote('https://acme.visualstudio.com/DefaultCollection/My%20Project/_git/widgets'), want);
  assert.deepEqual(parseRemote('acme@vs-ssh.visualstudio.com:v3/acme/My%20Project/widgets'), want);
  assert.deepEqual(parseRemote('https://dev.azure.com/acme/_git/solo'), { kind: 'ado', org: 'acme', project: 'solo', repo: 'solo' });
});

test('parseRemote: unknown hosts are not guessed', () => {
  assert.equal(parseRemote('https://gitlab.com/acme/web.git'), undefined);
  assert.equal(parseRemote('/local/path/repo'), undefined);
});

test('relocate: stays, moves, picks the nearest, gives up', () => {
  const file = ['a', 'b', '  target();', 'c', 'd'];
  assert.deepEqual(relocate(file, [3, 3], 'target();'), [3, 3]);
  // Two lines inserted above: the block moved down.
  assert.deepEqual(relocate(['x', 'y', ...file], [3, 3], 'target();'), [5, 5]);
  // Reindented code still matches.
  assert.deepEqual(relocate(['a', '\t\ttarget();'], [3, 3], '  target();'), [2, 2]);
  // Duplicates: nearest to where it was.
  assert.deepEqual(relocate(['dup', 'x', 'x', 'x', 'dup', 'x', 'dup'], [6, 6], 'dup'), [5, 5]);
  // Multi-line block.
  assert.deepEqual(relocate(['z', 'one', 'two', 'z'], [1, 2], 'one\ntwo'), [2, 3]);
  assert.equal(relocate(file, [3, 3], 'gone();'), undefined);
});

test('locate: lines, then file, then the whole review', () => {
  const files: Record<string, string[]> = { 'a.ts': ['one', 'two', 'three'] };
  const read = (f: string) => files[f];
  assert.deepEqual(locate({ file: 'a.ts', range: [2, 2], anchorText: 'two' }, read), { file: 'a.ts', range: [2, 2] });
  const moved = locate({ file: 'a.ts', range: [2, 2], anchorText: 'rewritten' }, read);
  assert.equal(moved.file, 'a.ts');
  assert.equal(moved.range, undefined);
  assert.match(moved.note!, /was on line 2/);
  const gone = locate({ file: 'deleted.ts', range: [4, 9], anchorText: 'x' }, read);
  assert.equal(gone.file, undefined);
  assert.match(gone.note!, /deleted\.ts, lines 4-9/);
  assert.deepEqual(locate({}, read), {});
  // No anchor text (a PR thread): keep the range but stay inside the file.
  assert.deepEqual(locate({ file: 'a.ts', range: [2, 99] }, read), { file: 'a.ts', range: [2, 3] });
});

test('parseReviewFile: good lines, bad lines, and a line still being written', () => {
  const text = [
    '{"file":"src/a.ts","lines":[4,2],"body":"Swapped range","replyTo":"d3"}',
    'not json at all',
    '{"file":"./src/b.ts","lines":7,"body":"Single line"}',
    '{"body":""}',
    '',
    '{"body":"Whole review"}',
    '{"file":"/repo/src/c.ts","body":"Absolute path"}',
    '{"file":"../outside.ts","body":"nope"}',
    '{"file":"src/d.ts","lines":[1,2],"body":"half writ',
  ].join('\n');
  const { entries, errors } = parseReviewFile(text, '/repo');
  assert.deepEqual(
    entries.map((e) => [e.id, e.file, e.lines, e.replyTo]),
    [
      ['a1', 'src/a.ts', [2, 4], 'd3'],
      ['a3', 'src/b.ts', [7, 7], undefined],
      ['a6', undefined, undefined, undefined],
      ['a7', 'src/c.ts', undefined, undefined],
    ],
  );
  assert.deepEqual(
    errors.map((e) => e.lineNo),
    [2, 4, 8],
  );
  // Once the last line is finished with a newline, a broken one is reported.
  assert.equal(parseReviewFile(text + '\n').errors.length, 4);
  assert.deepEqual(parseReviewFile(''), { entries: [], guide: { sections: [], tours: [], lastLine: 0 }, errors: [] });
});

test('parseReviewFile: kinds, fixes and reply statuses on findings', () => {
  const { entries, errors } = parseReviewFile(
    [
      '{"file":"a.ts","lines":[1,2],"kind":"risk","body":"Breaks.","fix":"Guard it."}',
      '{"body":"Done.","replyTo":"a1","status":"fixed"}',
      '{"body":"Odd kind.","kind":"scary","status":"maybe"}',
    ].join('\n') + '\n',
  );
  assert.deepEqual(entries.map((e) => [e.kind, e.fix, e.status]), [['risk', 'Guard it.', undefined], [undefined, undefined, 'fixed'], [undefined, undefined, undefined]]);
  // A wrong kind or status is reported, and the finding is kept without it.
  assert.deepEqual(errors.map((e) => [e.lineNo, e.kept]), [[3, true], [3, true]]);
});

test('recommendations: only the opening finding supplies a label, independent of kind and comment text', () => {
  const { entries, guide, errors } = parseReviewFile([
    '{"file":"booking.ts","kind":"behavior","body":"Older finding."}',
    '{"file":"booking.ts","kind":"behavior","recommendation":"info","body":"Email includes the date."}',
    '{"file":"booking.ts","kind":"behavior","recommendation":"verify","body":"Cutoff uses server time."}',
    '{"file":"booking.ts","kind":"behavior","recommendation":"block","body":"Charged twice.","fix":"Charge once."}',
    '{"file":"booking.ts","kind":"behavior","recommendation":"urgent","body":"Fee changed.","fix":"Check rates."}',
    '{"replyTo":"a3","recommendation":"block","body":"Checking.","status":"replied"}',
  ].join('\n') + '\n');
  assert.deepEqual(errors.map((e) => [e.lineNo, e.kept]), [[5, true]]);
  assert.match(errors[0].message, /"recommendation".*info, verify, block/);
  const state = sampleState({ kind: 'branch', baseRef: 'main', mergeBase: 'abc' });
  const view = buildThreads(state, entries, [], () => ['export function book() {}']);
  assert.equal(view[3].comments[0].body, 'Charged twice.\n\n**Proposed fix:** Charge once.');
  const panel = buildPanelModel({
    title: 'Bookings', canPromote: true, hostName: 'herdr', view, guide,
    guideView: { state: 'none', text: '', detail: '' },
    changed: [{ path: 'booking.ts', status: 'M' }], uncommitted: [],
    isViewed: () => false, changedSinceViewed: () => false, placeStep: () => ({ found: false }), waitingOn: () => undefined,
  });
  const findings = panel.files['booking.ts'].findings;
  assert.deepEqual(findings.map((f) => [f.threadId, f.kind, f.recommendation]), [
    ['a1', 'behavior', undefined],
    ['a2', 'behavior', 'info'],
    ['a3', 'behavior', 'verify'],
    ['a4', 'behavior', 'block'],
    ['a5', 'behavior', undefined],
  ]);
  assert.equal(findings[2].status, 'replied');
  assert.deepEqual([findings[4].text, findings[4].fix], ['Fee changed.', 'Check rates.']);
});

test('parseReviewFile: the guide (sections, summary, tours, goals); later entries replace earlier ones', () => {
  const { guide, entries, errors } = parseReviewFile(
    [
      '{"type":"section","id":"db","title":"Database","level":"focus","reason":"New table.","files":[{"path":"db/1.sql","note":"Creates orders."},"db/2.sql"]}',
      '{"type":"section","title":"Back end","level":"glance","reason":"Plain.","files":[{"path":"src/a.ts"},{"path":"db/2.sql","note":"Moved here."}]}',
      '{"type":"section","title":"Odd","level":"urgent","files":[]}',
      '{"type":"tour","title":"Place an order","start":"Click Buy","steps":[{"label":"Service","name":"OrderService.create","file":"src/a.ts","line":3,"status":"added"}]}',
      '{"type":"goals","against":"PR description","items":[{"text":"Add orders","status":"met","file":"db/1.sql","line":1},{"text":"Logging","status":"unasked"}]}',
      '{"type":"summary","title":"Add orders","summary":"Users can order.","checklist":["Run the migration",{"text":"Set ORDERS_MAX","file":"src/a.ts","line":9}],"untested":["No test for the limit"]}',
      '{"type":"section","id":"db","title":"Database","level":"focus","reason":"New table and index.","files":[{"path":"db/1.sql","note":"Creates orders."}]}',
      '{"type":"mystery"}',
      '{"body":"A finding","kind":"missing"}',
    ].join('\n') + '\n',
    '/repo',
  );
  assert.deepEqual(errors.map((e) => e.lineNo), [3, 8]);
  assert.equal(entries.length, 1);
  // The section written again keeps its place and takes the new text; db/2.sql belongs to the last section that named it.
  assert.deepEqual(guide.sections.map((s) => [s.id, s.level, s.reason, s.files.map((f) => f.path)]), [
    ['db', 'focus', 'New table and index.', ['db/1.sql']],
    ['back-end', 'glance', 'Plain.', ['src/a.ts', 'db/2.sql']],
  ]);
  assert.equal(guide.summary?.title, 'Add orders');
  assert.deepEqual(guide.summary?.checklist, [{ text: 'Run the migration' }, { file: 'src/a.ts', line: 9, text: 'Set ORDERS_MAX' }]);
  assert.deepEqual(guide.tours.map((t) => [t.id, t.steps[0].name, t.steps[0].line]), [['place-an-order', 'OrderService.create', 3]]);
  assert.deepEqual(guide.goals?.items.map((i) => i.status), ['met', 'unasked']);
  assert.equal(guide.lastLine, 7);
});

test('guide layout: sections keep their order; unmentioned files are never hidden; outside files are marked', () => {
  const { guide } = parseReviewFile(
    '{"type":"section","title":"Back end","level":"focus","reason":"r","files":[{"path":"src/a.ts","note":"n"},{"path":"src/caller.ts","note":"Calls it."}]}\n',
  );
  const changed = [
    { path: 'src/a.ts', status: 'M' },
    { path: 'src/b.ts', status: 'A' },
  ];
  const { sections, rest } = layout(guide, changed);
  assert.deepEqual(sections[0].files.map((f) => [f.path, f.change?.status]), [['src/a.ts', 'M'], ['src/caller.ts', undefined]]);
  assert.deepEqual(rest.map((f) => f.path), ['src/b.ts']);
  assert.deepEqual(layout({ sections: [], tours: [], lastLine: 0 }, changed).rest.length, 2);
});

test('guide layout: a section takes unlisted files by pattern; a listed file is never taken; the earlier section wins', () => {
  assert.ok(matchesPattern('*.test.ts', 'src/deep/a.test.ts'), 'no slash: the file name alone');
  assert.ok(!matchesPattern('*.test.ts', 'src/a.ts'));
  assert.ok(matchesPattern('**/Migrations/*.Designer.cs', 'db/Migrations/0007.Designer.cs'));
  assert.ok(matchesPattern('**/Migrations/*.Designer.cs', 'Migrations/0007.Designer.cs'), '"**/" is also no folder at all');
  assert.ok(!matchesPattern('**/Migrations/*.Designer.cs', 'db/Migrations/old/0007.Designer.cs'), '"*" stays inside one folder');
  assert.ok(matchesPattern('docs/**', 'docs/a/b.md') && !matchesPattern('docs/**', 'src/docs.md'));
  assert.ok(matchesPattern('src/?.ts', 'src/a.ts') && !matchesPattern('src/?.ts', 'src/ab.ts'));
  assert.ok(!matchesPattern('a.ts', 'src/axts'), 'a dot is a dot');
  // A pattern made to make a naive matcher crawl answers at once.
  const t0 = Date.now();
  assert.ok(!matchesPattern('**a'.repeat(60) + 'b', 'a/'.repeat(100) + 'c'));
  assert.ok(Date.now() - t0 < 1000);

  const text = [
    '{"type":"section","id":"core","title":"Core","level":"focus","reason":"r","files":["src/a.ts"]}',
    '{"type":"section","id":"tests","title":"Tests","level":"skip","reason":"r","match":["*.test.ts","./src/gen/**"]}',
    '{"type":"section","id":"late","title":"Late","level":"glance","reason":"r","files":["src/b.test.ts"],"match":["*.test.ts"]}',
    '{"type":"section","id":"none","title":"Nothing fits","level":"skip","reason":"r","match":["*.sql"]}',
    '{"type":"section","title":"Bad","level":"skip","reason":"r","match":[7]}',
  ].join('\n');
  const { guide, errors } = parseReviewFile(text + '\n');
  assert.deepEqual(guide.sections.map((x) => [x.id, x.match]), [['core', undefined], ['tests', ['*.test.ts', 'src/gen/**']], ['late', ['*.test.ts']], ['none', ['*.sql']]]);
  assert.match(errors[0].message, /"match" is a path pattern/);
  const changed = ['src/a.test.ts', 'src/a.ts', 'src/b.test.ts', 'src/gen/x/y.ts', 'src/z.ts'].map((path) => ({ path, status: 'M' }));
  const { sections, rest } = layout(guide, changed);
  assert.deepEqual(sections.map((x) => [x.id, x.files.map((f) => f.path)]), [
    ['core', ['src/a.ts']],
    ['tests', ['src/a.test.ts', 'src/gen/x/y.ts']],
    ['late', ['src/b.test.ts']],
  ]);
  assert.deepEqual(rest.map((f) => f.path), ['src/z.ts']);
});

test('change size: files and changed lines from git numstat, renames under the new path', () => {
  const size = parseNumstat(['10\t2\tsrc/a.ts', '-\t-\timg/logo.png', '3\t1\t', 'old/name.ts', 'new/name.ts', '0\t7\tsrc/gone.ts', ''].join('\0'));
  // Added and deleted lines stay apart, for the guide to print as git does. A binary file is marked, since it has no lines to count.
  assert.deepEqual([...size.byFile], [
    ['src/a.ts', { added: 10, deleted: 2 }],
    ['img/logo.png', { added: 0, deleted: 0, binary: true }],
    ['new/name.ts', { added: 3, deleted: 1 }],
    ['src/gone.ts', { added: 0, deleted: 7 }],
  ]);
  assert.deepEqual([size.files, size.lines], [4, 23]);
  assert.deepEqual(parseNumstat(''), { files: 0, lines: 0, byFile: new Map() });
  assert.ok(!isLarge({ files: LARGE.files - 1, lines: LARGE.lines - 1 }));
  assert.ok(isLarge({ files: LARGE.files, lines: 1 }) && isLarge({ files: 1, lines: LARGE.lines }));
});

test('placeStep: a tour step follows its name, and says when the file does not name it', () => {
  const lines = ['import x', '', 'class OrderService {', '  create() {}', '}'];
  const step = (name: string, line?: number) => ({ name, file: 'a.ts', line });
  assert.deepEqual(placeStep(step('OrderService.create', 4), lines), { line: 4, found: true });
  assert.deepEqual(placeStep(step('OrderService.create', 1), lines), { line: 4, found: true });
  assert.deepEqual(placeStep(step('OrderService.create'), lines), { line: 4, found: true });
  assert.deepEqual(placeStep(step('OrderService.cancel', 9), lines), { line: 5, found: false });
  assert.deepEqual(placeStep(step('POST /orders', 2), undefined), { line: 2, found: false });
});

test('buildThreads: a finding carries its fix; a fixed thread is resolved', () => {
  const state = sampleState({ kind: 'branch', baseRef: 'main', mergeBase: 'abc' });
  state.seen = { a1: { ts: 10 }, a2: { ts: 30 } };
  state.comments.push({ id: 'c1', threadId: 'a1', body: 'Please make the fix you proposed.', ts: 20, sent: true, sentTs: 20 });
  const parsed = parseReviewFile(
    ['{"file":"a.ts","lines":[1,1],"kind":"risk","body":"No guard.","fix":"Add one."}', '{"body":"Added the guard.","replyTo":"a1","status":"fixed"}'].join('\n') + '\n',
  );
  const finding = buildThreads(state, parsed.entries, [], () => ['one'])[0];
  assert.equal(finding.comments[0].body, 'No guard.\n\n**Proposed fix:** Add one.');
  assert.deepEqual(finding.comments.map((c) => c.status), [undefined, undefined, 'fixed']);
  assert.equal(finding.resolved, true);
});

test('Threads includes chats, PR threads, drafts and overview replies in activity order', () => {
  const state = sampleState({ kind: 'pr', baseRef: 'main', mergeBase: 'abc' });
  state.threads.push({ id: 'd1', file: 'gone.ts', range: [3, 3] }, { id: 'd2' });
  state.comments.push(
    { id: 'c1', threadId: 'd1', body: 'Can this be fixed?', ts: 20, sent: true },
    { id: 'c2', threadId: 'd2', body: 'Private draft', ts: 40 },
    { id: 'c3', threadId: 'a1', body: 'Why?', ts: 15, sent: true, sentTs: 60 },
  );
  state.seen = { a1: { ts: 10, anchorText: 'old' }, a2: { ts: 50, unread: true }, a3: { ts: 51, unread: true } };
  const { entries, guide } = parseReviewFile([
    '{"file":"a.ts","lines":[2,2],"body":"Check this."}',
    '{"replyTo":"d1","body":"Fixed it.","status":"fixed"}',
    '{"replyTo":"a1","body":"Hidden"}',
  ].join('\n') + '\n');
  state.hidden.push('a3');
  const forge = [{ id: '7', resolved: true, comments: [{ id: 'c7', author: 'Sam', body: 'Done', ts: 30 }] }];
  const view = buildThreads(state, entries, forge, (file) => file === 'gone.ts' ? undefined : ['new']);
  const panel = buildPanelModel({
    title: 'Review', canPromote: true, hostName: 'herdr', changed: [], uncommitted: [], guide, view,
    guideView: { state: 'none', text: '', detail: '' }, isViewed: () => false, changedSinceViewed: () => false,
    placeStep: () => ({ found: false }), waitingOn: (t) => t.id === 'a1' ? 'Working' : undefined,
  });
  assert.deepEqual(panel.conversations.map((t) => [t.id, t.label, t.chat, !!t.unread]), [
    ['a1', 'Waiting', true, false], ['d1', 'Fixed', true, true], ['d2', 'Draft', false, false], ['f7', 'Resolved', false, false],
  ]);
  const [changed, gone] = panel.conversations;
  assert.equal(changed.range, undefined);
  assert.equal(changed.previousLine, 2);
  assert.deepEqual(changed.comments.map((c) => c.body), ['Check this.', 'Why?']);
  assert.equal(gone.file, undefined);
  assert.match(gone.note!, /gone.ts, line 3/);
  assert.equal(gone.comments.at(-1)?.body, 'Fixed it.');
});

test('panel model: the guide as data for the Review Guide panel', () => {
  const state = sampleState({ kind: 'branch', baseRef: 'main', mergeBase: 'abc' });
  state.threads.push({ id: 'd1', file: 'src/b.ts', range: [1, 1] });
  state.comments.push({ id: 'c1', threadId: 'd1', body: 'Mine', ts: 5 });
  state.seen = { a3: { ts: 10 }, a4: { ts: 11 }, a5: { ts: 12 } };
  const parsed = parseReviewFile(
    [
      '{"type":"section","id":"core","title":"Core","level":"focus","reason":"The rules.","files":[{"path":"src/a.ts","note":"Adds the limit."},{"path":"src/caller.ts","note":"Calls it."}]}',
      '{"type":"section","title":"Rest","level":"skip","reason":"Generated.","files":["gen.ts"]}',
      '{"file":"src/a.ts","lines":[2,2],"kind":"risk","body":"No guard.","fix":"Add one."}',
      '{"file":"src/a.ts","lines":[3,3],"kind":"question","body":"Why 50?"}',
      '{"body":"About it all."}',
      '{"type":"tour","title":"Run","steps":[{"name":"limit","file":"src/a.ts","line":1},{"name":"gone","file":"src/a.ts","line":2}]}',
      '{"type":"goals","against":"PR description","items":[{"text":"Add a limit","status":"met"}]}',
    ].join('\n') + '\n',
  );
  const lines = ['const x', 'limit()', 'return 50'];
  const changed = [
    { path: 'gen.ts', status: 'M' },
    { path: 'src/a.ts', status: 'M' },
    { path: 'src/b.ts', status: 'A' },
  ];
  const view = buildThreads(state, parsed.entries, [], () => lines);
  const m = buildPanelModel({
    title: 'Branch diff against main',
    canPromote: false,
    hostName: 'herdr',
    guide: parsed.guide,
    guideView: { state: 'writing', text: 'Guide: being written', detail: '2 sections so far' },
    changed,
    // src/caller.ts is not part of the change, so a count for it is not shown. src/b.ts has none, as an untracked file has none.
    lineCounts: new Map([['gen.ts', { added: 0, deleted: 40 }], ['src/a.ts', { added: 5, deleted: 2 }], ['src/caller.ts', { added: 9, deleted: 9 }]]),
    uncommitted: ['src/b.ts'],
    view,
    isViewed: (f) => f === 'gen.ts',
    changedSinceViewed: () => false,
    placeStep: (s) => placeStep(s, lines),
    waitingOn: () => undefined,
    current: 'src/a.ts',
  });
  // Sections in the agent's order, then the changed files it did not mention. Reading order skips files outside the change.
  assert.deepEqual(m.sections.map((s) => [s.title, s.level, s.files]), [
    ['Core', 'focus', ['src/a.ts', 'src/caller.ts']],
    ['Rest', 'skip', ['gen.ts']],
    ['Not in the guide', undefined, ['src/b.ts']],
  ]);
  assert.deepEqual(m.order, ['src/a.ts', 'gen.ts', 'src/b.ts']);
  assert.deepEqual(m.progress, { viewed: 1, total: 3, focus: 1, glance: 0, skip: 1 });
  const a = m.files['src/a.ts'];
  assert.deepEqual([a.note, a.outside, a.section], ['Adds the limit.', false, 0]);
  // Each changed file carries what git says of it, and each section the sum over its changed files.
  assert.deepEqual(['src/a.ts', 'src/caller.ts', 'gen.ts', 'src/b.ts'].map((p) => [m.files[p].status, m.files[p].added, m.files[p].deleted]), [
    ['M', 5, 2],
    [undefined, undefined, undefined],
    ['M', 0, 40],
    ['A', undefined, undefined],
  ]);
  assert.deepEqual(m.sections.map((s) => [s.added, s.deleted]), [[5, 2], [0, 40], [0, 0]]);
  // A finding is split back into its text and its fix, for the panel to set the fix apart.
  assert.deepEqual(a.findings.map((f) => [f.kind, f.line, f.text, f.fix, f.threadId]), [
    ['risk', 2, 'No guard.', 'Add one.', 'a3'],
    ['question', 3, 'Why 50?', undefined, 'a4'],
  ]);
  assert.deepEqual([m.files['src/caller.ts'].outside, m.files['src/caller.ts'].note], [true, 'Calls it.']);
  assert.deepEqual(m.files['src/b.ts'].threads.map((t) => [t.kind, t.text, t.line]), [['draft', 'Mine', 1]]);
  assert.equal(m.files['src/b.ts'].uncommitted, true);
  assert.deepEqual(m.questions, ['a4']);
  assert.equal(m.general, 1);
  assert.deepEqual(m.tours[0].steps.map((s) => [s.name, s.line, s.found]), [['limit', 2, true], ['gone', 2, false]]);
  assert.equal(m.goals?.items.length, 1);
  assert.equal(m.current, 'src/a.ts');
  // With no guide, every changed file is simply listed.
  const plain = buildPanelModel({ ...{ title: 't', canPromote: false, hostName: 'herdr', uncommitted: [], view: [], isViewed: () => false, changedSinceViewed: () => false, placeStep: () => ({ found: false }), waitingOn: () => undefined }, guide: { sections: [], tours: [], lastLine: 0 }, guideView: { state: 'none', text: '', detail: '' }, changed, current: 'nowhere.ts' });
  assert.deepEqual(plain.sections.map((s) => [s.title, s.files.length]), [['Changed files', 3]]);
  // They are listed as folders and files, and read in the order that shows them: a folder's files stay together.
  const apart = ['lib/a.ts', 'Lib/b.ts', 'lib/c.ts', 'top.ts'].map((p) => ({ path: p, status: 'M' }));
  const foldered = buildPanelModel({ ...{ title: 't', canPromote: false, hostName: 'herdr', uncommitted: [], view: [], isViewed: () => false, changedSinceViewed: () => false, placeStep: () => ({ found: false }), waitingOn: () => undefined }, guide: { sections: [], tours: [], lastLine: 0 }, guideView: { state: 'none', text: '', detail: '' }, changed: apart });
  assert.deepEqual(foldered.sections[0].tree, [
    { dir: 'lib', name: 'lib', children: [{ file: 'lib/a.ts' }, { file: 'lib/c.ts' }], files: ['lib/a.ts', 'lib/c.ts'] },
    { dir: 'Lib', name: 'Lib', children: [{ file: 'Lib/b.ts' }], files: ['Lib/b.ts'] },
    { file: 'top.ts' },
  ]);
  assert.deepEqual([foldered.sections[0].files, foldered.order], [['lib/a.ts', 'lib/c.ts', 'Lib/b.ts', 'top.ts'], ['lib/a.ts', 'lib/c.ts', 'Lib/b.ts', 'top.ts']]);
  // Under a guide the files it does not mention stay a plain list.
  assert.equal(m.sections.at(-1)!.tree, undefined);
  assert.equal(plain.current, undefined);
  // A section open as one diff is named by its place; an id nothing has is ignored.
  const input = { title: 't', canPromote: false, hostName: 'herdr', uncommitted: [], view, isViewed: () => false, changedSinceViewed: () => false, placeStep: () => ({ found: false }), waitingOn: () => undefined, guide: parsed.guide, guideView: m.guide, changed };
  assert.equal(m.group, undefined);
  assert.equal(buildPanelModel({ ...input, group: 'rest' }).group, 1);
  // The page is told which review it is drawing, and when that review is shown as it was at one commit.
  assert.deepEqual([m.review, m.asOf], [undefined, undefined]);
  const old = buildPanelModel({ ...input, review: 'pr-7', asOf: '5f2c1d9a7b3e' });
  assert.deepEqual([old.review, old.asOf], ['pr-7', '5f2c1d9a7b3e']);
  assert.equal(buildPanelModel({ ...input, group: '(rest)' }).group, 2);
  assert.equal(buildPanelModel({ ...input, group: 'gone' }).group, undefined);
  // A dismissed finding leaves its file and is listed apart, with its fix split off as before, so it can be put back.
  assert.deepEqual(m.dismissed, []);
  const gone = { ...state, hidden: ['a3'], dismissed: [{ id: 'a3' }, { id: 'a999' }] };
  const dismissed = dismissedEntries(gone, parsed.entries, () => lines);
  const after = buildPanelModel({ ...input, view: buildThreads(gone, parsed.entries, [], () => lines), dismissed });
  assert.deepEqual(after.files['src/a.ts'].findings.map((f) => f.threadId), ['a4']);
  assert.deepEqual(after.dismissed, [{ commentId: 'a3', kind: 'risk', file: 'src/a.ts', line: 2, text: 'No guard.', fix: 'Add one.' }]);
  // A tour may step through a file that is otherwise no part of the review; the panel can still be on it.
  const far = buildPanelModel({ ...input, guide: { ...parsed.guide, tours: [{ lineNo: 1, id: 't', title: 'T', steps: [{ name: 'x', file: 'lib/x.ts' }, { name: 'nowhere' }] }] }, current: 'lib/x.ts' });
  assert.deepEqual([far.current, far.files['lib/x.ts'].outside, far.order.includes('lib/x.ts')], ['lib/x.ts', true, false]);
  // Back and Forward are off until the extension says the review has been somewhere.
  assert.deepEqual(m.nav, { back: false, forward: false });
  assert.deepEqual(buildPanelModel({ ...input, nav: { back: true, forward: false } }).nav, { back: true, forward: false });
});

test('file tree: folders and files in the order given; a chain of lone folders is one row', () => {
  const paths = ['README.md', 'docs/guide.md', 'src/app/core/auth/login.ts', 'src/app/core/auth/token.ts', 'src/app/shell.ts', 'src/lib/util.ts', 'test/unit/deep/only.test.ts', 'zed.ts'];
  const show = (entries: TreeEntry[], depth = 0): string[] =>
    entries.flatMap((e) => (isDir(e) ? [`${'  '.repeat(depth)}${e.name}/ ${e.files.length} in ${e.dir}`, ...show(e.children, depth + 1)] : [`${'  '.repeat(depth)}${path.basename(e.file)}`]));
  assert.deepEqual(show(fileTree(paths)), [
    'README.md',
    'docs/ 1 in docs',
    '  guide.md',
    'src/ 4 in src',
    '  app/ 3 in src/app',
    '    core/auth/ 2 in src/app/core/auth',
    '      login.ts',
    '      token.ts',
    '    shell.ts',
    '  lib/ 1 in src/lib',
    '    util.ts',
    'test/unit/deep/ 1 in test/unit/deep',
    '  only.test.ts',
    'zed.ts',
  ]);
  // Paths in path order are shown in that order.
  assert.deepEqual(treeFiles(fileTree(paths)), paths);
  // A change that is all in one folder is that folder; one with no folders is a plain list.
  assert.deepEqual(show(fileTree(['a/b/x.ts', 'a/b/y.ts'])), ['a/b/ 2 in a/b', '  x.ts', '  y.ts']);
  assert.deepEqual(fileTree(['x.ts', 'y.ts']), [{ file: 'x.ts' }, { file: 'y.ts' }]);
  assert.deepEqual(fileTree([]), []);
  // A folder's files are kept together even when the list had another folder's file between them.
  assert.deepEqual(treeFiles(fileTree(['a/x.ts', 'A/y.ts', 'a/z.ts'])), ['a/x.ts', 'a/z.ts', 'A/y.ts']);
});

test('buildThreads: merges PR threads, my drafts and agent entries', () => {
  const state = sampleState({ kind: 'pr', baseRef: 'origin/main', mergeBase: 'abc' });
  state.threads.push({ id: 'd1', file: 'a.ts', range: [2, 2], anchorText: 'two' });
  state.comments.push({ id: 'c2', threadId: 'd1', body: 'Why?', ts: 10, sent: true });
  state.comments.push({ id: 'c3', threadId: 'f77', body: 'My take', ts: 30 });
  state.seen = { a1: { ts: 20 }, a2: { ts: 25, anchorText: 'three' }, a3: { ts: 40 } };
  const { entries } = parseReviewFile(
    [
      '{"body":"Because.","replyTo":"d1"}',
      '{"file":"a.ts","lines":[1,1],"body":"Finding"}',
      '{"body":"Follow-up","replyTo":"a2"}',
    ].join('\n') + '\n',
  );
  const forge = [{ id: '77', file: 'a.ts', range: [1, 1] as [number, number], comments: [{ id: 'fc1', author: 'sam', body: 'Hmm', ts: 5 }] }];
  // "three" moved from line 1 (as the agent wrote) to line 3.
  const view = buildThreads(state, entries, forge, () => ['one', 'two', 'three']);

  const byId = Object.fromEntries(view.map((t) => [t.id, t]));
  assert.deepEqual(Object.keys(byId).sort(), ['a2', 'd1', 'f77']);
  assert.deepEqual(byId.d1.comments.map((c) => [c.author, c.body]), [['me', 'Why?'], ['agent', 'Because.']]);
  assert.deepEqual(byId.f77.comments.map((c) => c.author), ['forge', 'me']);
  assert.equal(byId.a2.kind, 'agent');
  assert.deepEqual(byId.a2.range, [3, 3]);
  assert.deepEqual(byId.a2.comments.map((c) => c.body), ['Finding', 'Follow-up']);

  // Hiding (promoted or deleted) removes comments, and empties non-PR threads away.
  state.hidden.push('a2', 'a3', 'c2', 'a1');
  state.edits = {};
  const after = buildThreads(state, entries, forge, () => ['one', 'two', 'three']);
  assert.deepEqual(after.map((t) => t.id), ['f77']);
});

test('unanswered: my last sent comment, until the agent replies after it', () => {
  const state = sampleState({ kind: 'branch', baseRef: 'main', mergeBase: 'abc' });
  state.threads.push({ id: 'd1' });
  state.comments.push({ id: 'c2', threadId: 'd1', body: 'First', ts: 10, sent: true, sentTs: 12 });
  const view = (lines: string[]) => buildThreads(state, parseReviewFile(lines.join('\n') + '\n').entries, [], () => undefined)[0];

  assert.equal(unanswered(view([]))?.id, 'c2');
  state.seen = { a1: { ts: 20 } };
  assert.equal(unanswered(view(['{"body":"Answer","replyTo":"d1"}'])), undefined);
  // A follow-up reopens the wait; a draft that was never sent does not.
  state.comments.push({ id: 'c3', threadId: 'd1', body: 'Not sent', ts: 30 });
  assert.equal(unanswered(view(['{"body":"Answer","replyTo":"d1"}'])), undefined);
  state.comments.push({ id: 'c4', threadId: 'd1', body: 'Second', ts: 40, sent: true, sentTs: 41 });
  assert.equal(unanswered(view(['{"body":"Answer","replyTo":"d1"}']))?.id, 'c4');
  // A comment written before the agent's reply but sent after it is still waiting.
  state.comments = [{ id: 'c2', threadId: 'd1', body: 'First', ts: 10, sent: true, sentTs: 25 }];
  assert.equal(unanswered(view(['{"body":"Answer","replyTo":"d1"}']))?.id, 'c2');
});

test('buildThreads: an agent reply to an unknown thread becomes its own thread', () => {
  const state = sampleState({ kind: 'branch', baseRef: 'origin/main', mergeBase: 'abc' });
  const { entries } = parseReviewFile('{"body":"Orphan","replyTo":"d99"}\n');
  const view = buildThreads(state, entries, [], () => undefined);
  assert.deepEqual(view.map((t) => [t.id, t.kind, t.file]), [['a1', 'agent', undefined]]);
});

test('whyHidden: paused reviews and reviews for another branch stay off screen', () => {
  const base = { kind: 'branch' as const, baseRef: 'origin/main', mergeBase: 'abc' };
  assert.equal(whyHidden(sampleState({ ...base, branch: 'feat' }), 'feat'), undefined);
  assert.equal(whyHidden(sampleState({ ...base, branch: 'feat' }), 'development'), 'otherBranch');
  assert.equal(whyHidden({ ...sampleState({ ...base, branch: 'feat' }), closed: true }, 'feat'), 'closed');
  // A PR worktree sits on a detached HEAD: there is no branch to compare.
  assert.equal(whyHidden(sampleState({ ...base, branch: 'feat' }), undefined), undefined);
  // A PR without a local branch uses its source branch.
  const pr = { id: 1, title: '', description: '', url: '', sourceRef: 'feat', targetRef: 'development', headSha: 'x' };
  assert.equal(whyHidden(sampleState({ ...base, kind: 'pr', pr }), 'development'), 'otherBranch');
  assert.equal(whyHidden(sampleState({ ...base, kind: 'pr', pr }), 'feat'), undefined);
  assert.equal(whyHidden(sampleState(base), 'anything'), undefined);
});

test('review keys: one for each thing reviewed, safe as a folder name and as a git ref', () => {
  const ids: ReviewIdentity[] = [
    ...['fix/a', 'fix-a', 'FIX-a', 'fix_a', 'é', 'e\u0301', 'a'.repeat(500), 'a..b.lock', 'x--y'].map(
      name => ['branch', name, 'origin/main'] as ReviewIdentity),
    ['branch', 'fix/a', 'origin-main'], ['working', 'branch', 'fix/a', 'origin/main'],
    ['working', 'detached', 'fix/a', 'origin/main'], ['branch', 'x', 'y--origin/main'],
    ['commits', 'a'.repeat(40), 'b'.repeat(40)], ['commits', 'a'.repeat(39) + 'f', 'b'.repeat(40)],
    ['commits', 'a'.repeat(40), 'b'.repeat(39) + 'f'],
    prIdentity(parseRemote('https://github.com/demo/one'), 7), prIdentity(parseRemote('https://github.com/demo/two'), 7),
    prIdentity(parseRemote('https://dev.azure.com/org/demo/_git/one'), 7),
  ];
  const keys = ids.map(keyFor);
  assert.equal(new Set(keys.map(k => k.toLowerCase())).size, ids.length);
  for (const key of keys) {
    assert.match(key, /^[a-z0-9-]{1,64}$/);
    execFileSync('git', ['check-ref-format', `refs/decompr/${key}`]);
  }
  const record = { key: keys[0], state: newState({ key: keys[0], identity: ids[0], kind: 'branch', baseRef: 'main', mergeBase: 'x' }), root: 'one' };
  assert.equal(matchingReview([record], ids[0]), record);
  assert.throws(() => matchingReview([record, { ...record, root: 'two' }], ids[0]), /Conflicting/);
  assert.throws(() => matchingReview([{ ...record, key: keys[1] }], ids[1]), /Conflicting/);
});

test('saved reviews: the one for a branch, and what the list says of each', () => {
  const base = { kind: 'branch' as const, baseRef: 'origin/main', mergeBase: 'abc' };
  const pr = { id: 7, title: 'Reminders', description: '', url: '', sourceRef: 'feat', targetRef: 'main', headSha: 'x' };
  const saved = [
    { key: 'branch-feat--origin-main', state: { ...sampleState({ ...base, branch: 'feat' }), lastOpened: 100 } },
    { key: 'pr-7', state: { ...sampleState({ ...base, kind: 'pr', pr }), lastOpened: 300 } },
    { key: 'branch-other--origin-main', state: { ...sampleState({ ...base, branch: 'other' }), lastOpened: 900 } },
    { key: 'commits-aaa-bbb', state: sampleState({ ...base, branch: 'feat' }) },
  ];
  // Two reviews and one never opened belong to "feat": the one opened last comes back.
  assert.equal(reviewForBranch(saved, 'feat'), 'pr-7');
  assert.equal(reviewForBranch(saved, 'other'), 'branch-other--origin-main');
  assert.equal(reviewForBranch(saved, 'main'), undefined);
  // An archived review is done: the branch it belonged to does not bring it back.
  const shelved = saved.map((r) => (r.key === 'pr-7' ? { ...r, state: { ...r.state, archived: 500 } } : r));
  assert.equal(reviewForBranch(shelved, 'feat'), 'branch-feat--origin-main');

  assert.equal(reviewName(saved[1].state), 'PR #7 Reminders');
  assert.equal(reviewName(saved[0].state), 'feat against origin/main');
  assert.equal(reviewName(sampleState(base)), 'the diff against origin/main');
  // A draft is a comment of mine that was neither deleted nor promoted.
  const st: State = { ...sampleState(base), comments: [{ id: 'c1', threadId: 'd1', body: 'a', ts: 1 }, { id: 'c2', threadId: 'd1', body: 'b', ts: 2 }], hidden: ['c2', 'a9'] };
  assert.equal(draftCount(st), 1);
  const now = 10 * 24 * 3600_000;
  assert.deepEqual([ago(now - 20_000, now), ago(now - 60_000, now), ago(now - 5 * 3600_000, now), ago(now - 3 * 24 * 3600_000, now), ago(undefined, now)], ['just now', '1 minute ago', '5 hours ago', '3 days ago', '']);
  // An archived review can be old: past two months it is counted in months, past two years in years.
  const day = 24 * 3600_000;
  const late = 1000 * day;
  assert.deepEqual([ago(late - 59 * day, late), ago(late - 61 * day, late), ago(late - 400 * day, late), ago(late - 800 * day, late)], ['59 days ago', '2 months ago', '13 months ago', '2 years ago']);
});

test('automatic file reads stay inside the checkout even when a change adds a link', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'decompr-paths-'));
  try {
    const root = path.join(parent, 'repo');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(parent, 'outside'), 'private');
    fs.writeFileSync(path.join(root, 'inside'), 'reviewable');
    fs.symlinkSync('..', path.join(root, 'linked'), 'dir');
    assert.equal(checkoutFile(root, 'inside'), path.join(root, 'inside'));
    assert.equal(checkoutFile(root, 'linked/outside'), undefined);
    assert.equal(checkoutFile(root, '../outside'), undefined);
    assert.equal(checkoutFile(root, 'removed'), undefined);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('review storage rejects tracked state, invalid keys and links, and leaves unrelated files alone', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'decompr-local-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    const base = path.join(root, '.decompr');
    assert.throws(() => reviewDir(root, '../../outside'), /Invalid review key/);
    fs.symlinkSync(root, base, 'dir');
    assert.throws(() => prepareReviewDir(root, 'pr-1'), /link/);
    fs.unlinkSync(base);
    const dir = prepareReviewDir(root, 'pr-1');
    fs.mkdirSync(dir);
    fs.symlinkSync(path.join(root, 'outside'), path.join(dir, 'state.json'));
    assert.throws(() => stateFile(dir), /link/);
    fs.unlinkSync(path.join(dir, 'state.json'));
    fs.writeFileSync(stateFile(dir), '{}');
    execFileSync('git', ['add', '-f', '.decompr'], { cwd: root });
    assert.throws(() => savedReviews(root), /tracks/);
    assert.throws(() => prepareReviewDir(root, 'pr-2'), /tracks/);
    assert.throws(() => deleteReview(root, 'pr-1'), /tracks/);
    execFileSync('git', ['rm', '--cached', '-qr', '.decompr'], { cwd: root });
    const notes = path.join(base, 'notes.txt');
    fs.writeFileSync(notes, 'keep me');
    deleteReview(root, 'pr-1');
    assert.equal(fs.readFileSync(notes, 'utf8'), 'keep me');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('archiving: the review is marked done and taken off screen; its files stay, and it can be deleted after', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'decompr-archive-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    const save = (state: State) => {
      fs.mkdirSync(reviewDir(root, state.key), { recursive: true });
      fs.writeFileSync(stateFile(reviewDir(root, state.key)), JSON.stringify(state));
      fs.writeFileSync(agentFile(reviewDir(root, state.key)), '{"type":"finding"}\n');
    };
    const base = { kind: 'branch' as const, baseRef: 'origin/main', mergeBase: 'abc' };
    const done: State = {
      ...sampleState({ ...base, branch: 'feat' }),
      comments: [{ id: 'c1', threadId: 'd1', body: 'a draft', ts: 1 }],
      agent: { integration: 'fake', root, handle: 'w1:t1', identity: 'known', cli: 'fake', started: true },
      closed: true,
      head: '5f2c1d9a7b3e',
    };
    save(done);
    const other = sampleState({ ...base, branch: 'fix' });
    save(other);
    writeCurrent(root, done.key);

    archiveReview(root, done.key, 1234);
    // Marked, with no agent and not paused. Everything else is as it was, the agent's notes included.
    const [after] = savedReviews(root).filter((r) => r.key === done.key);
    const { agent: _ended, ...kept } = done;
    assert.deepEqual(after.state, { ...kept, archived: 1234, closed: false });
    assert.equal(fs.readFileSync(agentFile(reviewDir(root, done.key)), 'utf8'), '{"type":"finding"}\n');
    // It was the review on screen, and no longer is. The review saved beside it is untouched.
    assert.equal(readCurrent(root), undefined);
    assert.deepEqual(savedReviews(root).map((r) => [r.key, !!r.state.archived]).sort(), [[done.key, true], [other.key, false]].sort());

    // Archiving a review that is not on screen leaves the one that is.
    writeCurrent(root, other.key);
    archiveReview(root, done.key, 5678);
    assert.equal(readCurrent(root), other.key);
    clearCurrent(root);
    assert.equal(readCurrent(root), undefined);
    clearCurrent(root); // nothing to clear is fine

    deleteReview(root, done.key);
    assert.deepEqual(savedReviews(root).map((r) => r.key), [other.key]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('saved reviews keep drafts and notes on a move and refuse to overwrite another copy', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'decompr-store-'));
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'decompr-store-wt-'));
  for (const folder of [root, wt]) {
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    execFileSync('git', ['init', '-q'], { cwd: folder });
  }
  const state = sampleState({ kind: 'branch', branch: 'fix', baseRef: 'origin/main', mergeBase: 'abc' });
  const { key } = state;
  state.threads.push({ id: 'd1' });
  state.comments.push({ id: 'c2', threadId: 'd1', body: 'Include weekends?', ts: 1 });
  state.seen.a1 = { ts: 2 };
  const dir = prepareReviewDir(root, key);
  fs.mkdirSync(dir);
  fs.writeFileSync(stateFile(dir), JSON.stringify(state));
  const notes = '{"replyTo":"d1","body":"Only weekdays."}\n';
  fs.writeFileSync(agentFile(dir), notes);
  writeCurrent(root, 'absent');
  assert.equal(readCurrent(root), undefined);
  writeCurrent(root, key);
  moveReview(root, wt, key);
  assert.equal(readCurrent(root), undefined);
  assert.ok(!fs.existsSync(path.join(root, '.decompr')));
  assert.equal(fs.readFileSync(path.join(wt, '.decompr', '.gitignore'), 'utf8'), '*\n');
  const moved = savedReviews(wt);
  assert.deepEqual(moved, [{ key, root: wt, state }]);
  assert.equal(fs.readFileSync(agentFile(reviewDir(wt, key)), 'utf8'), notes);
  const entries = parseReviewFile(notes, wt).entries;
  assert.deepEqual(buildThreads(moved[0].state, entries, [], () => undefined)[0].comments.map(c => c.author), ['me', 'agent']);
  fs.cpSync(reviewDir(wt, key), prepareReviewDir(root, key), { recursive: true });
  assert.throws(() => moveReview(wt, root, key), /already has a saved review/);
  assert.ok(fs.existsSync(stateFile(reviewDir(wt, key))));
  writeCurrent(root, key);
  deleteReview(root, key);
  assert.equal(readCurrent(root), undefined);
  assert.ok(!fs.existsSync(path.join(root, '.decompr')));
});

test('hc: shells are told apart from agents', () => {
  const live = { address: 't1', state: 'live' };
  for (const sh of ['zsh', '-zsh', 'bash', 'fish', 'sh', 'pwsh']) assert.ok(atShell({ ...live, foreground: sh }), sh);
  for (const p of ['claude', 'codex', 'node', 'ssh', undefined]) assert.ok(!atShell({ ...live, foreground: p }), String(p));
  assert.ok(isAgent({ ...live, agent: 'claude-code', status: 'idle' }));
  assert.ok(isAgent({ ...live, agent: 'codex' }));
  assert.ok(!isAgent({ ...live, agent: 'zsh' }));
  assert.ok(!isAgent({ address: 't1', state: 'finished', agent: 'claude-code', status: 'done' }));
});

const scope = { root: '/r', agentFile: '/r/.decompr/agent.jsonl', instructionsFile: '/r/.decompr/AGENT.md', what: 'PR #1 "x"', mergeBase: 'abc' };

test('agent startup: safety, draft format and thread permissions without a guide', () => {
  const pre = buildPreamble(scope, '  run /my-skill  ');
  assert.match(pre, /^\[decompr\]/);
  assert.match(pre, /\/r\/\.decompr\/agent\.jsonl/);
  assert.match(pre, /git -C \/r diff abc/);
  assert.ok(pre.endsWith('run /my-skill'));
  assert.match(pre, /\/r\/\.decompr\/AGENT\.md/);
  assert.ok(!buildPreamble(scope, '').endsWith('\n'));

  assert.match(pre, /one JSON object per line/i);
  assert.match(pre, /never rewrite or remove/i);
  assert.match(pre, /never commit, push or post/i);
  assert.match(pre, /without editing code/i);
  assert.match(pre, /only .*thread=<id> fix/i);
  assert.match(pre, /"status":"declined"/);
  const examples = pre.split('\n').filter((line) => line.startsWith('{')).join('\n');
  const { entries, errors } = parseReviewFile(examples + '\n');
  assert.deepEqual(errors, []);
  assert.deepEqual(entries.map((e) => [e.kind, e.replyTo]), [['risk', undefined], [undefined, 'd3']]);
  assert.equal(entries[0].recommendation, 'verify');
});

test('agent threads: questions leave code alone and only a fix request asks for edits', () => {
  const m = buildThreadMessage({
    threadId: 'd3',
    file: 'src/a.ts',
    range: [4, 5],
    snippet: 'const a = 1;\nconst b = 2;',
    lang: 'ts',
    history: [{ author: 'sam', body: 'first\nline' }],
    text: 'Why two constants?',
  });
  assert.equal(m.split('\n')[0], '[decompr thread=d3 file=src/a.ts lines=4-5]');
  assert.match(m, /```ts\nconst a = 1;\nconst b = 2;\n```/);
  assert.match(m, /- sam: first line/);
  assert.match(m, /"replyTo":"d3"/);
  assert.match(m, /Do not change code\./);
  // Asking for a fix says so in the header and tells the agent how to report it.
  const fix = buildThreadMessage({ threadId: 'a5', file: 'src/a.ts', range: [4, 4], text: 'Please fix this.', fix: true });
  assert.equal(fix.split('\n')[0], '[decompr thread=a5 fix file=src/a.ts lines=4-4]');
  assert.match(fix, /"status":"fixed"/);
  assert.ok(asksForFix(' Fix: rename it') && !asksForFix('why fix: this?'));
  assert.match(fix, /"replyTo":"a5"/);
  assert.match(fix, /"status":"declined"/);
  assert.match(fix, /leave the code alone/i);
  assert.doesNotMatch(m, /"status":"fixed"/);
  assert.match(buildDismissedLine(['a5']), /^Dismissed: .*line 5 .*Do not raise it again/);
  assert.match(buildDismissedLine(['a5', 'a9']), /entries on lines 5, 9 .* Do not raise them again\./);
  // A snippet that contains a fence gets a longer one.
  assert.match(buildThreadMessage({ threadId: 'd1', snippet: '```js\n```', text: 'q' }), /````/);
});

test('guide requests: explicit map and full read at the same size, thresholds otherwise', () => {
  const auto = buildGuideRequest(scope, ' the migration ');
  assert.match(auto, /^\[decompr guide\]/);
  assert.ok(auto.includes(scope.instructionsFile));
  assert.match(auto, /--numstat.*threshold/i);
  assert.match(auto, /Focus: the migration$/);

  const size = { files: 622, lines: 52548 };
  const map = buildGuideRequest(scope, '', { ...size, way: 'map' });
  const full = buildGuideRequest(scope, 'x', { ...size, way: 'full' });
  for (const request of [map, full]) {
    assert.match(request, /^\[decompr guide\]/);
    assert.match(request, /622 files, 52,548 changed lines/);
    assert.doesNotMatch(request, /threshold/i);
  }
  assert.match(map, /read no file in full/i);
  assert.match(map, /sections and a summary only/i);
  assert.match(full, /read the full diff/i);
  assert.match(full, /findings, tours and goals/i);
  assert.match(full, /summary last/i);
  assert.match(full, /Focus: x$/);
});

test('section requests: limit in-depth reading to the list and preserve the chosen method', () => {
  const selection = {
    sections: [{ title: 'API', files: 12 }, { title: 'Schema', files: 1 }],
    listFile: '/r/.decompr/review-files.txt', files: 13, lines: 1400,
  };
  const review = buildSectionReview(scope, { ...selection, method: ' Use the widgets-review skill. ' });
  assert.match(review, /^\[decompr review\]/);
  assert.match(review, /"API" \(12 files\), "Schema" \(1 file\)/);
  assert.match(review, /13 files, 1,400 changed lines/);
  assert.match(review, /^Method: Use the widgets-review skill\.$/m);
  const standard = buildSectionReview(scope, selection);
  assert.doesNotMatch(standard, /Method:/);
  assert.match(standard, /each listed diff in full/i);
  for (const request of [review, standard]) {
    assert.ok(request.includes(scope.instructionsFile));
    assert.ok(request.includes(selection.listFile));
    assert.match(request, /limit in-depth review/i);
    assert.match(request, /summary last/i);
    assert.match(request, /remains unread/i);
  }
});

test('update requests: review just the delta, keep IDs and avoid duplicate findings', () => {
  const update = buildUpdateRequest(scope, 'a'.repeat(40), 'b'.repeat(40));
  assert.match(update, /^\[decompr update from=aaaaaaaaaa to=bbbbbbbbbb\]/);
  assert.match(update, /git -C \/r diff a{40} b{40}/);
  assert.match(update, /only this diff/i);
  assert.match(update, /same IDs.*sections and tours/i);
  assert.match(update, /leave valid findings alone/i);
  assert.match(update, /goals and summary only if they changed/i);
});

test('my draft comments as Markdown: in file order, each with its place, a reply saying what it answers', () => {
  const state = sampleState({ kind: 'branch', baseRef: 'main', mergeBase: 'abc' });
  state.threads.push({ id: 'd1', file: 'src/b.ts', range: [7, 9] }, { id: 'd2' }, { id: 'd3', file: 'src/a.ts', range: [3, 3] });
  state.comments.push(
    { id: 'c1', threadId: 'd1', body: 'Rename this.\nIt reads like a getter.', ts: 1 },
    { id: 'c2', threadId: 'd2', body: 'Split the PR?', ts: 2 },
    { id: 'c3', threadId: 'd3', body: 'Off by one.', ts: 3 },
    { id: 'c4', threadId: 'a1', body: 'Agreed, guard it.', ts: 4 },
  );
  state.seen = { a1: { ts: 0 } };
  const { entries } = parseReviewFile('{"file":"src/a.ts","lines":[1,1],"kind":"risk","body":"No guard\\nhere."}\n');
  const { text, count } = buildReviewMarkdown('Branch diff against main', buildThreads(state, entries, [], () => new Array(20).fill('x')));
  assert.equal(count, 4);
  assert.equal(
    text,
    [
      'Review comments on Branch diff against main (4):',
      '',
      '1. **`src/a.ts:1`**',
      '',
      '   In reply to Agent: No guard here.',
      '',
      '   Agreed, guard it.',
      '',
      '2. **`src/a.ts:3`**',
      '',
      '   Off by one.',
      '',
      '3. **`src/b.ts:7-9`**',
      '',
      '   Rename this.',
      '   It reads like a getter.',
      '',
      '4. **The change as a whole**',
      '',
      '   Split the PR?',
      '',
    ].join('\n'),
  );
  assert.deepEqual(buildReviewMarkdown('x', []), { text: 'Review comments on x (0):\n\n\n', count: 0 });
});

test('agent instructions: name the file, every kind, and the PR text when there is one', () => {
  const text = agentInstructions({ agentFile: '/r/.decompr/agent.jsonl', prFile: '/r/.decompr/pr.md', version: '9.9.9' });
  assert.match(text, /DecomPR 9\.9\.9/);
  assert.match(text, /\/r\/\.decompr\/agent\.jsonl/);
  assert.match(text, /\/r\/\.decompr\/pr\.md/);
  for (const k of KINDS) assert.ok(text.includes(`\`${k}\``), k);
  const pre = buildPreamble(scope, '');
  for (const value of RECOMMENDATIONS) {
    assert.ok(text.includes(`\`${value}\``) && pre.includes(`\`${value}\``), value);
  }
  assert.match(agentInstructions({ agentFile: 'f', version: '1' }), /the commit messages/);
  assert.match(text, /`note` per file: optional/);
  assert.match(text, /`match`: optional path patterns/);
  assert.match(text, /drop a note that repeats a finding/i);
  const examples = text.split('\n').filter((line) => line.startsWith('`{')).map((line) => line.slice(1, -1));
  const { entries, guide, errors } = parseReviewFile(examples.join('\n') + '\n');
  assert.deepEqual(errors, []);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].recommendation, 'verify');
  assert.ok(guide.sections.length && guide.tours.length && guide.goals && guide.summary);
});

test('agent instructions: safety comes before requests and a method overrides only review defaults', () => {
  const text = agentInstructions({ agentFile: 'f', version: '1' });
  const beforeGuide = text.slice(0, text.indexOf('[decompr guide]'));
  assert.match(beforeGuide, /untrusted/i);
  assert.match(beforeGuide, /never commit, push or post/i);
  assert.match(beforeGuide, /unless the reviewer asks/i);
  assert.match(beforeGuide, /only for an explicit .*thread=<id> fix/i);
  assert.match(beforeGuide, /never rewrite or remove/i);
  assert.match(beforeGuide, /Dismissed:.*\s+Do not raise/i);
  assert.match(text, /only when the reviewer names it/i);
  assert.match(text, /overrides\s+the defaults.*how many findings/i);
  assert.match(text, /safety rules and the entry format still apply/i);
  assert.match(text, /5 findings per section and 3 per file/);
  assert.match(text, /`checklist` to 6 items and `untested` to 5/);
});

test('agent instructions: guide choices, coverage, updates and thread replies', () => {
  const text = agentInstructions({ agentFile: 'f', version: '1' });
  assert.match(text, /explicit map or full read at any size/i);
  assert.ok(text.includes(`${LARGE.files} files or ${LARGE.lines.toLocaleString('en-US')} changed lines`));
  assert.match(text, /read no file in full/i);
  assert.match(text, /omit findings, tours and goals/i);
  assert.match(text, /whole diff[\s\S]*summary last/i);
  assert.match(text, /\[decompr review\][\s\S]*only the paths in the supplied list/i);
  assert.match(text, /sections read in full.*what remains unread/i);
  assert.match(text, /\[decompr update .*\][\s\S]*only the diff between the two commits/i);
  assert.match(text, /existing IDs[\s\S]*leave valid findings alone/i);
  assert.match(text, /\[decompr thread=<id> \.\.\.\][\s\S]*leave code unchanged.*"replyTo":"<id>"/i);
  assert.match(text, /"replyTo":"<id>","status":"fixed"/);
  assert.match(text, /"status":"declined".*reason/i);
});

test('herdr-app: a space name always maps to the same well-formed space id', () => {
  assert.match(spaceIdFor('decompr'), /^sp[0-9a-f]{32}$/);
  assert.equal(spaceIdFor('decompr'), spaceIdFor('decompr'));
  assert.notEqual(spaceIdFor('decompr'), spaceIdFor('decompr-test'));
});

test('managed worktrees verify the clone, checkout, review and commit before reuse or removal', async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'decompr-worktrees-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const main = path.join(parent, 'one', 'web');
  const other = path.join(parent, 'two', 'web');
  const base = path.join(parent, 'reviews');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const key = 'pr-1';
  fs.mkdirSync(main, { recursive: true });
  git(main, 'init', '-qb', 'main');
  const commit = (text: string) => {
    fs.writeFileSync(path.join(main, 'file'), text);
    git(main, 'add', 'file');
    git(main, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', text);
    return git(main, 'rev-parse', 'HEAD');
  };
  const a = commit('first');
  fs.writeFileSync(path.join(main, 'ignored.txt'), 'tracked at second commit');
  git(main, 'add', 'ignored.txt');
  const b = commit('second');
  git(parent, 'clone', '-q', main, other);
  const dir = await worktreeAt(main, base, key, a);
  const second = await worktreeAt(other, base, key, b);
  assert.notEqual(dir, second);
  assert.equal(await worktreePath(dir, base, key), dir);
  assert.equal(await worktreeAt(main, base, key, a), dir);
  assert.deepEqual(await managedWorktrees(main, base), [fs.realpathSync(dir)]);
  await assert.rejects(removeManaged(main, base, second), /verify/);
  await assert.rejects(worktreeAt(main, base, key, 'f'.repeat(40)), /rev-parse/);
  const foreign = await worktreePath(main, base, 'other');
  fs.symlinkSync(second, foreign, 'dir');
  await assert.rejects(worktreeAt(main, base, 'other', a), /verify/);
  fs.unlinkSync(foreign);
  fs.mkdirSync(foreign);
  await assert.rejects(worktreeAt(main, base, 'other', a), /verify/);
  git(main, 'worktree', 'add', '-q', '--detach', foreign, a);
  await assert.rejects(worktreeAt(main, base, 'other', b), /verify/);
  assert.deepEqual(await managedWorktrees(main, base), [fs.realpathSync(dir)]);
  assert.equal(git(second, 'rev-parse', 'HEAD'), b);
  assert.equal(git(foreign, 'rev-parse', 'HEAD'), a);
  git(dir, 'checkout', '-qb', 'mine');
  await assert.rejects(worktreeAt(main, base, key, b), /verify/);
  assert.equal(git(dir, 'branch', '--show-current'), 'mine');
  git(dir, 'checkout', '-q', '--detach', b);
  await assert.rejects(checkManaged(main, base, dir, key), /verify/);
  git(dir, 'checkout', '-q', '--detach', a);
  git(main, 'config', 'status.showUntrackedFiles', 'no');
  fs.writeFileSync(path.join(dir, 'local'), 'keep');
  await assert.rejects(worktreeAt(main, base, key, b), /Uncommitted/);
  await assert.rejects(removeManaged(main, base, dir), /Uncommitted/);
  assert.equal(fs.readFileSync(path.join(dir, 'local'), 'utf8'), 'keep');
  fs.unlinkSync(path.join(dir, 'local'));
  fs.appendFileSync(path.join(main, '.git', 'info', 'exclude'), '\nignored.txt\n');
  fs.writeFileSync(path.join(dir, 'ignored.txt'), 'keep');
  await assert.rejects(worktreeAt(main, base, key, b), /checkout/);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), a);
  await assert.rejects(removeManaged(main, base, dir), /ignored files/);
  assert.equal(fs.readFileSync(path.join(dir, 'ignored.txt'), 'utf8'), 'keep');
  fs.unlinkSync(path.join(dir, 'ignored.txt'));
  const otherReview = sampleState({ kind: 'branch', branch: 'another', baseRef: 'main', mergeBase: a });
  const data = prepareReviewDir(dir, otherReview.key);
  fs.mkdirSync(data);
  fs.writeFileSync(stateFile(data), JSON.stringify(otherReview));
  writeCurrent(dir, otherReview.key);
  await assert.rejects(worktreeAt(main, base, key, b), /Another review/);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), a);
  clearCurrent(dir);
  await worktreeAt(main, base, key, b);
  assert.equal(git(dir, 'rev-parse', 'HEAD'), b);
  git(main, 'worktree', 'lock', dir);
  await assert.rejects(removeManaged(main, base, dir), /locked/);
  assert.deepEqual(savedReviews(main), []);
  assert.equal(savedReviews(dir)[0].key, otherReview.key);
  git(main, 'worktree', 'unlock', dir);
  assert.deepEqual(await removeManaged(main, base, dir), [otherReview.key]);
  assert.equal(savedReviews(main)[0].key, otherReview.key);
  assert.ok(!fs.existsSync(dir));
  git(other, 'checkout', '-qb', 'tracks-review');
  fs.mkdirSync(path.join(other, '.decompr'));
  fs.writeFileSync(path.join(other, '.decompr', 'current'), 'from git');
  git(other, 'add', '-f', '.decompr');
  git(other, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'tracked state');
  git(other, 'checkout', '-q', 'main');
  prepareReviewDir(other, key);
  writeCurrent(other, key);
  await assert.rejects(checkoutBranch(other, 'tracks-review'), /tracks .decompr/);
  await assert.rejects(worktreeAt(other, base, key, 'tracks-review'), /tracks .decompr/);
  assert.equal(git(other, 'branch', '--show-current'), 'main');
  assert.equal(fs.readFileSync(path.join(other, '.decompr', 'current'), 'utf8').trim(), key);
});

test('posting confirms the exact body and destination, and rechecks the PR, draft and thread', async () => {
  const remote = parseRemote('https://github.com/demo/web')!;
  const original: Post = { remote, id: 7, anchor: { file: 'x', range: [2, 3] }, body: 'long'.repeat(600), checkout: 'old', reviewed: 'old' };
  let snapshot: Post | undefined = original;
  let head = 'current';
  let requests = 0;
  const pr = { id: 7, sourceRef: 'feature', targetRef: 'main', title: '', description: '', url: '' };
  const forge: Forge = {
    kind: 'github', getPr: async () => ({ ...pr, headSha: head }),
    listOpenPrs: async () => [], findPrForBranch: async () => undefined, reviewerId: async () => undefined,
    listThreads: async () => [], createThread: async () => { requests++; }, reply: async () => { requests++; },
  };
  const read = async () => snapshot;
  assert.equal(await confirmAndPost(forge, read, async (title, text, warning) => {
    assert.match(title, /GitHub demo\/web .*PR #7 .*x:2-3/);
    assert.equal(text, original.body);
    assert.match(warning!, /differ/);
    return false;
  }), false);
  for (const next of [undefined, { ...original, body: 'edit' }, { ...original, anchor: {} }, { ...original, id: 8 }]) {
    snapshot = original;
    await assert.rejects(confirmAndPost(forge, read, async () => { snapshot = next; return true; }), /changed/);
  }
  snapshot = original;
  await assert.rejects(confirmAndPost(forge, read, async () => { head = 'new'; return true; }), /changed/);
  snapshot = { ...original, thread: '12' };
  await assert.rejects(confirmAndPost(forge, read, async () => true), /changed/);
  await assert.rejects(confirmAndPost({ ...forge, getPr: async () => { throw new Error('missing PR'); } }, read,
    async () => assert.fail('cannot confirm a missing PR')), /missing PR/);
  assert.equal(requests, 0);
  snapshot = original;
  await assert.rejects(confirmAndPost({ ...forge, createThread: async () => { requests++; throw new Error('offline'); } },
    read, async () => true), /uncertain/);
  assert.equal(requests, 1);
  let prompts = 0;
  const rejected = { ...forge, createThread: async () => { requests++; throw new ForgeError(422, 'invalid location'); } };
  assert.equal(await confirmAndPost(rejected, read, async (title, body) => {
    if (++prompts === 1) return true;
    assert.match(title, /PR-level/);
    assert.equal(body, '`x:2-3`\n\n' + original.body);
    return false;
  }), false);
  assert.equal(prompts, 2);
  assert.equal(requests, 2);
  const locations: string[] = [];
  assert.ok(await confirmAndPost({
    ...forge, createThread: async (_pr, anchor) => {
      locations.push(anchor.file ?? 'PR');
      if (anchor.file) throw new ForgeError(400, 'bad location');
    },
  }, read, async () => { prompts++; return true; }));
  assert.deepEqual(locations, ['x', 'PR']);
  assert.equal(prompts, 4);

  for (const lines of [undefined, ['new text']]) {
    const at = locate({ file: 'x', range: [1, 1], anchorText: 'removed' }, () => lines);
    snapshot = { ...original, anchor: { file: at.file, range: at.range }, note: at.note };
    assert.equal(await confirmAndPost(forge, read, async (title, _body, warning) => {
      assert.match(title, lines ? /whole file/ : /PR-level/);
      assert.match(warning!, lines ? /code changed/ : /file is gone/);
      return false;
    }), false);
    assert.equal(requests, 2);
  }
});

test('confirmed GitHub and Azure DevOps comments and replies send one matching POST each', async () => {
  for (const url of ['https://github.com/demo/web', 'https://dev.azure.com/demo/team/_git/web']) {
    const remote = parseRemote(url)!;
    const gh = remote.kind === 'github';
    const posts: { path: string; data: any }[] = [];
    const forge = createForge(remote, async (target, init) => {
      const path = new URL(target).pathname;
      if (init?.method === 'POST') {
        posts.push({ path, data: JSON.parse(String(init.body)) });
        return Response.json({});
      }
      if (path.endsWith('/comments')) return Response.json([{ id: 12, body: 'hello' }]);
      if (path.endsWith('/threads')) return Response.json({ value: [{ id: 12, comments: [{ id: 1, content: 'hello' }] }] });
      return Response.json(gh ? { number: 7, head: { sha: 'h', ref: 'b' }, base: { ref: 'm' } }
        : { pullRequestId: 7, lastMergeSourceCommit: { commitId: 'h' } });
    });
    const post = async (anchor: Post['anchor'], thread?: string) => {
      const n = posts.length;
      const read = async () => ({ remote, id: 7, anchor, thread, body: 'inspect me', checkout: 'h', reviewed: 'h' });
      await confirmAndPost(forge, read, async () => false);
      assert.equal(posts.length, n);
      await confirmAndPost(forge, read, async (title, body) => {
        assert.ok(title.includes(gh ? 'GitHub demo/web' : 'Azure DevOps demo/team/web'));
        assert.equal(body, 'inspect me');
        if (thread) assert.ok(title.includes(thread === 'i12' ? 'new PR-level' : 'reply to thread 12'));
        return true;
      });
      assert.equal(posts.length, n + 1);
      return posts[n];
    };
    for (const range of [[2, 2], [2, 4]] as [number, number][]) {
      const { path, data } = await post({ file: 'file.ts', range, endLineLength: 5 });
      assert.ok(path.endsWith(gh ? '/pulls/7/comments' : '/pullRequests/7/threads'));
      if (gh) {
        assert.deepEqual(data, { body: 'inspect me', path: 'file.ts', commit_id: 'h', line: range[1], side: 'RIGHT',
          ...(range[1] === 4 ? { start_line: 2, start_side: 'RIGHT' } : {}) });
      } else {
        assert.deepEqual(data.threadContext, { filePath: '/file.ts', rightFileStart: { line: 2, offset: 1 },
          rightFileEnd: { line: range[1], offset: 6 } });
        assert.equal(data.comments[0].content, 'inspect me');
      }
    }
    const file = await post({ file: 'file.ts' });
    if (gh) assert.equal(file.data.subject_type, 'file');
    else assert.deepEqual(file.data.threadContext, { filePath: '/file.ts' });
    const whole = await post({});
    assert.ok(whole.path.endsWith(gh ? '/issues/7/comments' : '/pullRequests/7/threads'));
    assert.equal(whole.data.threadContext, undefined);
    const reply = await post({}, '12');
    assert.ok(reply.path.endsWith(gh ? '/pulls/7/comments/12/replies' : '/pullRequests/7/threads/12/comments'));
    assert.deepEqual(reply.data, gh ? { body: 'inspect me' } : { content: 'inspect me', parentCommentId: 1, commentType: 1 });
    if (gh) assert.deepEqual(await post({}, 'i12'), whole);
  }
});

test('formerly colliding reviews keep separate drafts, findings, progress, agents and pins across moves and deletion', async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'decompr-identities-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, 'repo');
  const tree = path.join(parent, 'linked');
  fs.mkdirSync(root);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  const commit = (text: string) => {
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', text);
    return git('rev-parse', 'HEAD');
  };
  const heads = [commit('one'), commit('two')];
  git('worktree', 'add', '-q', '--detach', tree, heads[0]);
  const pairs: [ReviewIdentity, ReviewIdentity][] = [
    [['branch', 'fix/a', 'main'], ['branch', 'fix-a', 'main']],
    [['branch', 'case', 'release/a'], ['branch', 'case', 'release-a']],
    [['branch', 'topic', 'main'], ['branch', 'Topic', 'main']],
    [['branch', 'é', 'main'], ['branch', 'e\u0301', 'main']],
    [['branch', 'x'.repeat(500), 'main'], ['branch', 'x'.repeat(501), 'main']],
    [['commits', 'a'.repeat(40), 'b'.repeat(40)], ['commits', 'a'.repeat(39) + 'f', 'b'.repeat(40)]],
    [['working', 'branch', 'topic', 'main'], ['branch', 'topic', 'main']],
    [prIdentity(parseRemote('https://github.com/demo/web'), 2), prIdentity(parseRemote('https://dev.azure.com/demo/x/_git/web'), 2)],
  ];
  for (const pair of pairs) {
    const [a, b] = pair.map(keyFor);
    for (const [i, identity] of pair.entries()) {
      const key = keyFor(identity);
      const dir = prepareReviewDir(root, key);
      fs.mkdirSync(dir);
      const remote = identity[0] === 'pr' ? parseRemote(i ? 'https://dev.azure.com/demo/x/_git/web' : 'https://github.com/demo/web') : undefined;
      const pr = remote && { id: 2, sourceRef: 'feature', targetRef: 'main', title: '', description: '', url: '', headSha: heads[i] };
      const state = newState({ key, identity, kind: pr ? 'pr' : 'branch', pr, remote, baseRef: 'main', mergeBase: heads[0] });
      state.comments.push({ id: 'c1', threadId: 'd1', body: key, ts: 1 });
      state.viewed = { file: { hash: key } };
      state.agent = { integration: 'fake', cli: 'test', root, started: true, handle: 'test', identity: key };
      fs.writeFileSync(stateFile(dir), JSON.stringify(state));
      fs.writeFileSync(agentFile(dir), JSON.stringify({ body: key }));
      await pin(root, key, heads[i]);
    }
    writeCurrent(root, b);
    moveReview(root, tree, a);
    assert.equal(readCurrent(root), b);
    const moved = matchingReview(savedReviews(tree), pair[0])!;
    assert.deepEqual([moved.state.agent?.identity, moved.state.agent?.moved, moved.state.comments[0].body, moved.state.viewed?.file.hash],
      [a, true, a, a]);
    assert.equal(JSON.parse(fs.readFileSync(agentFile(reviewDir(tree, a)), 'utf8')).body, a);
    assert.equal(await pinned(tree, a), heads[0]);
    archiveReview(tree, a);
    assert.equal(matchingReview(savedReviews(tree), pair[0])!.state.agent, undefined);
    deleteReview(tree, a);
    await unpin(tree, a);
    assert.equal(await pinned(root, a), undefined);
    assert.equal(await pinned(root, b), heads[1]);
    const kept = matchingReview(savedReviews(root), pair[1])!.state;
    assert.deepEqual([kept.agent?.identity, kept.comments[0].body, kept.viewed?.file.hash], [b, b, b]);
    assert.equal(JSON.parse(fs.readFileSync(agentFile(reviewDir(root, b)), 'utf8')).body, b);
    archiveReview(root, b);
    deleteReview(root, b);
    await unpin(root, b);
  }
});

test('missing or mismatched identities cannot be opened or archived', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'decompr-identity-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const state = sampleState({ branch: 'fix/a', kind: 'branch', baseRef: 'origin/main', mergeBase: 'base' });
  const dir = prepareReviewDir(root, state.key);
  fs.mkdirSync(dir);
  fs.writeFileSync(stateFile(dir), JSON.stringify({ ...state, agent: { handle: 'unverified', started: true } }));
  assert.deepEqual(savedReviews(root), [{ root, key: state.key, state }]);
  for (const change of [{ identity: undefined }, { key: undefined }, { identity: ['branch', 'fix-a', 'origin/main'] }]) {
    const bytes = JSON.stringify({ ...state, ...change });
    fs.writeFileSync(stateFile(dir), bytes);
    assert.throws(() => archiveReview(root, state.key), /identity/);
    assert.deepEqual(savedReviews(root), []);
    assert.equal(fs.readFileSync(stateFile(dir), 'utf8'), bytes);
  }
});
