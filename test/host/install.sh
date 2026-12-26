#!/usr/bin/env bash
# Install from the packaged VSIX, never from the development checkout.
set -euo pipefail
mode=$1
candidate="$PWD/out/$npm_package_name-$npm_package_version.vsix"
work=$(mktemp -d /tmp/decompr.XXXXXXXX)
work=$(cd "$work" && pwd -P)
repo="$work/repo"
echo "Disposable installation: $work"
unset VSCODE_IPC_HOOK_CLI VSCODE_PORTABLE GITHUB_TOKEN GH_TOKEN AZURE_DEVOPS_EXT_PAT
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_COUNT=0
isolated=(--user-data-dir="$work/data" --extensions-dir="$work/extensions")

git init -q -b main "$repo"
printf 'const retries = 2;\n' > "$repo/retry.js"
git -C "$repo" add retry.js
git -C "$repo" -c user.name=Reviewer -c user.email=reviewer@example.invalid commit -qm 'Initial retry limit'
printf 'const retries = 3;\n' > "$repo/retry.js"

code "${isolated[@]}" --install-extension "$candidate"
installed=$(code "${isolated[@]}" --list-extensions)
[[ "$installed" == aladd04.decompr ]] || { echo "Expected only aladd04.decompr, found $installed" >&2; exit 1; }

if [[ "$mode" == try ]]; then
  echo 'Open DecomPR, choose Review working tree… and select HEAD.'
  code "${isolated[@]}" --new-window --wait "$repo"
  exit
fi

# Only the empty driver is in development mode. DecomPR loads from the install above.
editor=${VSCODE_BIN:-/Applications/Visual Studio Code.app/Contents/MacOS/Code}
mkdir -p "$work/driver" "$work/data/User"
printf '%s\n' '{"name":"install-test","publisher":"test","version":"0.0.1","engines":{"vscode":"*"}}' > "$work/driver/package.json"
printf '{"decompr.hcPath":"%s/no-hc","decompr.herdrAppPath":"%s/no-app"}\n' "$work" "$work" > "$work/data/User/settings.json"
check_install() {
  local step=$1
  if ! DECOMPR_STEP="$step" "$editor" "${isolated[@]}" "$repo" \
    --extensionDevelopmentPath="$work/driver" --extensionTestsPath="$PWD/out/test/host/install.js" \
    --disable-workspace-trust --skip-welcome --skip-release-notes --disable-updates \
    > "$work/$step.log" 2>&1 || [[ ! -f "$work/$step.ok" ]]; then
    tail -40 "$work/$step.log"
    exit 1
  fi
  cat "$work/$step.ok"
}

check_install fresh
check_install reopen
