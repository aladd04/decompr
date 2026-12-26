# Contributing

DecomPR was built with AI assistance. Humans and their AI agents are welcome.
A small bug report, a clearer setup step or a test that
captures a confusing review is useful on its own. Please follow our [code of conduct](CODE_OF_CONDUCT.md).

To [report a bug or suggest a feature](https://github.com/aladd04/decompr/issues/new/choose),
use a made-up repo or a minimal example. For sensitive reports, follow [SECURITY.md](SECURITY.md).
For a new host, a change to the saved review format or a large UI change, discuss the approach first.

## From fork to pull request

1. Fork this repository on GitHub, then clone **your fork**. Keep `origin` pointed at your fork.
2. From its checkout, add this repository as `upstream` and branch from the latest `main`.

   ```sh
   git remote add upstream https://github.com/aladd04/decompr.git
   git fetch upstream
   git switch -c fix/short-description upstream/main
   ```

3. Make one focused change. Include a regression test for a fix and update the relevant docs.
   Follow the changelog rules below.
4. Run the checks, inspect the diff and commit only the files you intend to share.
5. Push with `git push -u origin HEAD`. Open a pull request from your fork into the original
   repository's `main`. You don’t need write access here.

## Contributing an agent integration

DecomPR uses Herdr for agent-assisted reviews today. Would you use another host, such as T3?
[Propose an integration](https://github.com/aladd04/decompr/issues/new?template=integration.yml)
and tell us how you’d start a review, ask follow-up questions and reconnect after a disconnect.
To add a launch command inside Herdr, use `decompr.agents`.

Start with the [adapter walkthrough](docs/internals.md#adding-an-integration) and the terminal-free
example in [test/agents.test.ts](test/agents.test.ts). Use a synthetic review to show that messages
reach the right conversation, an interrupted Fix cannot be replayed automatically, and switching
the default leaves existing conversations alone. Keep manual review usable without any host.

## Build and test

Use Node.js 22 or newer, npm and Git. From the repository root run

```sh
npm ci
npm test
npm run package
```

These commands compile TypeScript, run the unit tests and build a local VSIX in `out/`. They need no agent,
Herdr, private repo or API token.

### Try a build

With Bash, Git and VS Code's `code` command on PATH, choose one of the following.

- **Fresh VSIX** · `npm run vsix:try` packages the extension and opens a new VS Code window with
  separate user data, extensions and a disposable Git repo. Inspect the sample edit, trust the folder
  if comfortable and follow the [quick start](README.md#quick-start). Close the window when done.
  The printed temporary folder holds the profile and sample repo. You can remove it after closing VS Code.
  This isolates editor state. External programs and your home directory are still accessible.
- **Source** · After building, use separate directories for a development host with a disposable repo.

  ```sh
  trial=$(mktemp -d)
  code --user-data-dir="$trial/data" --extensions-dir="$trial/extensions" \
    --extensionDevelopmentPath="$PWD" /path/to/a/disposable/repo
  ```

- **Usual editor** · `npm run vsix:install` builds and installs into your normal profile on macOS or
  Linux. Run **Developer: Reload Window** after installing.

### Documentation checks

Check the [quick start](README.md#quick-start) and [walkthrough](docs/walkthrough.md) when labels
change. Use a disposable checkout and illustrative data for any replacement captures. Check visible
paths, user names, notifications and file metadata before sharing. Label prepared agent output.

Keep README visuals in `docs/images/`. GitHub uses the relative paths. Packaging uses the PNG
wordmark and HTTPS image URLs on the public repository’s main branch. Inspect `out/README.md`
after packaging. Remote images need those files on public main. The video and screenshots
stay outside the VSIX.

### Editor checks

`npm run test:install` automates the [local review](README.md#quick-start) across two launches of
desktop VS Code. It uses the packaged VSIX, a temporary profile and a synthetic repo. It needs the
same tools as `vsix:try` and the editor executable described below. The automated trial skips the
trust dialog only in its generated workspace. The interactive trial keeps normal trust prompts.

For changes to VS Code, worktrees or agent behavior, also run `npm run test:host` when available.
This opens an isolated VS Code window and starts a stand-in agent in real herdr-core terminals.
It needs Bash, `hc` and desktop VS Code. Set `VSCODE_BIN` to the editor executable if it isn't at the
default macOS location. Open Herdr to exercise tab naming. The test prints the temporary folder
where it leaves its logs. Say which checks you ran and what you couldn't test.

### Checking conversation recovery

For a live check, use a disposable checkout and a new review with a synthetic prompt. Use the default
Claude Code command or [set up Codex resume](docs/guide.md#set-up-codex-resume) before starting Codex.

1. Wait for a reply. Hover over the review status bar item and check for **Conversation ID saved for recovery**.
2. End only the test agent's terminal in Herdr. Reload the VS Code window and reopen the review if needed.
3. When the agent is unavailable, choose **Recover Agent…** then **Resume conversation**.
   Verify the new terminal shows the same conversation, the earlier prompt ran only once and drafts remain.
4. With Codex setup skipped, verify that a new review still works and a lost agent offers setup for
   future conversations. Use **Remove Hook** if you installed the hook just for this check.

## Working with AI

Use the tools that help you. Give them [AGENTS.md](AGENTS.md) and review every change before submitting.
You own the result. Explain why it works, mention material AI help, and check any reused code, images
or wording for permission and attribution. Keep private code, credentials, review folders, transcripts
and session links out of commits, screenshots and PRs. Contributions are offered under [MIT](LICENSE).

## Changelog

For each user-visible change, add a short bullet under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md).
Use the first applicable heading from Added, Changed, Deprecated, Removed, Fixed or Security.
Create a missing heading once. Describe the effect on a reviewer and any action they need to take.
For example, “Reopening a review now restores dismissed findings after a branch rename.”

Skip entries for tests, docs and internal refactors with no change in behavior. Explain the omission
in the PR. Leave released entries, dates, tags and the package version to the maintainer.

## Cutting a release

1. Review Unreleased against the merged changes. Use a patch for fixes, a minor for compatible
   features and a major for breaking changes. Describe any migration steps explicitly.
2. Move those notes under `## [X.Y.Z] - YYYY-MM-DD` and leave an empty Unreleased section above.
   Run `npm version X.Y.Z --no-git-tag-version` with the same version to update the manifest and lockfile.
3. Run the checks above and `npm audit`. Verify the packaged README, changelog, license and notices.
   Test installation and reopening a saved review in a disposable checkout.
4. Commit the version and notes together. Once merged, tag that commit `vX.Y.Z` and use the notes for
   the GitHub release. Attach the VSIX built from that commit. Marketplace publishing is separate.
