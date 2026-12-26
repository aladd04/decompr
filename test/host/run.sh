#!/bin/bash
# Runs test/host/run.ts inside a real, isolated VS Code window.
# It builds a throwaway git repo with a saved branch review, opens it with this
# extension loaded, and prints what passed. Needs `hc` (herdr-core) on PATH.
# Usage: test/host/run.sh [parent-dir]
set -euo pipefail

EXT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d "${1:-${TMPDIR:-/tmp}}/decompr-host.XXXXXXXX")"
echo "Test workspace: $WORK"
CODE="${VSCODE_BIN:-/Applications/Visual Studio Code.app/Contents/MacOS/Code}"
REPO="$WORK/repo"
# VS Code puts a socket in its user-data dir, and socket paths must be short.
UD="$(mktemp -d)"
trap 'rm -rf "$UD"' EXIT

mkdir -p "$REPO" "$UD/User"
# Manual review starts with no usable Herdr installation.
printf '{"decompr.hcPath":"%s/missing-hc","decompr.herdrAppPath":"%s/missing-app"}\n' "$WORK" "$WORK" > "$UD/User/settings.json"
cd "$REPO"
git init -q -b main
git config user.email test@example.invalid
git config user.name test
printf 'one\ntwo\nthree\nfour\n' > a.ts
printf 'old\n' > old.ts
mkdir shared && printf 'shared\n' > shared/lib.ts
git add -A && git commit -q -m base
git checkout -q -b feature
printf 'one\nTWO\nthree\nfour\n' > a.ts
printf 'new file\n' > b.ts
git rm -q old.ts
git add -A && git commit -q -m change
BASE="$(git merge-base main HEAD)"

# An origin with three branches; "other" exists only there.
git init -q --bare "$WORK/origin.git"
git remote add origin "$WORK/origin.git"
git checkout -q -b other main
printf 'other work\n' > c.ts
git add -A && git commit -q -m other
git push -q origin main feature other
git checkout -q feature
git branch -q -D other
git fetch -q origin

# A browser-only snapshot with sibling and nested folders. Keep it out of the branch picker.
git checkout -q --detach main
for area in api client; do
  for section in one two three; do
    mkdir -p "src/$area/$section"
    for n in {0..9}; do printf 'export const value = %s;\n' "$n" > "src/$area/$section/$n.ts"; done
  done
done
git add src && git commit -qm 'large preview'
git update-ref refs/test/large HEAD
git checkout -q feature

(cd "$EXT" && npx tsc -p .)
node "$EXT/out/test/host/seed.js" "$REPO" "$BASE"
cp "$EXT/test/host/fake-agent.js" "$EXT/out/test/host/fake-agent.js"

set +e
"$CODE" "$REPO" \
  --extensionDevelopmentPath="$EXT" \
  --extensionTestsPath="$EXT/out/test/host/run.js" \
  --user-data-dir="$UD" \
  --extensions-dir="$WORK/extensions" \
  --disable-workspace-trust --skip-welcome --skip-release-notes --disable-updates \
  > "$WORK/vscode.log" 2>&1
CODE_EXIT=$?
set -e

cat "$WORK/host-result.txt" 2>/dev/null || { echo "no result file; see $WORK/vscode.log"; tail -30 "$WORK/vscode.log"; }
echo "vscode exit code: $CODE_EXIT"
exit $CODE_EXIT
