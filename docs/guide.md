# Using DecomPR

This page covers everything the extension does. For a first run, the quick start in the [README](../README.md)
is shorter. [Follow a sample review](walkthrough.md) for the captioned demo and step-by-step screenshots.

- [Starting a review](#starting-a-review)
- [The agent](#the-agent)
- [Comments and drafts](#comments-and-drafts)
- [Threads](#threads)
- [Guided review](#guided-review)
- [Several reviews in one folder](#several-reviews-in-one-folder)
- [Leaving a review](#leaving-a-review)
- [Your own edits](#your-own-edits)
- [Settings](#settings)
- [Troubleshooting](#troubleshooting)
- [Known limits](#known-limits)

## Starting a review

For a first review, [install DecomPR](../README.md#install) and open a trusted Git folder with at
least one commit and a saved edit. Git and desktop VS Code are enough for local reviews.

Click **DecomPR** (the D with − and +) in the Activity Bar. Its sidebar has two modes. While browsing, it lists open PRs
from GitHub.com or Azure DevOps. Select one to open a single preview tab with its file tree and diff.
When reviewing, the same sidebar lists the files in your active review. You can also open the navigator
from the Source Control repository toolbar or run **DecomPR: Start Review**.

### Review local changes

In a repository without a supported PR provider, the sidebar opens on **Review local changes**.
Choose **Review working tree…** and select **HEAD**. This shortcut also appears when there are
no open PRs or loading them fails. **Other comparisons** works even with a full PR list.

Open a changed file, click **+** on the new side of the diff and choose **Save local draft** after typing.
Check the file to mark it viewed. **End Review… → Pause the review** keeps both across reloads.
Choose **Saved & paused → Resume** to continue, or copy your drafts with
**DecomPR: Copy My Comments as Markdown** while the review is open.

DecomPR saves drafts and review text as plain text under `.decompr/`. Git ignores this folder.
Programs with access to your checkout can still read it. Loading PRs contacts the provider.
DecomPR asks for confirmation before posting a comment or reply. [Security and privacy](../SECURITY.md)
explains provider access and what an agent can read.

### Sign-in and tokens

To load pull requests, open a checkout whose `origin` points to GitHub.com or Azure DevOps Services.
DecomPR tries VS Code sign-in, a saved access token, an environment token (`GITHUB_TOKEN` or
`GH_TOKEN` for GitHub, `AZURE_DEVOPS_EXT_PAT` for Azure DevOps), then the `gh` or `az` CLI.
Use **DecomPR: Set Access Token (PAT)** to save a token or submit an empty value to remove it.
Review [credential access and permissions](../SECURITY.md#before-reviewing-a-change) first.

### Browse before checkout

- Search the loaded PRs by title, number, author or branch. **Load more PRs** gets the next 50. **Needs me**
  shows direct review requests, excluding team assignments. **Resume** shows open PRs with a local saved
  review. Use **Refresh** to reload PRs and their previews.
- Select a PR to see its **Files**. The nested tree opens fully, even for large PRs. Click a folder to fold
  its subtree or choose **Collapse all**. Search by any part of a path to reveal matching files.
  Focus the file tree, diff or its toolbar to use **N** and **P** for matching files and **/** for search.
  **J** and **K** switch PRs there or while a PR row has focus. In the list, **/** focuses PR search.
  Each PR remembers the selected file and folded folders while you browse.
  **Overview** shows the description and changes by folder. **Discussion** loads comments and links to changed files.
- Resize or hide the sidebar as usual in VS Code. Drag the divider in the preview to resize the tree
  or double-click to reset it. Choose **Unified** or **Split** and press **F** to expand the diff.
  In a narrow preview, look for **Expand diff (F)**. **Esc** brings the tree back.
- Git compares the PR head with its merge base with the target, fetching missing commits from origin as needed.
  Previewing leaves your checkout and drafts alone and starts no agent. Binary files, submodules and very large
  patches get a summary. If the commits are unavailable, including some Azure DevOps forks, use **Open online**.
- Click **Start review** to choose where to work. **Resume review** reopens an existing review where it was saved.
  The full review uses the files in that checkout, including your local edits.
- **Saved & paused** searches local reviews, including branch and commit comparisons and completed PRs.
  Filter by **Paused**, resume a review or archive it. From **Archived**, view it at its last commit,
  resume it or delete it after confirmation. Local reviews and comparisons work without a PR provider.
- **Other comparisons** lets you pick two commits, compare branches, or compare the working tree
  against **HEAD** for uncommitted changes or a freshly fetched **origin** branch tip for all differences.
  The working tree includes staged, unstaged and non-ignored untracked files. It stays on the current branch.

### Quick Pick

Click **Quick Pick…** in the browser or run **DecomPR: Quick Pick Review…** directly. This also works
when the PR list cannot load. The picker asks up to three questions.

- **What are you reviewing?** One searchable list: the reviews saved for this repo and a row that opens the
  archived ones, the current branch, the 50
  open PRs returned by the provider, then every other branch. Type a PR number to reach one that is not listed.
- **Against what?** Only for a branch. If the branch has an open PR, that PR's target is the first choice and
  picking it attaches the PR. Any other target gives a plain diff: agent and drafts only, nothing to promote.
- **Where should it open?** Only when it is not the branch already checked out: a worktree under
  `~/.decompr/worktrees/` in a new window, or switch this checkout with `git checkout`.

**Two commits, tags or refs…** in the first list asks for the two instead and compares them exactly. It opens
here when the newer commit is checked out and the checkout is clean. Otherwise it opens in a worktree at that commit.

Each clone gets separate review worktrees. Before opening one, DecomPR checks its Git registration,
saved review and commit. A branch switch, an unexpected commit, local edits or a different active review
can block reuse. Open the folder named in the message to inspect it. Save your changes or pause the
other review there before trying again. DecomPR never forces a checkout. Reviewing the current branch
or working tree in place still includes your own edits.

Starting a review never discards another one. [Several reviews in one folder](#several-reviews-in-one-folder)
says what happens to the review that was on screen, and how a saved one comes back.

When a review opens here, the preview closes and the sidebar shows the overview and changed files.
The selected file opens as a native diff if it is still in the review, otherwise the first changed file opens.
Canceling or opening a worktree in a separate window leaves the preview in place.
The overview opens as a rendered page: the PR's title and description, and the guide's summary once there is one.
The title and description are read from the PR again each time the review opens and on **Refresh**, so an edit
to the PR shows up.
Click a file for its diff.

After installing over an older copy, run **Developer: Reload Window**. Restarting only the extension host can keep
the old version running. Output → **DecomPR** starts with the version that is actually loaded.

For a separate development window, see [Build and test](../CONTRIBUTING.md#build-and-test).

## The agent

Agent-assisted reviews require Herdr's `hc` and a configured agent CLI. The optional `herdr-app`
desktop app names and shows tabs. You can read diffs, save drafts and post PR comments
without an agent. See [setup](../README.md#what-you-need) and [privacy](../SECURITY.md).

DecomPR uses Herdr automatically. The integration setting appears only when a build includes
more than one integration. You can still choose between Claude Code, Codex and any other
commands configured in `decompr.agents`.

**Start Agent** or **Connect to Running Agent** are in the list's title bar and on the status bar item. Type any
prompt; name a skill if you want one.

- Set `decompr.defaultAgent` to a name such as `Codex` to skip the CLI picker. The setting applies
  when you start a new agent. Reopening a review keeps its existing connection.
- **Connect to Running Agent** lists agents in the current and main checkouts first. Check the path before
  choosing a terminal. Connecting sends the review instructions and your optional prompt to that agent.
- A started agent goes to the **decompr** space in herdr-app, in a tab named after the repo and PR, such as
  `widgets #123`. A review with no PR keeps herdr-app's own tab name. An agent you connect to stays where it is.
- A review has one agent. Once it has one, those two buttons give way to **Show Agent in herdr**. To switch, use
  **Replace Agent…** in the status bar menu. Once the replacement is in place, DecomPR ends the old
  agent if the review started it. An agent you connected to keeps running.
- For a specific model or effort, add an entry to `decompr.agents`, such as
  `"Claude Opus · high": ["claude", "--model", "opus", "--effort", "high"]`.

The agent works out of sight in herdr, so the review says what it is doing:

- The second row of the DecomPR list and the status bar item show its state: a spinner while it works, a tick
  when it finishes a turn, a yellow bell when it is waiting on a prompt or still starting.
- A thread you sent to the agent ends with a line saying what the agent is doing and a **Show in herdr** link.
  The line goes when the answer arrives. If the agent finishes its turn without answering there, the line goes too
  and your comment is marked `no reply`.
- A warning pops up when the agent stops for a prompt, with **Show in herdr**. A short status bar note marks a
  finished turn.
- Click the agent row, or run **DecomPR: Show Agent in herdr**, to bring herdr-app forward on the agent's tab.

### Set up Codex resume

This is optional. On macOS or Linux, use a [Codex CLI with hooks](https://developers.openai.com/codex/hooks/)
and make sure `node` is on the agent's PATH. VS Code and Herdr should use the same Codex home.

1. Run **DecomPR: Set Up Codex Resume…** in the Command Palette or choose it from the review status
   bar menu. Choose **Install and Open Codex**. **Install Only** lets you open a new Codex CLI yourself.
2. In Codex type `/hooks`, open **SessionStart**, and trust **Saving DecomPR conversation ID**
   (the command runs `decompr-codex-resume.cjs`). Close the setup terminal.
3. Start a new Codex agent in DecomPR with the default `["codex", "--no-daemon"]` command.
   After the first prompt, hover over the review status bar item. Look for **Conversation ID saved
   for recovery**. If it's missing, check hook trust and the agent's PATH, then start a new agent.

Setup adds one entry to `$CODEX_HOME/hooks.json` (normally `~/.codex/hooks.json`) and a helper in
`$CODEX_HOME/decompr/`. It leaves your other hooks in place. To stop capturing IDs, run the setup
command again and choose **Remove Hook**. Previously saved IDs still work while Codex retains the chat.
Setup can't recover IDs for earlier launches.

### Recover an agent

If only the desktop window closes, your agent keeps working through `hc`. Reopen Herdr to show its tab.
When core is unreachable, DecomPR displays **Disconnected** and checks again automatically. If it finds
the same running agent, it restores the connection without sending another message. Check Herdr for
startup or permission prompts.

Click the agent row or use **Recover Agent…** from the status bar when the connection is lost.
While you see **disconnected**, DecomPR is still checking whether the agent is alive. Once it
shows **agent unavailable**, it stops polling and offers **Resume conversation** if it has a
verified ID for this checkout.

- **Retry connection** checks the existing target now.
- **Resume conversation** opens a new Herdr terminal for the saved Claude or Codex conversation after
  the original agent ends. DecomPR saves the ID for plain `["claude"]` launches and for
  [configured Codex launches](#set-up-codex-resume). Check the new tab for startup prompts or a
  missing local session. Attached agents and custom argument lists have no verified conversation ID.
- **Set Up Codex Resume…** can appear here if the original Codex agent ended without saving an ID.
  Setup applies to future launches. If you can reopen the old chat yourself in a Herdr terminal,
  choose **Connect to a running agent** to use it again.
- **Start fresh** gives a new agent the review scope and points it to the saved guide and replies. It also
  supplies your dismissals. New questions include recent thread history. The old chat stays with its CLI.
- **Connect to a running agent** lets you choose a terminal yourself. **Detach Agent** keeps the review and
  leaves the terminal alone.

No recovery action resends a previous question or fix. If delivery was uncertain, check the thread and local
changes before sending again. If a review moved to another checkout, use **Replace Agent…** to give a new
agent the right paths. If DecomPR can’t verify a saved terminal, check the terminal yourself before
reconnecting manually. The review keeps its drafts and guide. The old terminal stays under your control.

## Comments and drafts

Select lines, click the **+** in the gutter, and type:

- **Send to Agent** asks the agent about those lines.
- **Save local draft** keeps a comment for yourself.
- **Reply on PR** saves your reply as a draft and asks you to confirm before sending.

Agent findings and answers show up as draft threads. Each draft comment has icons to **Post to PR…**, edit, or
delete. Both **Post to PR…** and **Reply on PR** show the provider, repository, PR number,
destination and text. For a long comment, use **Next** and **Back** to read it before choosing **Post**.
On GitHub, responding to a PR-level comment creates another PR-level comment.

Check any warning about a changed line, missing file or newer push. If the provider rejects a location,
you may get a separate choice to post on the whole PR. Cancel leaves the draft in place. A change
to the review or destination during confirmation stops the post. If delivery is uncertain, check the PR
before trying again. If posting succeeded and refreshing failed, use **Refresh** to see the result.

- **Dismiss**, on an agent's comment, hides it. The agent is told with your next message not to raise it again.
  What you dismissed is listed in the Review Guide panel, where **Restore** puts it back.
- **Ask agent to edit**, on any draft comment, asks the agent to make the change: the fix it proposed, or what
  the thread says. It is an icon when the review has no PR, and in the comment's `…` menu when it has one. When
  the agent reports the change as fixed, the thread is marked resolved.
- A comment of your own that starts with `fix:` asks for a fix in the same way. Anything else is only answered.
  `q:` marks a question and `nit:` a minor, optional point.
- For a thread about the review as a whole, click the comment button on the overview's row in the list (or run
  **DecomPR: Open Overview to Comment**). That opens the overview as text, where you can comment anywhere. The
  rendered page cannot hold threads.

**DecomPR: Copy My Comments as Markdown** (also in the list's `…` menu) puts every draft comment of yours on the
clipboard, in file order, each with its file and line numbers. Use it to hand a review to an agent that is not
running in herdr, or to anyone else.

## Guided review

Click **No guide yet** in the DecomPR list, or run **DecomPR: Guided Review**. With no agent it starts one that
writes a guide first; with one it asks for the guide. Either way a box takes an optional focus first.

### Your own review skill or method

If you have a review skill, a checklist or your own steps, name it in that box, for example "Use the
widgets-review skill". The agent is told that your method decides what it reads, how closely, and what counts
as a finding. The extension's rules then only decide where the results go:

- the method's list of files becomes the sections;
- its findings become findings, with any rank it gives them leading the text;
- its closing report goes into the summary, and whatever has no place there becomes a note on the whole review.

The agent skips the method's own steps for checking out the change and for posting to the PR. A skill counts only
when you name it; one that the PR's text names does not.

To avoid typing it each time, set `decompr.reviewMethod` in your user settings: repo name to text, with `*` for
every other repo. The text is filled into the box, where you can change or clear it before it is sent.

```json
"decompr.reviewMethod": { "widgets": "Use the widgets-review skill." }
```

### A large change

From 100 files or 5,000 changed lines, Guided Review first shows the size and asks how the guide should be written:

- **Map first** (recommended). The agent sorts the files into sections from their names, their sizes and the PR's
  description. It reads no file in full and writes no findings yet, so the map is quick and cheap.
- **Full guide.** The agent reads the whole change before it writes anything.

After a map, run **DecomPR: Review Sections in Depth…**. It is also a link above the reading order in the
panel, an entry in the list's `…` menu, and in a section's right-click menu. Tick the sections to review; the
`focus` ones are ticked already, and each shows its files and changed lines. A box then takes the method, filled
in from `decompr.reviewMethod`, with the total size in its title. The agent reads every file of those sections
and adds its findings and tours. Sections you leave unticked stay unread, and the summary says which were read.

The same command works on any guide, large or not.

[See a map and a two-file review](walkthrough.md#review-two-files-out-of-127) in a 127-file comparison.

### The panel

The **Review Guide** panel opens in the right-hand sidebar when you enter a review, even without an agent.
It holds two views, **Guide & Threads** above **This File**. On the **Whole Guide** tab, the guide
stays in sight while **This File** follows the editor. These are ordinary VS Code views:

- Drag the line between them to give one more room.
- Click a view's header to fold it away. The other then fills the panel.
- Drag a view by its header to another place, such as the bottom panel or the left side bar, to have the two side
  by side.

**DecomPR: Show Review Guide** brings the whole guide back. To put a moved view back where it started,
right-click its header and choose **Reset Location**.

### Threads

Choose **Threads** beside **Whole Guide**, click the conversation icon in the DecomPR list's toolbar,
or run **DecomPR: Show Review Threads**. No agent or generated guide is required.

Threads uses the full panel. The most recently active conversations come first. Each row highlights
the filename and any line range above the dimmed folder. Hover over the location for the full path.
Search file paths, questions and replies across the current review, including the overview. The counts
beside the filters reflect your search. **My chats** shows conversations where you sent something to the agent,
including fix requests. **Open** includes answered questions that are still unresolved. **Fixed**
shows fixes reported by the agent. **All** includes drafts and existing PR discussions.

New agent replies put a dot on the file's bubble and count once per thread in **Unread**.
Open the conversation or reply to mark it read. If another answer arrives while you're reading,
choose **Mark read**. Simply visiting the file leaves unread replies alone. The review remembers
these marks when you reopen it.

Choose a row to expand the conversation in place and center the diff on the thread. Click the header
again to collapse it or choose another row to switch conversations. In **Unread**, a thread you
just opened stays in view until you close it or change the search or filter.
If the original code is gone, you see the old line number and the editor goes near that line.
If the file is gone, the thread opens on the review overview. A thread about a whole file opens at the top.

Search shows the matching words in a collapsed reply. The search and counts include every conversation.
For long lists, choose **Show more threads** to see another 50. Search results and new replies are
announced to assistive technology. When an agent needs attention, the Guide and Threads show how to
reach or recover it. You can keep drafting locally.

Type below the conversation. Unsent text stays with its row as you switch threads. Use **Save local draft**
to keep it across sessions or **Send to Agent** to ask a follow-up. **Post to PR…** asks for confirmation.
**Show inline** expands VS Code's own comment widget for actions such as editing a draft. Only
**Show in herdr** brings up the agent terminal. **Whole Guide** brings back **This File**.

You can leave VS Code's bottom **Comments** view closed. To stop it opening automatically for all
extensions, set `comments.openView` to `never` in VS Code settings. DecomPR leaves that choice to you.

### Whole Guide

- **Thread counts.** Click a file's speech bubble to open its conversation. If the file has several,
  the bubble lists them in **Threads**. Clear the file filter with **×**. A check mark means all
  conversations on the file are resolved. Labels like **risk** still describe the findings.

- **Progress.** A strip with one cell for each changed file, in reading order: green once viewed, and tinted by
  its section's level until then. The current cell has an outline. A section open as
  one diff marks all of its cells. Hold the pointer on a cell to see what its row in the reading order says: the
  file's name and folder, what git says of it, its section, whether it is viewed, its note and the kinds of its
  findings. Click a cell to open the file. The guide stays where it is scrolled to.
  Tab to the strip and use Left, Right, Home or End to inspect files. Press Enter to open one or Esc
  to hide the details. More rows appear when the files no longer fit in one line.
- **Summary**, then **Goals**: the change compared with the PR's title and description. Each goal is met, partly
  met, not met, or not asked for.
- **Merge checklist** and **Not tested**.
- **Reading order.** Each section has a level (focus, glance or skip), its reason, and its files. A file has a
  note only when the guide has something to say that the reason and the findings do not. Files the guide does not
  mention are listed under **Not in the guide**. A section may also name a file outside the change that the change
  reaches. A file is shown as its name, then its folder in muted text, here and in the other view. After the
  name comes what git says of the file: a letter when it was added (`A`), deleted (`D`) or renamed (`R`), then
  its lines added in green and deleted in red, as `+4 −9`. A modified file has no letter, and a side with no
  lines is left out. A binary file shows `bin` in place of a count, and a new file git does not track yet has
  no count. Each section's header shows the total for its changed files. A deleted file opens as a diff of its
  old text against nothing. The section the editor is in has a glow in the theme's focus color, and the open file's row is tinted.
  A band of light crosses the section's border once when the editor arrives there. A section open as one diff
  glows with no row tinted. When you open a file or a section from somewhere else, such as the DecomPR list,
  the whole guide brings the active row and its section heading into view together when they fit.
  It leaves your scroll position alone when you navigate from the whole guide itself, including a row, a cell of the progress strip, or a
  file named on a card such as **Goals**. While the editor is on a tour step, the step ringed on the timeline is kept in sight instead
  of the file's row: a step clicked on the timeline moves nothing, and a step taken from elsewhere scrolls the
  timeline only when the ringed step is off screen. A jump to a card by name, such as **Goals** from the list, plays the same band of light on
  that card once, with no glow after it: the glow always means the editor is there.
- **Tours.** One path through the change as a timeline. Click a step to open it, or use **Tour: Next Step** and
  **Tour: Previous Step** (`Ctrl+Alt+]` and `Ctrl+Alt+[`). The step you are on is ringed. A tour stays in hand
  until you leave it, with **Leave the tour** on its timeline or **DecomPR: Tour: Leave Tour**. A step whose
  name is not in its file says `not found`.
- **Questions for the author**, ready to promote.
- **Dismissed**, folded away, when you have dismissed anything.

### This File

What this view shows follows the editor. Open a file and it shows that file's findings with their proposed fixes
and any other threads on it. Its header names the file, so a folded view still says where the editor is. An
editor on something outside the review leaves the view on the last review file. With every editor closed the
view is empty, nothing glows, and Back reopens what was closed.

It does not repeat the whole guide. The file's section, the section's reason and the file's note are in the
glowing section above it, so they are not shown here.

While you walk a tour, a strip at the top of this view shows the step you are on: its name, arrows to the
steps either side, the tour's name as a link to its timeline and notes, and a ✕ to leave the tour. The strip stays when you
look at another file, and says the editor is not on the step; click the step's name to go back to it. A tour may
step through files that are otherwise no part of the review, and the panel goes there with it.
When space is tight, choose **Tour** beside the current step to see the full timeline and notes.

A file that some other tour passes through says so in one line, **On tour**, which starts that tour from this file.

On an open finding, the agent can suggest a next step beside the kind. For example, three **behavior**
findings might call for different responses.

| Suggestion | Example |
|---|---|
| **FYI** | The confirmation email now includes the booking date. |
| **Verify** | The cutoff now uses server time. Check which time zone applies. |
| **Resolve before merge** | Cancelling a booking charges the customer twice. |

The suggestion is optional. It never blocks a merge, posts a comment or starts a fix. It stays out of
the promoted comment. Restoring a dismissed finding brings its suggestion back. Resolving it hides the label.

Choose **Ask about this…** to open the conversation or **Ask agent to edit** to request a change.
**Post to PR…** opens the confirmation dialog when posting is available. **Dismiss** sets a finding aside.
**Mark viewed, next file** moves on in reading order. Findings you dismissed on this file are listed at the bottom,
folded, each with **Restore**.

### A section as one diff

A section's files can be read together, stacked in one diff as a PR page shows them. Use the button on a section's
row in the list, **Open the section as one diff** in the panel, or the same link under a section in the whole
guide. Comment threads show in that diff as they do in a single file.

The second view is then named **This Section**. It lists only the files that have findings or threads, each with
them, and says how many files have none. A tour that passes through the section's files has an **On tour** line,
which starts that tour from its first step there; the step opens one file, so the stacked diff gives way to it. The reason, the notes and the Viewed boxes are in the whole guide above.
**Mark all viewed, next section** moves on. Opening one file by itself turns the view back into **This File**.

The stacked diff is VS Code's own editor, so the extension cannot change how it looks. If the files are hard to
tell apart, set `"multiDiffEditor.experimental.variant": "cards"` in your user settings. Each file then sits in
its own bordered card with a gap between cards, and the card in use is outlined. The setting is experimental in
VS Code (seen in 1.147) and applies to every stacked diff, Git's included.

### Getting around

- **‹ 3 of 9 ›** on a file or a section steps to the previous or next one in reading order, without marking
  anything viewed.
- **← →** in the header of **This File** go back and forward through the files and sections this review has been
  on, returning to the line you left. The same actions are **DecomPR: Go Back in Review** and **Go Forward in Review**, which
  have no keys by default. A place a tour step took you to is returned to as that step, with the tour picked up
  again. This history lasts until the window reloads.
- Each view keeps how far down it was scrolled.

### Progress, and a guide that has gone stale

The DecomPR list shows sections with a level dot and a viewed count, then file names. Tick a file there or in
the panel when you have read it. A file that changes becomes unviewed again; right-click it in the list for
**Open Changes Since Viewed**.

When the checkout moves to another commit, the panel and the list say the guide is from an older commit, with a
button to ask the agent for an update.

Without a guide, use the folders and files in the DecomPR list. A second copy under **Changed files** in
**Whole Guide** starts collapsed. The panel still shows each file's threads.

- A chain of folders that each hold only the next one is a single row, such as `src/app/core`.
- A folder says how many of the files under it are viewed. It has no check box of its own.
- Folders start open, and one you shut stays shut while that review is on screen.
- Nothing is re-sorted: folders and files are in path order together, which is also the order **Mark viewed,
  next file** follows.
- A file under its folder is shown by its name alone. A change with no folders is a plain list, as before.

A section can take files by pattern, so a guide for a large change need not list every test or generated file.
Changed files that no section lists or matches are under **Not in the guide**.

## Several reviews in one folder

Every review is kept until you delete it, and only an archived review can be deleted. A folder can hold many,
and shows one at a time. Exact branch and target names distinguish reviews, including `fix/a` and `fix-a`.
A push to the same PR or a new commit on the same branch keeps your review. A comparison of two
commits follows that exact pair, even when you entered tags or branch names.

- **Starting another review** leaves the one on screen saved: its drafts, the agent's notes, and its agent still
  running. Nothing asks, because nothing is discarded. The one exception: if that agent is working and the
  checkout is about to switch branches, you are asked first, since the files under the agent are about to change.
- **Starting a review of something you reviewed before** resumes that review. A PR, a branch against a target,
  and a pair of commits are each one review, however many times you start them. It opens where you ask this time:
  a review that was in a worktree comes to this folder, and the other way round. An archived one is taken out of
  the archive. To start one afresh, archive it and delete it first.
- **Saved reviews** are the first rows of **Quick Pick**, newest first. A row says what the review is of, how
  many drafts it has and when it was last open, then whatever else applies: `paused`, `in a worktree`,
  `branch is gone`. The review on screen is not in the list. Pick a row to bring that review back:
  - One saved in this folder comes back here. If it belongs to another branch, that branch is checked out first.
    Uncommitted files stop the switch; it says so instead.
  - One saved in a review worktree opens that worktree in a new window.
- **The archive button on a row** archives that review alone. See [Archived reviews](#archived-reviews).
- **Switching branches**, by any means, brings up the saved review of the branch you land on: the one opened
  last if it has several. An archived review is not brought up.

Use **Browse Other PRs** in the review toolbar to browse without pausing. **Return to** brings you back.
Pausing or archiving returns to the navigator and closes the secondary sidebar if the guide is showing.
The navigator remembers your search, PR and preview file while the window stays open.

### Archived reviews

Archive a review when it is done. It goes off screen and out of the saved reviews, and is kept whole: your
drafts, the agent's notes, what you marked viewed, and the commit it last saw.

- **To archive**, use **End Review…** for the review on screen, or the archive button on a saved review's row
  in **Quick Pick**. An agent the review started is ended, and from the row you are asked first when there is
  one. An agent you connected to keeps running; the review lets go of it.
- **A review that has a review worktree to itself** no longer needs the worktree. Archiving it from another
  window offers to remove the worktree, and the review then moves to the main folder.
- **Archived reviews (N)…** is the row after the saved reviews in **Quick Pick**. It opens the archived ones,
  newest first, each with when it was archived. Picking one asks what to do with it:
  - **Look at it as it was** opens a worktree at the commit it last saw, in a new window. The top of
    **Whole Guide** says which commit, and that the review is archived. It stays archived. No agent is attached.
    **End Review…** there offers to put it away again or to delete it.
  - **Resume it** takes it out of the archive and opens it as a saved review opens: here, on its branch, or in
    the worktree it is saved in. After a look, that is the worktree it was looked at in, at that commit. Start a
    review of the same PR or branch to follow it again.
- **The trash button on a row of that list** deletes the review, drafts included. It asks first. Nothing else
  deletes a review. The list comes back afterwards while it has reviews left.

Comments you promoted are on the PR, not in the review. A PR's threads are read from the forge as they are now,
so an archived review shows your drafts and the agent's notes as they were, and the PR's threads as they are.

### A review whose branch is gone

Each time a review is on screen it notes the commit the checkout is on and points a local git ref,
`refs/decompr/<key>`, at it. So git keeps that commit after the branch is merged and deleted. The ref is never
pushed, and it is deleted with the review. An archived review keeps it.

Such a review's row in **Quick Pick** says `branch is gone`. Pick it and it opens in a worktree at that
commit, in a new window, with its files, its drafts and the agent's notes. The top of **Whole Guide** says which
commit it is shown at, and its row in Quick Pick says the same from then on. The agent it had is not attached,
and is ended if the review started it; an agent started there starts fresh.

A review with no branch of its own opens the same way when its commit is not what is checked out: two commits
reviewed in place from a detached checkout, or a review that came back from a worktree that was removed.

## Leaving a review

**End Review…** (the ✕ in the DecomPR list's title bar, or the status bar menu) offers two ways out:

- **Archive** is for a review that is done. It goes off screen and out of the saved reviews, and is kept under
  [Archived reviews](#archived-reviews). An agent this review started is ended and its herdr tab closes. An
  agent you connected to keeps running.
- **Pause** takes the review off screen for now and keeps it saved. Its agent is left alone, as it is when
  another review takes the screen. To bring the review back, choose **Resume** in **Saved & paused**,
  pick its row in **Quick Pick**, or run **DecomPR: Resume Review** from the command palette.

Neither deletes anything. Only an archived review can be deleted, from the list of archived reviews. For an
archived review that is on screen because you are looking at it, **End Review…** offers to put it away again or
to delete it.

- A review started on a branch only shows while the checkout is on that branch. Switch away and it steps aside;
  switch back and it returns. **Resume** in **Saved & paused** can switch back for you.
  Uncommitted changes block the switch.
- If the terminal closes, [recover the agent](#recover-an-agent) or detach it. Your drafts remain available.
- **Remove PR Worktrees…** (the `…` menu of the DecomPR list) removes worktrees made by Start Review. It never
  forces removal. It leaves worktrees with uncommitted changes or unrelated ignored files in place.
  Reviews move back to the main folder and stay in the Quick Pick list.

## Your own edits

The right side of every diff is your real working file, which is what makes go-to-definition and the rest work.
It also means it can be edited:

- The arrow in the gutter between the two sides is VS Code's **Revert Block**. It overwrites that change in your
  working file with the base version. Undo with Cmd+Z in that file, or discard the file in Source Control. To hide
  the arrow everywhere, set `"diffEditor.renderMarginRevertIcon": false`.
- A working-tree review includes your uncommitted edits. In other reviews a warning row shows
  when local edits affect the diff. Click it to inspect the changes in Source Control.
- The list follows the working files on its own: saves, discards, commits and pulls all update it.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `decompr.defaultAgent` | empty | Exact name in the agent list, such as `Codex`. Empty or unknown names leave the choice to you. |
| `decompr.agents` | Claude Code, Codex | The agent CLIs that can be started: a display name and its command line. |
| `decompr.hcPath` | `hc` | Path to the herdr-core CLI. |
| `decompr.herdrAppPath` | `herdr-app` | Path to the herdr-app CLI, used to name spaces and tabs and show the agent. |
| `decompr.herdrSpace` | `decompr` | The herdr-app space that started agents are put in. Empty leaves each agent in the space that holds its repo. |
| `decompr.worktreeDir` | `~/.decompr/worktrees` | Where PR worktrees are created. |
| `decompr.requireAgentStatus` | on | Type into an agent only once it has reported a state to herdr, so a startup dialog never receives review text. |
| `decompr.reviewMethod` | none | How you want each repo reviewed: repo name to text, `*` for the rest. Filled into the focus and method boxes. |

All of these are read from your user settings only. A `.vscode/settings.json` in the reviewed checkout can be
part of the change under review, so it cannot set them.

## Troubleshooting

| Symptom | What to check |
|---|---|
| DecomPR is missing or disabled | Use desktop VS Code 1.145+ and check Extensions for `aladd04.decompr`. Open the Git folder and review Workspace Trust. Only trust code you recognize. Reload the window after an update. |
| No repository or no changes | Check `git --version` and `git status` in the folder. For a working tree review, make sure the repo has a commit and a saved change since HEAD. |
| No PR list or sign-in failed | Check that `origin` points to GitHub.com or Azure DevOps Services. Sign in with an account that can read the repo, or use **DecomPR: Set Access Token (PAT)** and refresh. For local work, dismiss sign-in and use **Other comparisons**. |
| Checkout failed | Read the reported path and check its branch and `git status`. Save any edits or pause the other review there. Open the existing folder directly if needed. |
| An executable is missing | Check `hc --version`, the agent command and CLI sign-in. Set `decompr.hcPath` if VS Code cannot find `hc`. The optional desktop app uses `decompr.herdrAppPath`. |
| Agent waiting or no status | Open the Herdr terminal and check for sign-in, trust or permission prompts. Review them there. Wait for the CLI to report its status before sending more text. |
| Lost connection or terminal | Use [Recover Agent…](#recover-an-agent) to retry or resume. Check for an earlier reply before resending. For future Codex conversations, check [hook setup](#set-up-codex-resume). |

## Known limits

- PRs require GitHub.com or Azure DevOps Services. Saved GitHub Enterprise drafts remain local.
- Use a trusted workspace. The extension reserves `.decompr/` for local data and refuses tracked review folders.
- Reviews only read regular files inside the checkout. A link to an external file cannot be opened in a review diff.
- The sizes at which a change counts as large are fixed in the code (`LARGE` in `src/agentText.ts`).
- The rendered overview cannot show comments. Use **Threads** to read and reply to review-wide
  conversations. Start new ones on the overview's text page.
- Goals are compared with the PR's title and description only. Linked work items and issues are not fetched.
- Pictures in a PR description are links. One that needs you to be signed in, as an Azure DevOps attachment
  does, may not load on the overview.
- The agent needs permission to append to `agent.jsonl` in the review's folder under `.decompr/reviews/`.
  Claude Code in its default mode asks every time.
- A review that moves between this folder and a worktree needs a replacement agent. The previous
  agent was given the old paths to its files.
- A review open in one window should not be started, moved, archived or deleted from another. The first window
  stops saving once it sees the review's folder is gone or the review is no longer the one on screen there, and
  says so in Output → **DecomPR**. It keeps showing the review until it is next brought to the front.
- An archived review is the review as you left it, not a history of it. Reviewing the same PR again takes it
  out of the archive and carries on in the same review.
- Archived reviews live in the checkout's `.decompr/` folder, like every review. Deleting the clone deletes
  them.
- Posting to a PR that is already completed has not been tried on either forge.
- Comments can only be added on the new side of a diff, not on removed lines.
- Azure DevOps threads use the line numbers from when they were written; they are not re-mapped to the latest
  push.
- GitHub "resolved" state is not shown.
- A branch that exists locally is reviewed as it is locally, even if origin has newer commits.
- A PR from a fork can only open in a worktree, since its branch is not on origin.
- A PR worktree is a bare checkout: run your usual restore or install there if the language servers need it.
- The review's back and forward history is lost when the window reloads.
