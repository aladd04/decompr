#!/usr/bin/env bash
set -euo pipefail

code --install-extension "out/$npm_package_name-$npm_package_version.vsix" --force
