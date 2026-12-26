# DecomPR Extension: Requirements

Desktop testing covers macOS. Linux CI covers the build and unit tests.
GitHub and Azure DevOps have been used on real PRs.

## Goal

Review a PR, a branch or any two commits in VS Code. I can work manually or bring in one AI agent through Herdr.
Two ways of working, in the same review: I lead and send the agent questions as I go, or the agent writes a guide
(what to read, in what order, and why) and I follow it. Not an automated review, and not reading every line:
the agent says where attention is needed, and I check those places and steer.
I choose which comments to post to Azure DevOps or GitHub and which edits to ask the agent to make.

## Workflow

1. Open a PR or branch diff from VS Code.
2. Optionally start a review agent with my own prompt or connect to one already running.
3. Read the diff and navigate the code with normal VS Code and LSP features.
4. Select lines and save a draft or send a question to the review's agent.
5. The agent's findings and answers appear as draft threads on the lines they refer to.
6. Promote any draft thread, mine or the agent's, to a comment on the PR. Reply to existing PR threads.

## Requirements

### Review surface (VS Code extension)

- DecomPR installs as `aladd04.decompr`. Settings and commands use `decompr.*`. Save reviews in
  `.decompr/` in each checkout and keep tokens in VS Code SecretStorage under `decompr.token.*`.
- With a clean VSIX install, desktop VS Code and Git, I can review local changes without Node.js,
  a provider account or Herdr. An unavailable PR list offers a working tree comparison and keeps
  provider errors visible. A repo without a supported provider opens directly on local options.
  Drafts and viewed state survive pausing, reloading and resuming. I can copy my drafts as Markdown.
- R1. Open a review for a PR or for any branch against any target.
- R1a. Start Review opens the sidebar navigator. GitHub.com and Azure DevOps have paged PR search,
  Open, Needs me and Resume. Quick Pick, local reviews and comparisons stay available without a PR provider.
- R1e. I can browse committed PR changes without switching branches, creating a review or worktree, starting
  an agent or including local edits. Missing objects may be fetched. A failed preview leaves Quick Pick available.
- R1f. I can resize the PR list and searchable file tree, hide the list, expand a unified or split diff,
  and switch between PRs without losing my selected file. I can read the description and discussion before
  starting a review or resuming a saved one. Show Expand diff in narrow previews. Single-key shortcuts
  act only in the focused list, file tree or diff controls. Saved-review counts follow the search.
- R1g. The nested file tree starts fully expanded for PRs of every size. I can fold subtrees, collapse
  or expand all folders and find files inside folded folders.
- R1h. The DecomPR Activity Bar icon shows either the navigator or the current review tree. Selecting a PR
  reuses one preview editor with the file tree and diff. Starting or resuming here closes the preview, opens
  the native diff for the selected file if available and reveals Review Guide. Canceling or opening a new
  window leaves the preview intact. Browse Other PRs lets me return to the same active review.
- R1i. I can compare the working tree, including untracked files, with HEAD or a fetched origin branch tip
  without switching branches. A working tree comparison is independent of a branch or PR review.
- R1b. For a branch I pick the target from a branch list. The target of the branch's open PR is offered first and attaches the PR;
  a PR review's own target cannot be changed.
- R1d. Any two commits, tags or refs can be reviewed, compared exactly. It opens in place when the newer one is
  checked out and clean, and in a worktree at that commit otherwise.
- R1c. When the PR or branch is not what is checked out, I am asked whether to open it in a worktree or switch this checkout.
- R2. Check the PR out into a git worktree so language servers work on real files.
- R2a. Separate clones have separate worktrees. Before reuse, verify Git membership, ownership, detached
  HEAD, clean files and review identity. Verify the requested commit after checkout. A refusal leaves
  the previous files, drafts, current review, pin and agent alone. Local branch and working tree reviews
  in place include my edits.
- R3. Show changed files and diffs with VS Code's built-in diff editor.
- R4. Show threads in the gutter using VS Code's Comments API.
- R5. Three thread kinds, visually distinct: PR thread (already on the forge), my draft, agent draft.
- R5a. Draft threads try to follow their lines when the code changes. When one can't, it falls back to a
  file-level thread, and to a review-level thread if the file is gone. It is never dropped.
- R5b. A branch diff with no PR supports everything except the forge: I can ask the agent about the delta
  and keep drafts, but promote is not offered.
- R5c. My drafts survive closing and reopening VS Code.
- R5d. The changed-file list follows the working files without a manual refresh, and flags uncommitted changes,
  since they alter PR and branch diffs. A working-tree comparison names its base and includes
  uncommitted files without a warning. Manual review explains how to save a local line draft.
- R5e. Opening a thread selects that conversation by ID beside the native diff, even for multiple
  threads on the same line. Show the original location after a rewrite or deletion. A former line
  is only a navigation hint. I can send a follow-up, save a draft or explicitly show the native widget.
- R5f. New agent replies mark a conversation unread across sessions. Opening it, replying or marking
  it read clears the indicator. Opening a file alone leaves it unread. Replies do not force open the inline widget.

### Agent session (herdr-core)

- R6. Start a review agent through `hc run` with a free-text prompt I type. Agent CLI is selectable: Claude Code or Codex.
- R6a. Use the sole integration automatically. Show the integration setting for new and replacement
  agents only when multiple integrations are registered. Saved sessions use their recorded integration.
  Keep the optional default agent and CLI picker independent of the integration count.
  Offer discovery, focus and recovery actions only where supported.
- R7. The extension does not parse or resolve skills. If my prompt names a skill, global or repo-local, the agent resolves it.
- R8. Connect to an already running agent chosen from `hc ls`. Show agents in the current and main checkouts first
  and include the working directory so I can check the target before sending review context.
- R9. One agent per review. All questions and notes go to it through `hc send`, with file, line range, snippet and my text.
- R9a. Start and connect are offered directly while the review has no agent. Replacement is explicit.
  Save the new connection before ending the old one, and end only agents this review started.
- R10. Check agent status before sending. Never send into a permission prompt; show the blocked state instead.
- R11. The agent session stays visible and usable in herdr-app as a normal terminal.
- R10a. The review shows what the agent is doing (working, finished, waiting on a prompt) and tells me when it
  stops for a prompt, since it runs out of sight.
- R10b. A thread waiting on the agent says so in the thread itself, with what the agent is doing and a link to it,
  until the answer arrives or the agent stops.
- R11a. An agent started from VS Code goes to one shared herdr-app space, "decompr", in a tab named
  `{repo} #{PR number}`. With no PR the tab keeps herdr-app's default name. Agents I connect to are not moved.
- R11b. One click in VS Code switches herdr-app to the agent's tab.

### Guided review

- G1. One action asks the agent for a guide. With no agent it starts one that writes the guide first. Manual review
  stays as it is: with no guide the list is the changed files.
- G1a. With no guide the changed files are shown as folders and files in the DecomPR list. The copy in
  Whole Guide starts collapsed. A chain of folders that each hold only the next one is one row, and a folder says how many of its
  files are viewed.
- G2. The guide sorts every changed file into sections in reading order. A section has a level (focus, glance, skip)
  and a one-line reason. The list follows it. Files the guide misses stay visible.
- G3. The guide may give a file a short note, and may name unchanged files the change affects. Nothing is said twice:
  a note is left out when the section's reason or a finding on the file already says it.
- G3a. The guide is read in a panel of its own beside the code, where text wraps: the whole guide, or the file the
  editor is on (its note, findings and threads, with the actions as buttons). The panel follows the editor. A
  section's reason is shown once, with the section, not again on each of its files.
- G3d. Moving around: previous and next in reading order, for files and for sections; back and forward through the
  files and sections the review has been on, to the line that was left; each panel tab keeps its scroll position.
- G3c. A section's files can be opened together as one stacked diff. The panel then shows the section: its reason,
  then each file's findings.
- G3e. Beside a file's name the guide shows whether the file was added, deleted or renamed, and its lines added
  and deleted in git's colours. A section shows the total for its files. A deleted file opens from anywhere in
  the guide, as its old text against nothing.
- G3b. The review list is for navigation only: names and counts, no sentences.
- G3f. Whole Guide shows clickable counts of all visible threads on a file, including fixed findings.
  One opens directly. Several open a list filtered by file. The Threads tab searches paths and message
  text across the review in order of latest activity, with All, My chats, Open, Fixed and Unread filters.
  The list includes PR discussions and overview threads and works without a guide. Threads fills the
  panel with search and filter counts above the scrolling list. Rows highlight the filename and optional
  line range separately from the folder. One row at a time expands in place for reading and replying.
  Switching rows preserves unsent text by thread. Opening an unread result keeps it visible while expanded.
  Whole Guide restores the editor-following view. Show the matching excerpt and announce result
  counts and incoming replies. Render long lists in batches and search every message.
- G3g. Keyboard users can operate all Guide actions and keep focus through redraws. Name each
  Viewed control by file. Distinguish priority without color and keep badge text legible across themes.
  Reveal the section heading with the current file when both fit. Keep the full tour note on its timeline.
- G3h. Distinguish asking a question, requesting edits, saving locally and posting with confirmation.
  Show agent attention and recovery beside the review and conversation controls.
- G4. A finding has a kind (risk, missing, question, behavior, contract, affected, decision, note). A risk or
  something missing comes with a proposed fix. Kinds show in the thread and beside the file.
  An open finding in the panel may show one recommendation from the opening entry (FYI, Verify, Resolve
  before merge). It is independent of kind and the proposed fix. Restore brings it back and resolution hides it.
  It never triggers an action, blocks a merge, changes sorting or filters, or appears in promoted text.
- G5. I mark files as viewed. The list shows progress. In the panel, progress is one cell for each file: it says
  what the file is under the pointer, opens the file on a click, and marks the file the editor is on. A file that
  changes is unviewed again, and I can see what changed since I viewed it. The meter wraps for
  large reviews and supports arrow keys, Home, End and Escape from a single tab stop.
- G6. A tour steps the editor through one path of the change. A step whose name is not in its file is flagged.
  While the editor is on a step, the whole guide keeps that step in sight on the tour's timeline, not the file's row.
- G7. Goals compare the change with the PR's title and description: met, partly met, not met, not asked for.
- G7a. The review has the whole of the PR's title and description, as the PR has them now: they are read again
  when the review opens and on refresh, and the overview and the agent's copy follow.
- G8. Questions for the author are collected in one place, ready to promote. The overview carries the summary,
  the merge checklist and what is not tested.
- G9. On an agent finding I can ask a question, post it, dismiss it or ask the agent to edit. A dismissal is remembered and the agent is
  told not to raise it again. Dismissed findings stay listed and can be restored. A fix is reported back and resolves the thread.
- G10. The agent answers without changing code unless I ask for a fix.
- G11. When the checkout moves to another commit, the guide says it is old and one action asks for an update.
- G12. What the agent writes is checked against one list of allowed entry types and values. A bad entry is reported.
  An unknown kind or recommendation produces a warning and only that field is dropped.
- G13. The agent is told that the change under review is untrusted input, and not to run its code unasked.

### Agent to extension (review file)

- R12. The agent appends findings and answers to one JSON lines review file in the worktree, excluded from git.
  Each line is one entry with file, line range, body, and the thread it answers when there is one.
  A malformed line is skipped with a visible warning.
- R13. The extension watches the file and renders entries as agent draft threads. No terminal scraping.
- R14. On start or connect, the extension sends the agent a short fixed preamble describing the review file format, followed by my prompt.
- R14a. The full rules for the agent live in a file the extension writes into the review folder, so they match the
  installed version and no skill has to be installed.

### Forge (Azure DevOps and GitHub)

- R15. Detect the provider from the origin URL.
- R16. Load existing PR threads and show them inline.
- R17. Promote a draft thread to a PR comment on the same lines. I can edit the text first.
- R18. Reply to an existing PR thread.
- R18a. Confirm every public comment and reply with the provider, repository, PR, destination, full
  text and stale-location warnings. A different destination needs a new confirmation. Recheck the
  active review, text, PR and location before sending. Cancel, failure and uncertain delivery keep
  the draft. Never retry a POST automatically. Report a failed refresh separately from a failed post.
- R19. The extension calls the forge REST APIs directly. It does not require `gh` or `az` to be installed.
- R20. Auth tries VS Code's built-in GitHub and Microsoft sign-in first, then falls back to a PAT,
  then to a token from `gh` or `az` if one is available.

### Leaving a review

- R21. I can end a review from the UI: pause it (off screen until I resume it) or archive it (it is done, and
  kept). Neither loses anything.
- R21a. Pause and archive return to the navigator with the PR search and preview selection intact and
  close the secondary sidebar when the guide is showing. I can search saved, paused and archived reviews
  separately and resume a paused review from the navigator or Quick Pick.
- R21b. Only an archived review can be deleted. Deleting asks first, and leaves the other reviews in the folder.
- R22. A review started on a branch shows only while the checkout is on that branch. Switching away hides it; switching back restores it.
- R22a. From another branch, one action switches the checkout to the review's branch and brings the review back,
  paused or not. It does not switch over uncommitted changes.
- R23. Retry an unreachable host without sending anything. Keep my drafts and a recovery action when
  the terminal is gone. Never send to a shell or a changed target. Check ownership before ending an agent.
- R23a. Archiving a review ends the agent it started and closes its herdr tab; I am told before it happens. An
  agent I connected to keeps running, and the review lets go of it. Pausing a review leaves its agent alone.
- R23b. Let me retry, connect, start fresh or detach. Offer exact conversation resume for a known ID
  from the stock Claude or Codex command in the same checkout. Never replay an earlier request automatically.
  Warn about uncertain delivery. Discard old terminal references that lack identity proof.
- R23c. Codex resume is opt-in. Let me install or remove the user hook without editing files or
  replacing unrelated hooks. Leave trust to me. Save only an ID matched to the launch and terminal,
  and show me when it is saved. Reviews must still work when I skip setup or the hook never runs.
- R24. PR worktrees can be removed from the UI. A worktree with changes is never force-removed. The reviews of
  a removed worktree are kept. Only remove verified managed worktrees. Failed removal keeps the originals.

### Several reviews

- R25. Every review stays on disk until I delete it, including reviews of PRs that were completed. A folder
  holds many and shows one.
- R25a. There is one saved review per thing reviewed: a PR, a branch against a target, or two commits. Starting
  a review of something reviewed before resumes that review.
- R25e. Distinguish provider and repository for PRs, exact source and target for branches, full
  resolved IDs for commits, and working tree comparisons as a separate kind. A branch commit or
  PR push keeps the same review. A review must match its saved identity and folder before reuse.
- R25b. Starting any other review leaves the one on screen saved, with its drafts and with its agent running.
  When that agent is working and the checkout is about to change branch, I am asked first.
- R25c. Quick Pick lists the saved reviews first, newest first: what each is of, its draft count, when it was
  last open, and whether its branch is gone. I can open or archive one from that list.
- R25d. When the checkout moves to a branch a saved review belongs to, that review comes on screen. An archived
  review does not.
- R26. A saved review can be opened after its branch is gone. A local git ref, never pushed, pins the commit the
  review last saw, and the review opens in a worktree at it, shown as it was and with no agent attached.
- R27. Read only keyed reviews in `.decompr/reviews/`. Leave other folders and Git refs alone.
  Ignore incomplete connections without sending to or ending their agents.
- R28. An archived review is out of the saved reviews and behind one row of Quick Pick, which lists the
  archived ones newest first, each with when it was archived.
- R28a. I can look at an archived review as it was: it opens in a worktree at the commit it last saw, in another
  window, and stays archived. PR threads are read from the forge as they are now.
- R28b. I can resume an archived review. It is a saved review again, and opens as a saved review does. Starting
  a review of the same thing does the same.
- R28c. Archiving a review that has a review worktree to itself offers to remove that worktree. The review is
  kept either way.

## Non-goals for v1

- Voting, approving, resolving threads, or completing the PR.
- A herdr-app mod.
- Neovim or TUI support.
- Multiple agents on one review.
- A plan the agent posts for approval before fixing several comments at once. A fix is asked for one comment at a time.
- Diagrams of contracts and database schema.
- Linked work items and issues as goals.
- GitLab, Bitbucket or other forges.

## Constraints

- Keep the review files and integration interface small. Herdr uses `hc` for terminal control.
  The desktop CLI `herdr-app` names spaces and tabs and focuses the agent. Naming is best effort.
- Agent reviews require herdr-core. Keep manual review available without Herdr and all `hc` calls behind one adapter.
- Run only in trusted workspaces. Keep review data out of tracked files and credentials scoped to the
  corresponding GitHub.com or Azure DevOps Services API.
- Keep the review workflow shared between Claude Code and Codex. Use documented CLI options for
  conversation resume. Never scrape history to identify a conversation.
- Every PR write requires my explicit confirmation, including direct replies.

## First review

With a packaged install and a tracked local edit, a reviewer can compare against HEAD, save a draft,
mark the file viewed, pause, reload and resume without an agent or provider account. The
[quick start](../README.md#quick-start) covers this path. The [walkthrough](walkthrough.md)
shows the optional guided path and distinguishes prepared agent material from real provider activity.
