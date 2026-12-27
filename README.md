# ![DecomPR](docs/images/decompr.svg)

**Decompose complex pull requests into manageable reviews.**

Review pull requests and local changes in VS Code. Break large diffs into logical sections,
follow a change across files and ask questions on the lines you’re reading. Drafts stay local
until you choose to post.

[Install](#install) · [Try a five-minute review](#quick-start) · [Watch the 58-second demo](docs/media/walkthrough.mp4) · [Read the walkthrough](docs/walkthrough.md)

Local reviews need only VS Code and Git. Connect GitHub or Azure DevOps for pull requests.
For a guided review, bring your own coding agent through [Herdr](#what-you-need).

![DecomPR highlights ORDER BY created_at DESC on line 118 beside a three-file reading order and a finding about the queue](docs/images/review-file.png)

*The first reader in line should get the book. The return code gives it to the last.*
The screenshots and video use an example PR and prepared agent responses.

## Install

Use desktop VS Code 1.145 or newer, Git and a trusted folder. A packaged install needs no Node.js.

- [**Marketplace**](https://marketplace.visualstudio.com/items?itemName=aladd04.decompr) · In VS Code’s Extensions view, search for `@id:aladd04.decompr` and choose
  **Install**. If the listing doesn’t appear, use a VSIX or build from source.
- **VSIX** · Check [GitHub Releases](https://github.com/aladd04/decompr/releases) for a `.vsix` file.
  In VS Code, choose **Extensions → … → Install from VSIX…**, select the file, then run
  **Developer: Reload Window**. Repeat with a newer file to update.
- **Source** · On macOS or Linux, you’ll need Node.js 22+, npm, Bash and the `code` CLI on your PATH.
  Run these commands from the repository root.

  ```sh
  npm ci
  npm run vsix:install
  ```

  Then choose **Developer: Reload Window** in VS Code. See the [build instructions](CONTRIBUTING.md#build-and-test)
  for development and isolated testing.

## Quick start

Try this in a local Git repository with at least one commit. No sign-in or agent is needed.

1. Open the folder in VS Code. Edit a tracked file, save it and leave it uncommitted.
2. Click **DecomPR** in the Activity Bar. Choose **Review working tree…** or
   **Other comparisons → Working tree vs. HEAD or remote…**, then **HEAD**.
3. Click **+** beside a changed line on the new side of the diff. Write a question, choose
   **Save local draft** and check the box beside the file to mark it viewed.
4. Run **DecomPR: End Review… → Pause the review**, then **Developer: Reload Window**.
5. Open **DecomPR → Saved & paused** and choose **Resume**. Look for your draft and check mark.

To share notes outside the extension, run **DecomPR: Copy My Comments as Markdown**.
It copies your drafts with their file names and line numbers.

## See DecomPR in action

Imagine you’re reviewing a pull request that adds book reservations to a library app.
It changes 27 files across API routes, business logic, database queries and email notifications.

This is where DecomPR gets its name. In a guided review, your agent decomposes the pull request
into groups of related changes so you can follow one behavior at a time. Let’s start with book returns.

Alex reserved a book before Jo. When someone returns the only copy, who gets the pickup email?

### Preview the change

Select a PR to read its description, filter files and compare changes in a unified or split diff
before checkout. Search for `hold` to narrow this PR to five files. Choose **Start review**
to open the selected file in VS Code’s native diff editor.

![The PR browser shows five matches for hold and previews the selected hold service](docs/images/browser.png)

### Follow the code

Run **DecomPR: Guided Review**, choose your CLI and give it a focus.
For this review, the prompt is “Use REVIEW.md. Follow what happens when a book is returned.”
You can also name an installed skill or [set a reusable review method](docs/guide.md#your-own-review-skill-or-method).

The guide groups files by what they do. Follow the tour from the return route to the loan service,
the hold queue and the email. The queue lists Alex first, but the return query sorts newest first.

![A tour follows the return through four steps with promoteNext selected in the hold service](docs/images/tour.png)

### Decide what to share

Ask about the changed line. In **Threads**, search for a word from the answer to reopen it beside the code.
Here, the reviewer asks for a regression test with two readers.

![Searching for Alex in Threads shows the question and the agent’s explanation beside the selected query](docs/images/conversation.png)

Choose **Save local draft** to keep the comment in the checkout. **Post to PR…** shows the destination
and text for confirmation. Cancel to keep the draft. **Ask agent to edit** hands the change to your agent.

[See the confirmation and saved review](docs/walkthrough.md#decide-what-to-post) · [Read the transcript](docs/walkthrough.md#transcript)

## Review a large change selectively

From 100 files or 5,000 changed lines, choose **Map first** or **Full guide**.
A map groups files without reading any in full. Use **Review Sections in Depth…** to choose where
the agent should look closely. In the [127-file example](docs/walkthrough.md#review-two-files-out-of-127),
the reviewer selects the two checkout files and leaves the generated SDK unread.

## What you need

- **Manual review** uses Git and desktop VS Code. Compare branches, commits or local edits.
- **Pull requests** use GitHub.com or Azure DevOps Services. See [sign-in and tokens](docs/guide.md#sign-in-and-tokens).
- **Agent assistance** requires [herdr-core](https://github.com/herdrdev/herdr-core) (`hc`) and a configured,
  signed-in CLI such as Claude Code or Codex. [herdr-app](https://github.com/herdrdev/herdr-app) adds tab naming
  and focus. Choose a default with `decompr.defaultAgent`. See [agent setup](docs/guide.md#the-agent),
  [optional Codex resume](docs/guide.md#set-up-codex-resume) and [connection recovery](docs/guide.md#recover-an-agent).

## Safety

Drafts and review state are plain text in the Git-ignored `.decompr/` folder. Programs with filesystem
access can read them. An agent runs with your CLI’s permissions and may send code, PR text and comments
to its provider. Check those permissions before you start. DecomPR asks before it posts a comment or
reply. Agents with their own credentials may act independently. [Security and privacy](SECURITY.md)

## Known limits

Desktop testing covers macOS. Linux CI checks the build and unit tests. Reports from Windows and Linux
are welcome. Add comments on the new side of a diff. Each review supports one agent.
[All known limits](docs/guide.md#known-limits)

## Help and contributions

[User guide](docs/guide.md) · [Troubleshooting](docs/guide.md#troubleshooting) · [Issues](https://github.com/aladd04/decompr/issues) · [Changelog](CHANGELOG.md)

[Contribute](CONTRIBUTING.md) · [Propose an integration](CONTRIBUTING.md#contributing-an-agent-integration) · [Code map](docs/internals.md) · [Scope and priorities](docs/requirements.md)

## Acknowledgements

The guide's format takes ideas and some of its vocabulary from
[reflektor](https://github.com/bashovski/reflektor). See the [MIT notice](THIRD_PARTY_NOTICES.md).

## License

You can use, change, share and sell this code. Keep the copyright and permission notices with copies
or substantial portions. See the [MIT license](LICENSE).
