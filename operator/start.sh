#!/usr/bin/env bash
set -euo pipefail

umask 077
state_dir="$HOME/.local/state/hakem-operator"
mkdir -p "$state_dir"
if [[ -f "$state_dir/pid" ]] && kill -0 "$(cat "$state_dir/pid")" 2>/dev/null; then
  exit 0
fi

nohup python3 operator/server.py >"$state_dir/panel.log" 2>&1 </dev/null &
printf '%s\n' "$!" >"$state_dir/pid"
printf 'Open the private port named Hakem Zehn admin. Read the login code with: cat ~/.local/state/hakem-operator/panel.log\n'
