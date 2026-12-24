#!/usr/bin/env bash
# Every story file is in the built catalog's index: a file Storybook could not load leaves no story there.
# Run from the repository's root after `bun run catalog:build` (ci.yml).
set -euo pipefail
index=tools/catalog/dist/index.json
test -s "$index"
files=$(git ls-files 'packages/ui/stories/*.stories.tsx' 'apps/web/stories/*.stories.tsx' 'apps/desktop/stories/*.stories.tsx')
test -n "$files"
jq -c '[.entries[] | select(.type == "story")][0]' "$index"
missing=0
for f in $files; do
  if ! jq -e --arg f "$f" 'any(.entries[]; .type == "story" and (.importPath | endswith($f)))' "$index" >/dev/null; then
    echo "::error file=$f::no story of this file is in the catalog's index"
    missing=1
  fi
done
stories=$(jq '[.entries[] | select(.type == "story")] | length' "$index")
echo "$stories stories from $(wc -l <<<"$files") files" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
exit "$missing"
