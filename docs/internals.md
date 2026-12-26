# How DecomPR fits together

## Who owns what

The extension owns the facts: the diff, the PR's threads, and where lines are now. The agent writes only
judgment, and points at code instead of copying it.

Everything a review needs lives in `.decompr/` in the reviewed checkout. The folder ignores itself in git.
A checkout keeps every review it has had, each in a folder of its own, and names the one on screen:

```
.decompr/
  .gitignore            one line: *
  current               one line: the key of the review on screen in this checkout
  reviews/<key>/        one review's files, listed below
```

A new review saves its exact comparison inputs in `state.identity`. `src/model.ts` encodes a versioned
JSON tuple and uses the first 128 bits of SHA-256 after a short kind label for the folder and pin.
PRs include the provider, repository coordinates and number. Branches use the source name and full
target ref. Working comparisons distinguish a branch from a detached commit. Commit comparisons use
both full commit IDs. The saved identity must match before reuse. A PR push or branch commit changes
the files under review while keeping the same identity.

| File | Written by | Holds |
|---|---|---|
| `state.json` | the extension | The review, drafts, viewed and dismissed items, agent identity, optional conversation ID and pending request metadata. |
| `agent.jsonl` | the agent | One JSON object per line: findings, answers and the guide. Lines are only ever added. |
| `AGENT.md` | the extension | The full rules for the agent, rewritten each time the review opens so they match the installed version. |
| `pr.md` | the extension | The PR's title and description, for the goals. Rewritten when a refresh finds the PR says something else. |
| `review-files.txt` | the extension | The files of the sections last sent for an in-depth review, one path on each line. |

`src/store.ts` is all of the code that knows this layout. A review worktree has a `.decompr/` of its own, laid
out the same way; the list of saved reviews in Quick Pick reads the main folder and every review worktree. A
review is only ever in one of them: `moveReview` takes it to where it is opened, and back to the main folder
when its worktree is removed.

**Which review is on screen** is decided in one place, `doSync` in `src/extension.ts`. It is the review named in
`current`, unless that review is paused or belongs to another branch than the one checked out. When the checkout
is on a branch that another saved review belongs to, that review is made current first. A window saves a review
only while `current` names it.

**Paused and archived** are two fields of `state.json`. `closed` marks a paused review and
`archived` records when a review was archived. Archiving also
clears `current` if it named the review, and `doSync` never makes an archived review current, so an archived
review is on screen only when `current` is pointed at it again: by looking at it, which leaves `archived` set, or
by resuming it, which clears the field. Only a review with `archived` set is offered for deletion.

**The pin.** `state.json` records `head`, the commit the checkout was on when the review was last on screen, and
the local ref `refs/decompr/<key>` points at it. Git therefore keeps the commit when its branch is deleted,
and the review can be opened in a worktree at it. The ref is never pushed and is removed with the review. A
review opened that way has `asOf` set to the commit. An archived review is looked at the same way, whether or
not its branch is gone; a branch that is still there stays in its state, so resuming it can return to the branch.

**Managed worktrees.** `src/worktrees.ts` derives a directory from the canonical Git common
directory and review key. It checks the worktree list, common directory, linked Git administration
directory and a private `decompr.json` record there. The record holds the key and last verified HEAD.
A checkout must be clean and detached before reuse. A successful switch is checked again before
the review moves. Removal copies reviews to the main checkout first and keeps the originals if Git
refuses removal. DecomPR leaves unmarked worktrees alone.

**Names and storage.** Settings, command IDs, views and contexts use `decompr.*`. Activation
checks for `.decompr/current`. A saved review needs a key and comparison identity matching its
folder. Reads never import data from other layouts. An incomplete agent binding is discarded
without sending to or ending the terminal. Moving a review requires a replacement agent because
the original agent still has the previous file paths.

**Posting.** Direct replies become local drafts first. The gutter and guide both use `Session.promote`.
`src/posting.ts` asks for confirmation, rechecks the PR and local destination, and sends once. A rejected
file location may offer a new PR-level preview. Authentication fallback is limited to reads. A failed
thread refresh after delivery cannot initiate another write.

## What the agent writes

A finding or an answer occupies one line with no `type` field.

```jsonl
{"file":"src/billing/invoice.ts","lines":[18,24],"kind":"risk","recommendation":"block","body":"The invoice can be sent twice.","fix":"Check the send status first."}
{"replyTo":"d3","status":"replied","body":"The retry sends the same invoice again."}
```

Leave out `lines` for a comment on the whole file, `file` for the whole review, and `replyTo` for a new finding.

The guide is more lines in the same file, told apart by `type`:

| `type` | What it is | Fixed values |
|---|---|---|
| `section` | A group of files in the reading order | `level`: `focus`, `glance`, `skip` |
| `tour` | One path through the change, step by step | a step's `status`: `added`, `modified`, `untouched` |
| `goals` | The change compared with what it set out to do | an item's `status`: `met`, `partly`, `unmet`, `unasked` |
| `summary` | Title, summary, merge `checklist` and what is `untested` | |

A finding's `kind` is one of `risk`, `missing`, `question`, `behavior`, `contract`, `affected`, `decision`,
`note`. A reply's `status` is one of `fixed`, `replied`, `declined`, `acknowledged`.

The opening finding may include `recommendation`. The panel shows `info` as **FYI**, `verify` as **Verify**
and `block` as **Resolve before merge** while the finding is open. Replies cannot change it. An omitted
value leaves the finding unlabeled. The extension reads it from `agent.jsonl` without copying it to
`state.json` or the comment body.

A section names its files in `files`, and may also carry `match`: path patterns that take changed files no
section lists. `*` stays inside one folder, `**` crosses folders, and a pattern with no `/` is compared with the
file name alone. A listed file is never taken by a pattern; a file that fits two sections goes to the earlier one.

A later `section` or `tour` with the same `id` replaces the earlier one without changing its place in the guide.

`src/reviewTypes.ts` defines the types used by the tree and panel and the allowed values shared by the parser
and agent prompts. `Session` calls `parseReviewFile` in `src/reviewFile.ts` to check and normalize each line,
assign finding IDs from line numbers and assemble the guide. The DecomPR list reports skipped lines.
An unknown `kind` or `recommendation` produces a warning. The parser keeps the rest of the finding.
`src/agentGuide.ts` builds `AGENT.md`.

## Messages to the agent

Every message the extension types to the agent starts with a tag:

- `[decompr thread=<id> file=… lines=…]` asks about a thread. The agent answers and changes nothing.
- `[decompr thread=<id> fix …]` asks for a change in the working files.
- `[decompr guide]` asks for a guide, and `[decompr update from=… to=…]` asks for it to be brought up to date.
  For a large change the guide request gives the size and the way you chose: a map, or a full read.
- `[decompr review]` asks for sections to be read in full and reviewed. It names the sections, the file that
  lists their files, and your method if you gave one.

`AGENT.md` has one rule for a method you name: the method decides what is read and what counts as a finding, and
the extension's rules decide where the results go. The extension never detects or runs a skill itself. The name
is plain text in the message, and the agent CLI resolves it.

The text is built in `src/agentText.ts`.

## The pieces

- **PR browser.** In the Activity Bar container, `decompr.reviewing` switches between the navigator webview
  and the native review tree. `decompr.active` tracks the session separately so it survives browsing.
  `src/prBrowser.ts` connects `media/navigator.*` to one preview editor (`media/browser.*`) and remembers
  selections across mode changes. The pages select PR numbers and file indices.
  `src/prPreview.ts` fetches missing commits without updating tracking refs and
  compares committed blobs on demand. Refresh clears the snapshot cache. Start and resume use the existing
  checks in `src/startReview.ts`. Its saved review actions recheck the selected review on disk. Quick Pick
  opens that flow without a preselected PR. The browser, sidebar and guide share `src/fileTree.ts`.
- **Review Guide panel.** Two webviews (`src/guidePanel.ts`, `media/guide.js`) share the model built in
  `src/panelModel.ts`. The upper view switches between the guide and searchable conversations.
  Threads expands one row by ID and holds unsaved replies by thread. The `decompr.threads` context
  hides the editor-following lower view while the Threads tab is active. The page escapes agent text. The optional
  `seen[id].unread` in review state tracks each new agent reply. Existing entries default to read.
  `ThreadView` keeps the native gutter and handles editor positioning. Only a live range is an anchor.
- **Agent integration.** `src/extension.ts` registers the built-in factories. With only Herdr registered,
  new and replacement agents use it even if a different build saved another preference.
  `decompr.defaultAgent` selects the CLI independently. A saved connection selects its original
  adapter for observation, messages and cleanup. `src/agentController.ts` manages the binding and its
  subscription. `src/session.ts` owns the review scope, prompts and UI choices.
- **herdr space and tab.** The space is one fixed id derived from the `decompr.herdrSpace` setting, set as a
  label when the agent starts. The names come from two `herdr-app do` renames, which need herdr-app's window open.
  If it is not, the agent still starts and joins that space, unnamed.
- **Forge.** GitHub and Azure DevOps calls are plain REST in `src/forge.ts`. Credentials are tried in this order
  (`src/auth.ts`): VS Code sign-in, a token saved with **DecomPR: Set Access Token (PAT)**, `GITHUB_TOKEN` or
  `AZURE_DEVOPS_EXT_PAT`, then `gh` or `az`.
- **A PR from a list is not the whole PR.** Azure DevOps cuts a description off at 400 characters in every call
  that lists PRs; only the call for one PR returns all of it. The browser loads details on selection. Quick Pick saves what the list gave, and
  `refreshPr` in `src/session.ts` asks for the one PR each time the review is refreshed and keeps its title and
  description.
- **Pure code.** The parser, the thread model, the panel model and the agent text import nothing from VS Code, so
  they are tested without it.

The extension has no npm runtime dependencies. The build is `tsc`. The optional Codex hook runs
in the agent's environment and needs `node` on its PATH.

## Adding an integration

1. Implement `AgentHost` in `src/agentHost.ts`. Start returns a binding with the integration ID, agent
   name, checkout, handle, ownership and identity. Never persist executable arguments or credentials.
   Observe emits status and returns a refresh and disposal handle. Reopening sends nothing.
2. Accept a turn with its intent, scope, request ID and text. Resolve submission when accepted.
   Completion and review entries arrive independently. Use `DeliveryUnknown` for ambiguous delivery.
   DecomPR keeps pending metadata across reload and never retries a message by itself.
3. Implement optional discovery, focus and exact resume only when supported. Return a known
   `conversationId` at launch or emit it later in an `AgentSnapshot`. The controller saves the first
   ID for the current owned binding. Use `canResume` to validate the saved reference and
   `resumeSetup` to offer optional setup when a lost agent has no ID.
4. Register the lazy factory in `src/extension.ts`. VS Code reads its Settings UI from `package.json`
   before activation. Keep the `decompr.integration` enum in registration order and set `included`
   to true when there is more than one integration. The host test checks the list and visibility
   against the registry. The terminal-free example in `test/agents.test.ts` exercises the minimum interface.
5. Exercise declined sends, delayed events after replacement, a moved worktree, a changed default
   and cleanup from the saved review list. Dispose releases observation. Only verified owned work
   may be ended. Every review must still work manually when the adapter is missing.

### Herdr identity and recovery

`herdrHost.ts` launches through `hc.ts` with a unique `decompr.binding` label and keeps the existing
space and tab labels. Read the full record with `hc get` to capture creation time, program PID and label.
Resolve an attached target when chosen and verify it again before sending. Only a review-started terminal
with matching identity and label can be ended. The adapter checks for a shell and startup or blocking
prompts even between polls. It does not scrape terminal text.

A normal poll runs every four seconds. Transient failures back off to 32 seconds. A missing, finished or
changed target stops automatic polling. Explicit retry refreshes the saved reference. The plain Claude
profile gets a random `--session-id` at launch. An explicit resume starts `claude --resume` with that ID
and no prompt. A fresh start points to saved review context without continuing the old private conversation.

Only the setup command installs the Codex user hook. `codexResume.ts` adds one startup matcher and
copies `media/decompr-codex-resume.cjs` to a stable path outside the versioned VSIX. Codex owns trust.
For a configured `codex --no-daemon` launch, Herdr passes the random binding label as
`DECOMPR_CODEX_BINDING`. The hook writes the terminal handle and Codex session UUID once under
that token in the user's Codex home. Observation checks both identifiers even on terminal loss,
so capture survives a window reload. The controller persists the ID before the adapter removes
the temporary file. An explicit resume uses `codex --no-daemon resume <id>` with no prompt.
The saved provider selects the resume command independently of the current display name or default.
Custom arguments and borrowed terminals remain untouched.

## Tests

```sh
npm test              # pure modules, agent lifecycle, Herdr adapter and Codex hook
npm run test:install  # packaged extension, clean install and restart with a paused local review
npm run test:host     # end to end in a real, isolated VS Code window, with a stand-in agent in herdr-core
```

The install test uses separate extension and user data directories and a local Git repo with
no remote. It saves a draft, a viewed file and a default agent setting. On the second launch it
checks the setting and resumes the review. It checks the Markdown payload without writing to the
system clipboard.

The host run needs `hc` on PATH and opens a VS Code window. It first points both Herdr paths
at missing files for the manual checks. With the desktop app open, set `DECOMPR_TEST_FOCUS=1` to
also focus the synthetic review tab and check the desktop selection.

- The unit tests install and run the packaged hook source in a temporary Codex home on macOS and
  Linux. The host test checks the recovery menu with a stand-in agent. Neither test uses a real
  Codex account or edits the user's hooks. See [the manual check](../CONTRIBUTING.md#checking-conversation-recovery)
  for provider-specific recovery.
- The panel's page says what it is showing after each time it draws, and takes a click by selector
  (`GuidePanel.shown` and `GuidePanel.click`). The run uses both to check and drive the real page, not only the
  model behind it.
- One step relies on VS Code's git extension noticing a file changed on disk, which it only does while its window
  has focus. With the test window in the background the run refreshes by hand instead, and its output says so.
