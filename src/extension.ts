import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Auth } from './auth';
import { PrBrowser } from './prBrowser';
import { remoteLabel } from './remote';
import { checkoutBranch, checkoutFile, currentBranch, headSha, showFile, uncommitted, unpin, type ChangedFile } from './git';
import { REST_ID } from './guide';
import { FILE_VIEW, GUIDE_VIEW, GuidePanel, type PanelMessage } from './guidePanel';
import { sameAgent } from './agentController';
import { AgentRegistry, type AgentBinding } from './agentHost';
import { HerdrHost } from './herdrHost';
import { CodexResume } from './codexResume';
import { expectedHead, prIdentity, sameIdentity, reviewBranch, reviewForBranch, reviewName, uncommittedWhy, whyHidden, type SavedReview } from './model';
import { BASE_SCHEME, OVERVIEW_SCHEME, Session } from './session';
import { archiveReview, clearCurrent, deleteReview, readCurrent, savedKeys, savedReviews, writeCurrent } from './store';
import { forgeFromOrigin, removeWorktrees, reviewRoot, startReview, vscodeUi, type ReviewSelection, type StartDeps } from './startReview';
import { OVERVIEW_NAME, RComment, ThreadView, overviewUri } from './threads';
import { ReviewTree, type Node } from './tree';

/** Every multi-file diff tab this extension opens starts with this, which is how its tabs are told apart. */
const TAB = 'DecomPR: ';
const ALL_CHANGES = `${TAB}all changes`;

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};
/** True when two spellings name the same folder. */
const samePath = (a: string, b: string) => a === b || real(a) === real(b);

async function setupCodexResume(codex: CodexResume) {
  const installed = codex.enabled();
  const trust = 'Type /hooks in Codex, open SessionStart and trust “Saving DecomPR conversation ID”.';
  const open = installed ? 'Open Codex' : 'Install and Open Codex';
  const remove = 'Remove Hook';
  const pick = await vscode.window.showInformationMessage(
    installed ? 'DecomPR’s Codex hook is installed. Check trust in Codex with /hooks.' : 'Resume future Codex reviews after a Herdr terminal ends?',
    {
      modal: true,
      detail: [
        installed ? 'Removing the hook stops new captures. Saved IDs stay with their reviews.'
          : 'DecomPR will add a SessionStart hook and a helper that uses node on your PATH. Other hooks stay in place.',
        codex.file,
        'Only new DecomPR launches using codex --no-daemon save a conversation ID. No prompts or transcripts are copied.',
        trust,
      ].join('\n\n'),
    }, open, ...(installed ? [remove] : ['Install Only']),
  );
  if (!pick) return;
  if (pick === remove) {
    codex.configure(false);
    void vscode.window.showInformationMessage('DecomPR removed its Codex resume hook.');
    return;
  }
  if (!installed) codex.configure(true);
  if (pick === open) {
    vscode.window.createTerminal({
      name: 'DecomPR · Type /hooks in Codex',
      shellPath: 'codex', shellArgs: ['--no-daemon'],
      message: trust,
    }).show();
  }
  void vscode.window.showInformationMessage(
    trust + ' Then close the setup terminal and start a new Codex agent in DecomPR.',
  );
}

/** What activate() hands back. Only test/host/run.ts uses it. */
export interface Api {
  session: () => Session | undefined;
  threads: ThreadView;
  /** Re-decides whether the saved review should be on screen. */
  sync: () => Promise<void>;
  /** End Review → Pause, and → Archive, for the review on screen. */
  pause: () => Promise<void>;
  archive: () => Promise<void>;
  /** Takes an archived review that is being looked at off screen. It stays archived. */
  putAway: () => Promise<void>;
  /** Deletes the review that is current in this window's folder. */
  remove: () => Promise<void>;
  resume: () => Promise<void>;
  /** Checks out the saved review's branch, resuming the review if it was paused. Resolves to why it did not, if so. */
  switchBranch: () => Promise<string | undefined>;
  view: vscode.TreeView<unknown>;
  tree: ReviewTree;
  /** The Review Guide panel: its last model, and a way to act as the page would. */
  panel: GuidePanel;
  panelAct: (m: PanelMessage) => Promise<unknown>;
  /** Start Review, with the UI and forge optionally replaced. */
  start: (over?: Partial<StartDeps>) => Promise<void>;
  browse: (over?: Partial<StartDeps>) => Promise<PrBrowser | undefined>;
}

export async function activate(ctx: vscode.ExtensionContext): Promise<Api> {
  const out = vscode.window.createOutputChannel('DecomPR');
  const log = (s: string) => out.appendLine(`${new Date().toISOString().slice(11, 19)} ${s}`);
  const auth = new Auth(ctx.secrets, log);
  log(`DecomPR ${ctx.extension.packageJSON.version} activated`);

  let session: Session | undefined;
  const current = () => session;
  const threads = new ThreadView(current);
  const tree = new ReviewTree(current);
  // Only files carry a check mark ("viewed"), so a section's state is never worked out from its children.
  const view = vscode.window.createTreeView('decompr.files', { treeDataProvider: tree, manageCheckboxStateManually: true });
  const setContext = (key: string, value: unknown) => vscode.commands.executeCommand('setContext', key, value);
  const overviewChanged = new vscode.EventEmitter<vscode.Uri>();
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = 'decompr.agentMenu';
  /** The file the editor is on, when it is part of the review. The panel's "This File" view follows it. */
  let currentFile: string | undefined;
  /** The section whose files are open together as one diff, while that tab is the one in front. The panel then shows the section. */
  let currentGroup: string | undefined;
  /** The file a tour step opened, while the editor is still on it. Back and Forward then return to it as a tour step. */
  let byTour: string | undefined;
  let browser: PrBrowser | undefined;
  let navigator: vscode.WebviewView | undefined;
  let reviewing = false;
  let panel: GuidePanel | undefined;
  /**
   * Where this review has been: the files and sections the panel was on, oldest first, and which one it is on now.
   * VS Code's own Go Back cannot reopen a review diff once another has taken its tab, so the review keeps its own.
   */
  type Place = { file: string; line?: number; step?: { id: string; index: number } } | { group: string };
  const trail: Place[] = [];
  let trailAt = -1;
  const samePlace = (a: Place, b: Place) =>
    'group' in a ? 'group' in b && a.group === b.group : 'file' in b && a.file === b.file && a.step?.id === b.step?.id && a.step?.index === b.step?.index;
  /** Notes that the panel moved to another file or section. Arriving where Back or Forward just went adds nothing. */
  const visit = () => {
    // A file a tour step opened is remembered with its step, so coming back to it comes back to the tour.
    const step = byTour && byTour === currentFile ? tree.tourAt : undefined;
    const here: Place | undefined = currentGroup ? { group: currentGroup } : currentFile ? { file: currentFile, ...(step ? { step } : {}) } : undefined;
    if (!here || (trailAt >= 0 && samePlace(trail[trailAt], here))) return;
    trail.splice(trailAt + 1, trail.length, here);
    if (trail.length > 100) trail.shift();
    trailAt = trail.length - 1;
  };
  /** Whether the panel is on nothing though the review has been somewhere: every editor was closed. */
  const nowhere = () => !currentFile && !currentGroup && trailAt >= 0;
  const forget = () => {
    trail.length = 0;
    trailAt = -1;
  };
  const drawPanel = () => {
    const nav = { back: trailAt > 0 || nowhere(), forward: trailAt < trail.length - 1 };
    // The arrows in the "This File" header are VS Code's own buttons, so they are switched on and off through context keys.
    void setContext('decompr.canBack', nav.back);
    void setContext('decompr.canForward', nav.forward);
    panel?.update(session?.panelModel({ current: currentFile, group: currentGroup, tourAt: tree.tourAt, nav }));
  };

  const update = () => {
    threads.render();
    tree.refresh();
    overviewChanged.fire(overviewUri);
    // With an agent attached, the list offers "show it" instead of "start one".
    void setContext('decompr.agent', !!session?.state.agent);
    void setContext('decompr.canConnect', !!session?.canConnect);
    void setContext('decompr.canShow', !!session?.canShow);
    void setContext('decompr.recover', !!session?.agentView?.replace);
    // With no PR there is nothing to promote to, so asking for the fix takes the front seat on a comment.
    void setContext('decompr.pr', !!session?.state.pr);
    // An archived review on screen is being looked at: it can be put away or deleted, not paused or archived again.
    void setContext('decompr.archived', !!session?.state.archived);
    if (!session) {
      tree.tourAt = undefined;
      currentFile = undefined;
      currentGroup = undefined;
      byTour = undefined;
      forget();
      void setContext('decompr.tour', false);
      drawPanel();
      return status.hide();
    }
    drawPanel();
    view.description = session.changed.length ? `${session.viewedCount} of ${session.changed.length} viewed` : undefined;
    const a = session.state.agent;
    const warn = new vscode.ThemeColor('statusBarItem.warningBackground');
    if (!a) {
      status.text = '$(hubot) Review: no agent';
      status.tooltip = session.canConnect ? 'Start or connect a review agent' : 'Start a review agent';
      status.backgroundColor = undefined;
    } else {
      const v = session.agentView!;
      status.text = `$(${v.icon}) Review agent ${a.handle}: ${v.text}`;
      const recovery = a.conversationId ? 'Conversation ID saved for recovery'
        : a.conversationProvider === 'codex' ? 'No conversation ID yet. Check SessionStart in Codex with /hooks.' : undefined;
      status.tooltip = [a.cli, session.agent?.where, v.detail, recovery].filter(Boolean).join(' — ');
      status.backgroundColor = v.attention ? warn : undefined;
    }
    status.show();
  };

  const config = () => vscode.workspace.getConfiguration('decompr');
  const integrations = new AgentRegistry(() => config().get<string>('integration', 'herdr'));
  const codex = new CodexResume();
  integrations.register('herdr', () => new HerdrHost(() => ({
    codex,
    setupCodex: async () => { await vscode.commands.executeCommand('decompr.setupCodexResume'); },
    hcPath: config().get<string>('hcPath'),
    appPath: config().get<string>('herdrAppPath'),
    agents: config().get<Record<string, string[]>>('agents', {}),
    group: config().get<string>('herdrSpace', 'decompr'),
    requireStatus: config().get<boolean>('requireAgentStatus', true),
  }), log));
  ctx.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('decompr.integration')) update();
  }));

  /** The agent the review on screen in a checkout started itself, which archiving the review ends. A connected agent is left alone. */
  const ownAgent = (root: string | undefined) => {
    const a = root && Session.exists(root) ? Session.readState(root).agent : undefined;
    return a?.started ? a : undefined;
  };
  /** Ends an agent a review started. */
  const endAgent = async (a?: AgentBinding) => {
    if (!a?.started) return;
    try {
      await integrations.end(a);
      log(`ended the review's agent ${a.handle}`);
    } catch (e) {
      log(`could not end ${a.handle}: ${e instanceof Error ? e.message : String(e)}`);
      void vscode.window.showWarningMessage(`DecomPR: could not end ${a.handle}. Check ${a.integration}, it may still be running.`);
    }
  };

  // The navigator and native review tree share one Activity Bar container.
  const reviewMode = async (anchor = '') => {
    if (!session) return;
    reviewing = true;
    browser?.closePreview();
    browser?.detach();
    await setContext('decompr.reviewing', true);
    await vscode.commands.executeCommand('decompr.files.focus', { preserveFocus: true });
    await panel?.reveal(anchor);
  };

  let lastCheckout: { root: string; branch?: string } | undefined;
  const open = async (root: string) => {
    session?.dispose();
    forget();
    session = new Session(root, auth, integrations, log, ctx.extension.packageJSON.version);
    lastCheckout = { root, branch: reviewBranch(session.state) };
    session.onChange(update);
    view.description = undefined;
    await setContext('decompr.saved', '');
    await setContext('decompr.active', true);
    await session.refresh();
    await reviewMode();
    log(`opened review in ${root}`);
  };

  /** Closes every tab this extension opened: the overview and the review diffs. */
  const closeTabs = async () => {
    const ours = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter((t) => {
        const i = t.input;
        const uris = i instanceof vscode.TabInputText ? [i.uri] : i instanceof vscode.TabInputTextDiff ? [i.original, i.modified] : [];
        // VS Code appends a file count to the all-changes tab's label. The overview's rendered page is a web view named after it.
        const overviewPage = i instanceof vscode.TabInputWebview && t.label.endsWith(OVERVIEW_NAME);
        return overviewPage || t.label.startsWith(TAB) || uris.some((u) => u.scheme === OVERVIEW_SCHEME || u.scheme === BASE_SCHEME);
      });
    if (ours.length) await vscode.window.tabGroups.close(ours);
  };

  /** The overview as text, which is where threads about the review as a whole are read and written. */
  const overviewText = () => vscode.window.showTextDocument(overviewUri, { preview: false });
  /** The overview as a rendered page, for reading. A rendered page cannot hold comment threads. */
  const overviewPage = async () => {
    try {
      await vscode.commands.executeCommand('markdown.showPreview', overviewUri);
    } catch {
      await overviewText(); // VS Code's Markdown preview is switched off
    }
  };

  /** Takes the review off screen: threads, file list, status bar, tabs. Nothing on disk changes. */
  const hide = async (why: 'closed' | 'otherBranch' | 'closedOtherBranch' | 'offScreen' | undefined, note?: string) => {
    const had = !!session;
    session?.dispose();
    session = undefined;
    view.description = note;
    if (reviewing && panel?.visible) await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
    await setContext('decompr.active', false);
    await setContext('decompr.saved', why ?? '');
    update();
    if (why && reviewing) {
      reviewing = false;
      await setContext('decompr.reviewing', false);
    }
    if (had) {
      await closeTabs();
      log(`review hidden${why ? ` (${why})` : ''}`);
    }
  };

  /** The folder of this window that has saved reviews, whether or not one of them is on screen. */
  const savedRoot = () => (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath).find((p) => savedKeys(p).length > 0);

  /**
   * The one place that decides which saved review is on screen, if any. A checkout
   * names one of its reviews as current. That review shows only while it is not
   * closed and the checkout is on the branch it was started on; switch away and it
   * steps aside, switch back and it returns. Switch to a branch another saved
   * review belongs to, and that review becomes the current one.
   */
  const doSync = async () => {
    try {
      const root = savedRoot();
      if (!root) {
        lastCheckout = undefined;
        return await hide(undefined);
      }
      const branch = await currentBranch(root);
      const switched = !lastCheckout || !samePath(root, lastCheckout.root) || lastCheckout.branch !== branch;
      lastCheckout = { root, branch };
      const now = Session.exists(root) ? Session.readState(root) : undefined;
      // Archiving clears the current pointer. Only a branch switch should bring another review forward.
      if (branch && (now ? reviewBranch(now) !== branch : switched)) {
        const next = reviewForBranch(savedReviews(root), branch);
        if (next) {
          writeCurrent(root, next);
          log(`the checkout is on ${branch}: its saved review ${next} is the current one`);
        }
      }
      if (!Session.exists(root)) {
        // Reviews are kept here, and none of them belongs on screen. Quick Pick lists them.
        const all = savedReviews(root);
        const archived = all.filter((r) => r.state.archived).length;
        const n = all.length - archived;
        const note = [n ? `${n} saved ${n === 1 ? 'review' : 'reviews'}` : '', archived ? `${archived} archived` : ''].filter(Boolean).join(' · ');
        return await hide('offScreen', note);
      }
      const st = Session.readState(root);
      const exact = expectedHead(st);
      if (exact && (await headSha(root) !== exact || (st.checkout && branch))) {
        return hide('offScreen', 'Checkout changed. Reopen the saved review.');
      }
      const why = whyHidden(st, branch);
      if (why) {
        const name = st.pr ? `PR #${st.pr.id}` : `diff against ${st.baseRef}`;
        // A paused review can also belong to another branch. Both are said, so what Resume has to do is no surprise.
        const away = whyHidden({ ...st, closed: false }, branch) === 'otherBranch';
        const note = [name, st.closed ? 'paused' : '', away ? `on branch ${reviewBranch(st)}` : ''].filter(Boolean).join(' · ');
        return await hide(st.closed && away ? 'closedOtherBranch' : why, note);
      }
      // Start Review names the folder as git does, which differs from the workspace's spelling when a link is
      // involved. Compared as written, the open review would be thrown away and reopened on every sync.
      if (!session || !samePath(session.root, root) || session.key !== readCurrent(root) || session.state.checkout !== st.checkout) await open(root);
      // Git reported a change, or the window came back: a discard, commit or pull may have changed the files.
      else await session.refreshLocal();
    } catch (e) {
      log(`sync: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  let chain: Promise<void> = Promise.resolve();
  const sync = () => (chain = chain.then(doSync)); // one at a time
  let syncTimer: NodeJS.Timeout | undefined;
  const syncSoon = () => {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => void sync(), 400);
  };

  const start = async (over: Partial<StartDeps> = {}, folder?: string, selected?: ReviewSelection) => {
    const root = await startReview({
      ui: vscodeUi,
      log,
      // The review on screen steps aside for the next one. It stays saved, and its agent keeps running.
      beforeReplace: () => hide(undefined),
      working: () => (session?.agent?.status === 'working' ? session.state.agent?.handle : undefined),
      endAgent: (r) => endAgent(r.state.agent),
      archive: archiveSaved,
      remove: removeSaved,
      forgeFor: forgeFromOrigin(auth),
      ...over,
    }, folder, selected);
    if (root) {
      const preview = browser?.shown;
      await open(root);
      const s = current();
      const preferred = preview?.pr === s?.state.pr?.id ? preview?.file : undefined;
      const file = s?.changed.find((f) => f.path === preferred) ?? s?.changed[0];
      if (s && file) await openAt(s, file.path);
    } else {
      await sync();
    }
  };

  const prepareBrowser = async (over: Partial<StartDeps> = {}, folder?: string) => {
    const root = folder ?? await reviewRoot(over.ui ?? vscodeUi);
    if (!root) return;
    if (browser && samePath(browser.root, root) && !over.forgeFor) return browser;
    const found = await (over.forgeFor ?? forgeFromOrigin(auth))(root);
    const label = found?.remote ? remoteLabel(found.remote) : path.basename(root);
    browser?.dispose();
    browser = new PrBrowser(ctx.extensionUri, root, label, found?.forge, (selection) => start(over, root, selection),
      () => ({
        current: session ? reviewName(session.state) : undefined,
        activePR: session && samePath(session.root, root) && !session.state.archived && session.state.pr &&
          sameIdentity(session.state.identity, prIdentity(found?.remote, session.state.pr.id)) ? session.state.pr.id : undefined,
      }), reviewMode);
    return browser;
  };

  const browse = async (over: Partial<StartDeps> = {}, folder?: string) => {
    const firstEntry = !browser;
    const model = await prepareBrowser(over, folder);
    if (!model) return;
    if ((!reviewing && firstEntry) || (reviewing && panel?.visible)) await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
    reviewing = false;
    await setContext('decompr.reviewing', false);
    await vscode.commands.executeCommand('decompr.navigator.focus');
    if (navigator) model.attach(navigator);
    return model;
  };

  const afterReview = async (root: string) => {
    await sync();
    if (!session) await browse({}, root);
  };

  /** Takes the review off screen until it is resumed. Its agent is left alone, as it is when another review takes the screen. */
  const pauseReview = async () => {
    if (!session) return;
    session.state.closed = true;
    session.save();
    await afterReview(session.root);
  };
  /**
   * Archives one saved review: it is done. The agent it started is ended, one it was connected to is let go of,
   * and it goes off screen. Its files and its pin stay, so it can be looked at as it was, or resumed.
   */
  const verifySaved = (r: SavedReview) => {
    const state = Session.readState(r.root, r.key);
    if (state.archived !== r.state.archived || !sameIdentity(state.identity, r.state.identity) || !sameAgent(state.agent, r.state.agent)) {
      throw new Error('This saved review changed. Reopen saved reviews.');
    }
  };
  const archiveSaved = async (r: SavedReview) => {
    verifySaved(r);
    if (session && samePath(session.root, r.root) && session.key === r.key) await hide(undefined);
    verifySaved(r);
    archiveReview(r.root, r.key);
    await endAgent(r.state.agent);
    log(`archived the review ${r.key} in ${r.root}`);
  };
  const archiveCurrent = async () => {
    const r = currentSaved();
    if (!r || r.state.archived) return;
    await archiveSaved(r);
    await afterReview(r.root);
  };
  /** Takes an archived review that was being looked at off screen. It stays archived. */
  const putAway = async () => {
    if (!session?.state.archived) return;
    const root = session.root;
    await hide(undefined);
    clearCurrent(root);
    await afterReview(root);
  };
  /**
   * Brings the saved review back: checks out its branch when the checkout is on
   * another one, and resumes the review if it was paused. Uncommitted changes
   * stop the switch, since git would carry them onto the review's branch.
   * Resolves to why it did not switch, if so.
   */
  const resumeReview = async (): Promise<string | undefined> => {
    const root = savedRoot();
    if (!root || !Session.exists(root)) return undefined;
    const st = Session.readState(root);
    const exact = expectedHead(st);
    if (exact && ((await headSha(root)) !== exact || (st.checkout && await currentBranch(root)))) {
      const why = 'Checkout changed. Use Saved & paused to reopen this review.';
      void vscode.window.showWarningMessage(why);
      return why;
    }
    const want = st.checkout ? undefined : reviewBranch(st);
    if (want && whyHidden({ ...st, closed: false }, await currentBranch(root)) === 'otherBranch') {
      const dirty = await uncommitted(root);
      if (dirty.length) {
        const why = uncommittedWhy(dirty.length, want);
        void vscode.window.showWarningMessage(`DecomPR: ${why}`);
        return why;
      }
      try {
        await vscode.window.withProgress({ location: { viewId: 'decompr.files' } }, () => checkoutBranch(root, want));
      } catch (e) {
        // Most often the branch was merged and deleted. The review can still be opened, from the list of saved ones.
        const why = `Could not switch to ${want}. ${e instanceof Error ? e.message : String(e)} If the branch is gone, pick the review in Quick Pick. Then it opens as it was at the commit it last saw.`;
        void vscode.window.showWarningMessage(`DecomPR: ${why}`);
        return why;
      }
      log(`switched to ${want} for the saved review`);
    }
    if (st.closed && readCurrent(root) === st.key) Session.init(root, { ...Session.readState(root, st.key), closed: false });
    await sync();
    return undefined;
  };
  /** Deletes one review: the agent it started, its files and its pin. The other reviews saved beside it stay. Only an archived review is offered this. */
  const removeSaved = async (r: SavedReview) => {
    if (!r.state.archived) return;
    verifySaved(r);
    if (session && samePath(session.root, r.root) && session.key === r.key) await hide(undefined);
    verifySaved(r);
    deleteReview(r.root, r.key);
    await unpin(r.root, r.key);
    await endAgent(r.state.agent);
    log(`deleted the saved review ${r.key} in ${r.root}`);
  };
  /** The review that is current in this window's folder, on screen or not. */
  const currentSaved = (): SavedReview | undefined => {
    const root = savedRoot();
    const key = root && readCurrent(root);
    return root && key ? { root, key, state: Session.readState(root, key) } : undefined;
  };
  const removeReview = async () => {
    const r = currentSaved();
    if (!r) return;
    await removeSaved(r);
    await afterReview(r.root);
  };

  /** The open review, or a nudge to start one. */
  const need = (): Session | undefined => {
    if (!session) void vscode.window.showInformationMessage('No review is open. Run "DecomPR: Start Review".');
    return session;
  };

  /** The review's id for a VS Code thread, registering it first if the person just created it. */
  const ensureThread = (s: Session, thread: vscode.CommentThread): string => {
    const known = threads.idOf(thread);
    if (known) return known;
    const place = threads.placeOf(thread, s);
    const id = s.newThread(place.file, place.range);
    threads.adopt(thread, id);
    return id;
  };

  // A file at an earlier commit. Its path is the working file's own path: VS Code's multi-file diff calls any pair
  // whose two sides have different paths a rename.
  const baseUri = (s: Session, sha: string, file: string) => vscode.Uri.file(path.join(s.root, file)).with({ scheme: BASE_SCHEME, query: sha });
  /** The repo-relative path a base-side URI names. */
  const baseFile = (s: Session, uri: vscode.Uri) => {
    const root = vscode.Uri.file(s.root).path;
    return uri.path.startsWith(`${root}/`) ? uri.path.slice(root.length + 1) : uri.path.slice(1);
  };
  const workingUri = (s: Session, file: string) => {
    const abs = checkoutFile(s.root, file);
    if (!abs) throw new Error(`Cannot open ${file} as a regular file inside this checkout.`);
    return vscode.Uri.file(abs);
  };
  const sides = (s: Session, f: ChangedFile): [vscode.Uri, vscode.Uri] => [
    f.status === 'A' ? baseUri(s, 'none', f.path) : baseUri(s, s.state.mergeBase, f.oldPath ?? f.path),
    f.status === 'D' ? baseUri(s, 'none', f.path) : workingUri(s, f.path),
  ];
  const stacked = (s: Session, files: ChangedFile[]) => {
    const rows: vscode.Uri[][] = [];
    for (const f of files) {
      try {
        rows.push([vscode.Uri.file(path.join(s.root, f.path)), ...sides(s, f)]);
      } catch (e) {
        log(String(e));
      }
    }
    const skipped = files.length - rows.length;
    if (skipped) void vscode.window.showWarningMessage(`DecomPR: skipped ${skipped} unavailable or unsafe file(s). See DecomPR output for details.`);
    return rows;
  };

  /** Opens a file of the review at a line: as a diff when it is part of the change, as itself otherwise. */
  const openAt = async (s: Session, file: string, line?: number) => {
    const options = { preview: true, ...(line ? { selection: new vscode.Range(line - 1, 0, line - 1, 0) } : {}) };
    const f = s.changed.find((c) => c.path === file);
    if (f) {
      // A deleted file has no working file to show, so it too opens as a diff: its old text against nothing.
      const [left, right] = sides(s, f);
      return vscode.commands.executeCommand('vscode.diff', left, right, `${f.path} (review)`, options);
    }
    const abs = checkoutFile(s.root, file);
    if (!abs) return void vscode.window.showInformationMessage(`DecomPR: ${file} is not in this checkout.`);
    await vscode.window.showTextDocument(vscode.Uri.file(abs), options);
  };

  /** Moves the editor to one step of a tour. Past either end it stays on the last or first step. */
  const goStep = async (id: string, index: number) => {
    const s = need();
    const tour = s?.guide.tours.find((t) => t.id === id);
    if (!s || !tour) return;
    const i = Math.max(0, Math.min(index, tour.steps.length - 1));
    const step = tour.steps[i];
    tree.tourAt = { id, index: i };
    await setContext('decompr.tour', true);
    tree.refresh();
    byTour = step.file;
    drawPanel();
    if (step.file) await openAt(s, step.file, s.placeStep(step).line);
    // A step in the file the editor was already on moves no editor, so nothing else would note it.
    if (step.file && step.file === currentFile && !currentGroup) {
      visit();
      drawPanel();
    }
    const note = step.note ? ` — ${step.note.split('\n')[0]}` : '';
    vscode.window.setStatusBarMessage(`$(milestone) ${tour.title} ${i + 1}/${tour.steps.length}: ${step.name}${note}`, 15_000);
  };
  /** Stops walking the tour. The editor stays where it is. */
  const endTour = () => {
    tree.tourAt = undefined;
    byTour = undefined;
    void setContext('decompr.tour', false);
    tree.refresh();
    drawPanel();
  };
  const stepBy = (delta: number) => {
    const first = session?.guide.tours[0];
    if (tree.tourAt) return goStep(tree.tourAt.id, tree.tourAt.index + delta);
    if (first) return goStep(first.id, 0);
    return void vscode.window.showInformationMessage('DecomPR: the guide has no tour.');
  };

  /** Opens a section's changed files stacked in one diff, as a PR page shows them. The panel then shows the section. */
  const openSection = async (s: Session, id: string) => {
    const g = s.group(id);
    if (!g?.files.length) return void vscode.window.showInformationMessage('DecomPR: that section has no changed files.');
    const list = stacked(s, g.files);
    if (!list.length) return;
    await vscode.commands.executeCommand('vscode.changes', TAB + g.title, list);
    currentGroup = id;
    byTour = undefined;
    visit();
    drawPanel();
  };

  /** The repo-relative path of a working file, however its folder is spelled. */
  const relOf = (s: Session, uri: vscode.Uri) => {
    let rel = path.relative(s.root, uri.fsPath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) rel = path.relative(real(s.root), real(uri.fsPath));
    return rel.split(path.sep).join('/');
  };

  /** Back (-1) or forward (1) through the files and sections this review has been on. */
  const travel = async (delta: number) => {
    const s = session;
    // With every editor closed, Back returns to the place that was closed, not the one before it.
    if (delta < 0 && nowhere()) delta = 0;
    const to = trail[trailAt + delta];
    if (!s || !to) return;
    trailAt += delta;
    if ('group' in to) {
      await openSection(s, to.group);
    } else {
      // A place a tour step opened is returned to as that step, while the guide still has it.
      const tour = to.step && s.guide.tours.find((t) => t.id === to.step!.id);
      const onTour = !!tour && to.step!.index < tour.steps.length;
      if (onTour) {
        tree.tourAt = to.step;
        void setContext('decompr.tour', true);
        tree.refresh();
      }
      byTour = onTour ? to.file : undefined;
      await openAt(s, to.file, to.line);
    }
    drawPanel();
  };

  /** The section whose one-diff tab is in front, if one is. VS Code adds a file count to the tab's label. */
  const groupInFront = (s: Session): string | undefined => {
    const label = vscode.window.tabGroups.activeTabGroup.activeTab?.label ?? '';
    if (!label.startsWith(TAB)) return undefined;
    const name = label.slice(TAB.length);
    return s.groupIds.find((id) => {
      const title = s.group(id)?.title;
      return title !== undefined && (name === title || name.startsWith(`${title} (`));
    });
  };

  /**
   * Notes what the editor is on, so the panel can show it: a section open as one
   * diff, or a single review file. Other editors leave it as it was. With every
   * editor closed the panel is on nothing.
   */
  const follow = (editor: vscode.TextEditor | undefined) => {
    const s = session;
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    if (!s) return;
    if (!tab) {
      // While one tab takes another's place there can be a moment with none, so this waits to see that none comes.
      setTimeout(() => {
        if (session !== s || vscode.window.tabGroups.activeTabGroup.activeTab || (!currentFile && !currentGroup)) return;
        currentFile = undefined;
        currentGroup = undefined;
        byTour = undefined;
        drawPanel();
      }, 200);
      return;
    }
    const group = groupInFront(s);
    if (group) {
      if (group !== currentGroup) {
        currentGroup = group;
        byTour = undefined;
        visit();
        drawPanel();
      }
      return;
    }
    const shown = tab.input instanceof vscode.TabInputText ? tab.input.uri : tab.input instanceof vscode.TabInputTextDiff ? tab.input.modified : undefined;
    let rel: string;
    if (shown?.scheme === BASE_SCHEME) {
      // A deleted file's diff has no working file on either side, so the tab alone says which file it is.
      rel = baseFile(s, shown);
    } else {
      const uri = editor?.document.uri;
      if (!uri || uri.scheme !== 'file') return;
      // While one tab takes another's place, the editor that is going away is still reported as the active one.
      // So a file is followed only once the tab in front is that file's (or the all-changes diff, which holds many).
      if (shown ? shown.toString() !== uri.toString() : !tab.label.startsWith(TAB)) return;
      rel = relOf(s, uri);
    }
    if ((rel === currentFile && !currentGroup) || s.panelModel({ current: rel }).current !== rel) return;
    currentFile = rel;
    currentGroup = undefined;
    if (rel !== byTour) byTour = undefined;
    visit();
    drawPanel();
  };

  /** What a click in the Review Guide panel does. Each is something the editor's own commands also do. */
  const panelAct = async (m: PanelMessage): Promise<unknown> => {
    const s = session;
    if (!s) return;
    switch (m.type) {
      case 'open':
        return openAt(s, m.file, m.line);
      case 'viewed':
        return s.setViewed(m.file, m.on);
      case 'section':
        return openSection(s, m.id);
      case 'step':
        return goStep(m.tour, m.index);
      case 'endTour':
        return endTour();
      case 'promote':
        if (m.review === s.key) return s.promote(m.thread, m.comment);
        return;
      case 'fix':
        return s.requestFix(m.thread, m.comment);
      case 'dismiss':
        return s.removeComment(m.comment);
      case 'restore':
        return s.restoreComment(m.comment);
      case 'thread':
        return vscode.commands.executeCommand('decompr.openThread', m.thread, m.inline);
      case 'read':
        if (m.review === s.key) s.markRead(m.thread);
        return;
      case 'reply': {
        if (m.review !== s.key || !s.thread(m.thread) || !m.text.trim()) return;
        const comment = s.addComment(m.thread, m.text.trim());
        s.rebuild();
        if (m.send) await s.sendComment(m.thread, comment);
        return;
      }
      case 'sendDraft': {
        if (m.review !== s.key) return;
        const draft = s.state.comments.find((c) => c.id === m.comment && c.threadId === m.thread && !c.sent);
        if (draft && s.thread(m.thread)) await s.sendComment(m.thread, draft);
        return;
      }
      case 'askFile': {
        const text = await vscode.window.showInputBox({ title: `Ask the agent about ${path.basename(m.file)}`, prompt: m.file, ignoreFocusOut: true });
        return text?.trim() ? s.askAboutFile(m.file, text.trim()) : undefined;
      }
      case 'guide':
        return s.askForGuide();
      case 'reviewSections':
        return s.askReviewSections();
      case 'agent':
        return s.showAgent();
      case 'replaceAgent':
        return vscode.commands.executeCommand('decompr.replaceAgent');
      case 'overview':
        return overviewText();
    }
  };
  panel = new GuidePanel(ctx.extensionUri, (m) =>
    panelAct(m).catch((e) => void vscode.window.showErrorMessage(`DecomPR: ${e instanceof Error ? e.message : String(e)}`)),
  );

  let saveTimer: NodeJS.Timeout | undefined;
  const cmd = (name: string, fn: (...args: any[]) => unknown) =>
    vscode.commands.registerCommand(name, async (...args: any[]) => {
      try {
        return await fn(...args);
      } catch (e) {
        log(`${name}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
        void vscode.window.showErrorMessage(`DecomPR: ${e instanceof Error ? e.message : String(e)}`);
      }
    });

  ctx.subscriptions.push(
    out,
    threads,
    status,
    overviewChanged,
    { dispose: () => session?.dispose() },
    view,
    // Kept alive while hidden, so coming back to a view does not lose its place.
    vscode.window.registerWebviewViewProvider(GUIDE_VIEW, panel.provider('all'), { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewViewProvider(FILE_VIEW, panel.provider('file'), { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.onDidChangeActiveTextEditor(follow),
    // The line the cursor is on in the current file is where Back returns to.
    vscode.window.onDidChangeTextEditorSelection((e) => {
      const here = trail[trailAt];
      if (!session || !here || 'group' in here || currentGroup || e.textEditor !== vscode.window.activeTextEditor) return;
      if (e.textEditor.document.uri.scheme === 'file' && relOf(session, e.textEditor.document.uri) === here.file) here.line = e.selections[0].active.line + 1;
    }),
    // Coming back to a tab does not always change the active editor, so tabs are watched too.
    vscode.window.tabGroups.onDidChangeTabs(() => follow(vscode.window.activeTextEditor)),
    view.onDidChangeCheckboxState((e) => {
      for (const [node, state] of e.items as readonly [Node, vscode.TreeItemCheckboxState][]) {
        if (node.kind === 'file') session?.setViewed(node.file.path, state === vscode.TreeItemCheckboxState.Checked);
      }
    }),
    // Coming back to the window is a good moment to notice a branch switch made elsewhere.
    vscode.window.onDidChangeWindowState((e) => e.focused && syncSoon()),
    vscode.workspace.registerTextDocumentContentProvider(OVERVIEW_SCHEME, {
      onDidChange: overviewChanged.event,
      provideTextDocumentContent: () => session?.overviewText() ?? '',
    }),
    vscode.workspace.registerTextDocumentContentProvider(BASE_SCHEME, {
      provideTextDocumentContent: (uri) =>
        !session || uri.query === 'none' ? '' : showFile(session.root, uri.query, baseFile(session, uri)),
    }),
    // Saving a file can move code: re-place threads and re-list changed files.
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (!session || doc.uri.scheme !== 'file' || !doc.uri.fsPath.startsWith(session.root + path.sep)) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => void session?.refreshLocal(), 300);
    }),

    { dispose: () => browser?.dispose() },
    cmd('decompr.browse', async () => { await browse({}, session?.root); }),
    cmd('decompr.start', async (source?: vscode.SourceControl) => {
      const root = source?.rootUri;
      await browse({}, root && vscode.workspace.getWorkspaceFolder(root) ? root.fsPath : undefined);
    }),
    cmd('decompr.quickStart', () => start()),
    cmd('decompr.end', async () => {
      const s = need();
      if (!s) return;
      // An archived review on screen is being looked at. It is put away again, or deleted: only an archived review can be.
      if (s.state.archived) {
        const pick = await vscode.window.showQuickPick(
          [
            { id: 'putAway', label: '$(archive) Put the review away', detail: 'Takes it off screen. It stays archived, under Archived reviews in Quick Pick.' },
            { id: 'delete', label: '$(trash) Delete the review', detail: 'Removes this review for good, including drafts that were never promoted. Other reviews stay.' },
          ],
          { title: 'End Review (archived)' },
        );
        if (s !== session) return;
        if (pick?.id === 'putAway') await putAway();
        else if (pick?.id === 'delete') await vscode.commands.executeCommand('decompr.delete');
        return;
      }
      const own = ownAgent(s.root);
      const onArchive = own
        ? ` Ends the agent it started (${own.handle}).`
        : s.state.agent
          ? ` The agent you connected (${s.state.agent.handle}) keeps running; the review lets go of it.`
          : '';
      const pick = await vscode.window.showQuickPick(
        [
          {
            id: 'archive',
            label: '$(archive) Archive the review',
            detail: `It is done. It goes off screen and out of the saved reviews, and is kept with its drafts under Archived reviews in Quick Pick.${onArchive}`,
          },
          {
            id: 'pause',
            label: '$(debug-pause) Pause the review',
            detail: `Takes it off screen for now. Its drafts and the agent’s notes stay saved; Resume Review brings it back.${s.state.agent ? ' Its agent keeps running.' : ''}`,
          },
        ],
        { title: 'End Review' },
      );
      if (s !== session || readCurrent(s.root) !== s.key || own?.identity !== ownAgent(s.root)?.identity) return;
      if (pick?.id === 'archive') await archiveCurrent();
      else if (pick?.id === 'pause') await pauseReview();
    }),
    cmd('decompr.resume', resumeReview),
    cmd('decompr.switchBranch', resumeReview),
    cmd('decompr.archive', async () => {
      const r = currentSaved();
      if (!r) return void vscode.window.showInformationMessage('No saved review is current in this folder. Quick Pick lists the saved ones, each with an archive button.');
      if (r.state.archived) return void vscode.window.showInformationMessage(`The review of ${reviewName(r.state)} is archived already.`);
      // Nothing is lost by archiving, so it asks only when an agent would be ended.
      const agent = r.state.agent?.started ? r.state.agent.handle : undefined;
      if (agent && !(await vscodeUi.confirm(`Archive the review of ${reviewName(r.state)}? The agent it started (${agent}) is ended.`, 'Archive'))) return;
      if (readCurrent(r.root) !== r.key) return;
      await archiveSaved(r);
      await afterReview(r.root);
    }),
    cmd('decompr.delete', async () => {
      const r = currentSaved();
      if (!r?.state.archived) {
        return void vscode.window.showInformationMessage(
          'Only an archived review can be deleted. Archive it first. Quick Pick then lists it under Archived reviews, with a delete button.',
        );
      }
      const ok = await vscode.window.showWarningMessage(
        `Delete the archived review of ${reviewName(r.state)} in ${path.basename(r.root)}?`,
        {
          modal: true,
          detail: `Drafts that were never promoted are lost. ${
            r.state.agent?.started ? `The agent this review started (${r.state.agent.handle}) is ended too.` : 'Other agents are left alone.'
          }`,
        },
        'Delete',
      );
      if (ok === 'Delete' && readCurrent(r.root) === r.key) {
        await removeSaved(r);
        await afterReview(r.root);
      }
    }),
    cmd('decompr.detachAgent', () => need()?.detachAgent()),
    cmd('decompr.showAgent', () => need()?.showAgent()),
    cmd('decompr.setupCodexResume', () => setupCodexResume(codex)),
    cmd('decompr.replaceAgent', () => need()?.replaceAgent()),
    cmd('decompr.recoverAgent', () => need()?.replaceAgent()),
    cmd('decompr.removeWorktrees', () => removeWorktrees(log)),
    cmd('decompr.startAgent', () => { const s = need(); return s && !s.state.agent ? s.startAgent() : undefined; }),
    cmd('decompr.guide', () => need()?.askForGuide()),
    // From a section's row the argument is that row; from anywhere else there is none.
    cmd('decompr.reviewSections', (node?: { kind?: string; section?: { id: string } }) => need()?.askReviewSections(node?.kind === 'section' ? node.section?.id : undefined)),
    cmd('decompr.openGuide', (anchor?: string) => {
      if (!need()) return;
      const target = typeof anchor === 'string' ? anchor : '';
      return reviewing ? panel!.reveal(target) : reviewMode(target);
    }),
    cmd('decompr.openThreads', () => {
      if (need()) return reviewing ? panel!.reveal('threads') : reviewMode('threads');
    }),
    cmd('decompr.openAt', (file: string, line?: number) => {
      const s = need();
      return s && openAt(s, file, line);
    }),
    cmd('decompr.openThread', async (id: string, inline = false) => {
      const s = need();
      const t = s?.thread(id);
      if (!s || !t) return;
      if (t.file) await openAt(s, t.file, t.range?.[1] ?? t.previousLine ?? 1);
      else await overviewText();
      if (session !== s || !s.thread(id)) return;
      if (!inline) await panel?.reveal('threads', id);
      if (session !== s) return;
      s.markRead(id);
      await threads.reveal(id, inline);
    }),
    cmd('decompr.tour.go', goStep),
    cmd('decompr.tour.end', endTour),
    cmd('decompr.tour.next', () => stepBy(1)),
    cmd('decompr.tour.prev', () => stepBy(-1)),
    cmd('decompr.openSinceViewed', (node: Node) => {
      const s = need();
      if (!s || node?.kind !== 'file') return;
      const from = s.state.viewed?.[node.file.path]?.head;
      if (!from) return;
      const then = baseUri(s, from, node.file.oldPath ?? node.file.path);
      const now = node.file.status === 'D' ? baseUri(s, 'none', node.file.path) : workingUri(s, node.file.path);
      return vscode.commands.executeCommand('vscode.diff', then, now, `${node.file.path} (since viewed)`);
    }),
    cmd('decompr.connectAgent', () => { const s = need(); return s && !s.state.agent && s.canConnect ? s.connectAgent() : undefined; }),
    cmd('decompr.refresh', async () => {
      await sync();
      await session?.refresh();
    }),
    cmd('decompr.setToken', () => auth.setToken()),
    cmd('decompr.openOverview', () => need() && overviewPage()),
    cmd('decompr.openOverviewText', () => need() && overviewText()),
    cmd('decompr.openFile', (f: ChangedFile) => {
      const s = need();
      if (!s) return;
      const [left, right] = sides(s, f);
      return vscode.commands.executeCommand('vscode.diff', left, right, `${f.path} (review)`);
    }),
    cmd('decompr.copyDrafts', async () => {
      const s = need();
      if (!s) return;
      const { text, count } = s.draftsMarkdown();
      if (!count) return void vscode.window.showInformationMessage('DecomPR: there are no draft comments to copy yet.');
      await vscode.env.clipboard.writeText(text);
      vscode.window.setStatusBarMessage(`$(clippy) Copied ${count} draft ${count === 1 ? 'comment' : 'comments'} as Markdown`, 5000);
    }),
    cmd('decompr.openAllChanges', () => {
      const s = need();
      if (!s) return;
      const list = stacked(s, s.changed);
      if (!list.length) return;
      return vscode.commands.executeCommand('vscode.changes', ALL_CHANGES, list);
    }),
    cmd('decompr.openSection', (arg: Node | string) => {
      const s = need();
      const id = typeof arg === 'string' ? arg : arg?.kind === 'section' ? arg.section.id : arg?.kind === 'rest' ? REST_ID : undefined;
      return s && id ? openSection(s, id) : undefined;
    }),
    cmd('decompr.back', () => need() && travel(-1)),
    cmd('decompr.forward', () => need() && travel(1)),
    cmd('decompr.askAgent', async () => {
      const s = need();
      if (!s) return;
      const text = await vscode.window.showInputBox({
        title: 'Ask the agent about the review as a whole',
        prompt: 'For a question about specific code, select the lines and use the + in the gutter instead.',
        ignoreFocusOut: true,
      });
      if (!text?.trim()) return;
      const id = s.newThread(undefined, undefined);
      const c = s.addComment(id, text.trim());
      s.rebuild();
      await s.sendComment(id, c);
      await overviewText();
    }),
    cmd('decompr.agentMenu', async () => {
      const s = need();
      if (!s) return;
      const a = s.state.agent;
      const rows = a
        ? [
            ...(s.canShow ? [{ label: `$(link-external) Show Agent in ${s.hostName}`, command: 'decompr.showAgent' }] : []),
            { label: '$(map) Guided Review: ask for a guide, or an update', command: 'decompr.guide' },
            { label: '$(telescope) Review Sections in Depth…', command: 'decompr.reviewSections' },
            { label: '$(comment) Ask Agent (whole review)', command: 'decompr.askAgent' },
            { label: s.agentView?.replace ? '$(refresh) Recover Agent…' : '$(replace-all) Replace Agent…', command: 'decompr.replaceAgent' },
            { label: `$(debug-disconnect) Detach Agent (${a.handle} keeps running)`, command: 'decompr.detachAgent' },
          ]
        : [
            { label: '$(map) Guided Review: start an agent that writes a guide first', command: 'decompr.guide' },
            { label: '$(hubot) Start Agent', command: 'decompr.startAgent' },
            ...(s.canConnect ? [{ label: '$(plug) Connect to Running Agent', command: 'decompr.connectAgent' }] : []),
          ];
      const pick = await vscode.window.showQuickPick(
        [...rows,
          ...(integrations.selected() === 'herdr' ? [{ label: '$(settings-gear) Set Up Codex Resume…', command: 'decompr.setupCodexResume' }] : []),
          { label: '$(refresh) Refresh', command: 'decompr.refresh' }, { label: '$(close) End Review…', command: 'decompr.end' }],
        { title: 'Review' },
      );
      if (pick) await vscode.commands.executeCommand(pick.command);
    }),

    // Buttons under a thread's reply box.
    cmd('decompr.thread.send', async (reply: vscode.CommentReply) => {
      const s = need();
      const text = reply.text.trim();
      if (!s || !text) return;
      const id = ensureThread(s, reply.thread);
      const c = s.addComment(id, text);
      s.rebuild();
      await s.sendComment(id, c);
    }),
    cmd('decompr.thread.draft', (reply: vscode.CommentReply) => {
      const s = need();
      const text = reply.text.trim();
      if (!s || !text) return;
      s.addComment(ensureThread(s, reply.thread), text);
      s.rebuild();
    }),
    cmd('decompr.thread.replyForge', async (reply: vscode.CommentReply) => {
      const s = need();
      const text = reply.text.trim();
      const id = threads.idOf(reply.thread);
      if (!s || !text || !id) return;
      await s.replyOnPr(id, text);
    }),

    // Icons on a single comment.
    cmd('decompr.comment.promote', (c: RComment) => {
      const s = need();
      if (s && s.key === c.review) return s.promote(c.threadId, c.id);
    }),
    cmd('decompr.comment.send', async (c: RComment) => {
      const s = need();
      const mine = s?.state.comments.find((x) => x.id === c.id);
      if (s && mine) await s.sendComment(c.threadId, mine);
    }),
    cmd('decompr.comment.delete', (c: RComment) => need()?.removeComment(c.id)),
    // The same act on an agent's comment, where it means "this is fine": it is remembered and the agent is told.
    cmd('decompr.comment.dismiss', (c: RComment) => need()?.removeComment(c.id)),
    cmd('decompr.comment.fix', (c: RComment) => need()?.requestFix(c.threadId, c.id)),
    cmd('decompr.comment.edit', (c: RComment) => {
      c.mode = vscode.CommentMode.Editing;
      c.body = c.saved; // edit the raw text
      threads.touch(c.threadId);
    }),
    cmd('decompr.comment.save', (c: RComment) => {
      const text = c.text;
      c.mode = vscode.CommentMode.Preview;
      threads.touch(c.threadId);
      need()?.editComment(c.id, text);
    }),
    cmd('decompr.comment.cancel', (c: RComment) => {
      c.body = new vscode.MarkdownString(c.saved);
      c.mode = vscode.CommentMode.Preview;
      threads.touch(c.threadId);
    }),
  );

  // VS Code's own git extension says when HEAD moves, which is how a branch
  // switch made inside VS Code is noticed without polling.
  const gitExt = vscode.extensions.getExtension('vscode.git');
  if (gitExt) {
    Promise.resolve(gitExt.isActive ? gitExt.exports : gitExt.activate())
      .then((exports) => {
        const api = exports.getAPI(1);
        const watch = (repo: any) => ctx.subscriptions.push(repo.state.onDidChange(syncSoon));
        api.repositories.forEach(watch);
        ctx.subscriptions.push(api.onDidOpenRepository(watch));
      })
      .catch((e: unknown) => log(`git extension not available: ${e instanceof Error ? e.message : String(e)}`));
  }

  ctx.subscriptions.push(vscode.window.registerWebviewViewProvider('decompr.navigator', {
    async resolveWebviewView(view) {
      navigator = view;
      view.onDidDispose(() => {
        if (navigator === view) {
          navigator = undefined;
          browser?.detach();
        }
      });
      view.onDidChangeVisibility(() => {
        if (view.visible && !reviewing) void browser?.refreshLocal().catch((e) => log(String(e)));
      });
      if (reviewing) return;
      // Make room on first entry. A panel the reviewer opens afterwards stays theirs.
      if (!browser) await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
      const model = browser ?? await prepareBrowser();
      if (navigator !== view || reviewing) return;
      if (model) model.attach(view);
      else view.webview.html = '<p>Open a Git repository, then run DecomPR: Start Review.</p>';
    },
  }, { webviewOptions: { retainContextWhenHidden: true } }));

  await sync();
  return { session: current, threads, sync, pause: pauseReview, archive: archiveCurrent, putAway, remove: removeReview, resume: async () => void (await resumeReview()), switchBranch: resumeReview, start, browse, view, tree, panel, panelAct };
}

export function deactivate(): void {}
