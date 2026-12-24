#!/usr/bin/env bash
# One open issue per report, found by its exact title: created when there is something to say, its body replaced on
# each run (an edit notifies nobody), closed once there is nothing. Usage: report-issue.sh <title> <body-file|-> where
# `-` means nothing to report. Needs GH_TOKEN with `issues: write`: no pull request is ever opened.
set -euo pipefail
title="$1"
body="$2"
open="$(gh issue list --state open --search "\"$title\" in:title" --json number,title \
  --jq ".[] | select(.title == \"$title\") | .number" | head -1)"
if [ "$body" = "-" ]; then
  [ -z "$open" ] || gh issue close "$open" --comment "Nothing new any more."
elif [ -n "$open" ]; then
  gh issue edit "$open" --body-file "$body"
else
  gh issue create --title "$title" --body-file "$body"
fi
