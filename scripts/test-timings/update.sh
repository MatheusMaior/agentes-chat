#!/usr/bin/env bash
# Brings the times CI splits the backend and web tests by (backend.json, web.json) up to date from its merge queue runs,
# which test every file: each file's median over the runs named. One machine takes up to twice as long as another, so name
# five or more. Needs gh.
# Usage: scripts/test-timings/update.sh <run id>...
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
for run in "$@"; do
  gh run download "$run" --pattern 'test-timings-*' --dir "$dir/$run"
done
for tests in backend web; do
  jq -s '{version: 1, files: (map(.files | to_entries[]) | group_by(.key)
    | map({key: .[0].key, value: (map(.value) | sort | .[length / 2 | floor])}) | from_entries)}' \
    "$dir"/*/test-timings-"$tests"-*/timings.json > "$dir/$tests.json"
  mv "$dir/$tests.json" "$(dirname "$0")/$tests.json"
done
