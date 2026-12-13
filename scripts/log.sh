#!/usr/bin/env bash
# Runs a command, tees output to logs/<timestamp>-<slug>.log and records exit code and duration.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ts=$(date +%Y%m%d-%H%M%S)
slug=$(echo "$*" | tr -c 'a-zA-Z0-9' '-' | tr -s '-' | cut -c1-60 | sed 's/-$//')
f="$ROOT/logs/$ts-$slug.log"
{ echo "\$ $*"; echo "# cwd: ${PWD/#$ROOT/.}"; echo "# started: $(date -Iseconds)"; } > "$f"
start=$(date +%s)
"$@" 2>&1 | tee -a "$f"
code=${PIPESTATUS[0]}
end=$(date +%s)
{ echo "# exit: $code"; echo "# duration: $((end-start))s"; } >> "$f"
echo "[log] $f (exit $code, $((end-start))s)" >&2
exit $code
