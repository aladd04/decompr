# Security and privacy

## Report a problem privately

On GitHub, open the [Security tab](https://github.com/aladd04/decompr/security) and select
**Report a vulnerability**. Include the affected version, impact and steps to reproduce with
synthetic data. Security fixes target the latest version.

If the button is missing, use the [maintainer’s email in the code of conduct](CODE_OF_CONDUCT.md)
to request a private reporting channel. Leave vulnerability details out of that first message.
Never post sensitive details in an issue or include real tokens, private PRs or a review folder.

## Before reviewing a change

- Only use a workspace you trust. A PR can change instructions, settings and executable code.
  A separate Git worktree shares the repository and your account permissions. For unfamiliar code,
  use an isolated environment with limited credentials. Inspect the diff before running builds or agents.
- The extension invokes Git and the CLIs you configure. The agent can read files and act with its own
  permissions. Keep approval prompts enabled and check the terminal before sending a message.
  Instructions to avoid running code or making changes cannot enforce those limits.
- Only use agents and providers approved for the material you review. An agent may receive selected code,
  earlier comments and PR descriptions, and may read other files. Authenticate with your own CLI.
  Never paste provider keys into prompts or share a signed-in agent between users.
- DecomPR uses GitHub.com and Azure DevOps Services APIs to fetch PRs and post comments you confirm.
  Prefer VS Code sign-in. The GitHub sign-in requests the broad `repo` scope. Use the narrowest access
  that works for your repository. Saved access tokens use VS Code SecretStorage. To remove one, run
  **DecomPR: Set Access Token (PAT)**, choose the service and submit an empty value.
- Review data is plaintext under `.decompr/`, including snippets, comments and PR text. Git ignore
  rules do not protect it from other programs, backups or forced adds. Never commit or share this folder.
  Pausing and archiving keep the data. Delete an archived review to remove its local files and Git pin.
  Agents, providers and terminal scrollback may retain their own copies.
- Optional Codex resume adds a user-level startup hook. Review **Saving DecomPR conversation ID**
  in Codex before trusting it. The helper saves only the terminal handle and session ID for a marked
  launch under `$CODEX_HOME/decompr/`. DecomPR removes that temporary file after saving the ID in
  the review. An interrupted or abandoned launch may leave a file there. Run **Set Up Codex Resume…**
  and choose **Remove Hook** before uninstalling to remove the hook and helper.
