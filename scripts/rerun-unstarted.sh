#!/usr/bin/env bash
# Run a workflow run's jobs again when all that went wrong is that GitHub had
# no machine for them: it gives a job up once none took it for a while. A job
# that failed on a machine is left for someone to read.
#
#   GH_TOKEN and GH_REPO in the environment, as `gh` reads them;
#   rerun-unstarted.sh <run id>
#
# EVERY is how many seconds apart the attempts begin, ATTEMPTS the last one
# made, and POLL how many seconds apart the run is looked at.
set -euo pipefail

run="${1:?usage: rerun-unstarted.sh <run id>}"
every="${EVERY:-1800}" attempts="${ATTEMPTS:-10}" poll="${POLL:-60}"
about() { gh api "repos/{owner}/{repo}/actions/runs/$run" --jq "$1"; }
moved_on() { [ "$(about .run_attempt)" -gt "$attempt" ]; }

while :; do
  read -r attempt conclusion < <(about '"\(.run_attempt) \(.conclusion)"')
  echo "Attempt $attempt: $conclusion"
  # One cancelled by hand is a failure to nobody.
  [ "$conclusion" = failure ] || exit 0

  failed="$(gh api --paginate "repos/{owner}/{repo}/actions/runs/$run/attempts/$attempt/jobs?per_page=100" \
    --jq '.jobs[] | select(.conclusion != "success" and .conclusion != "skipped")
      | "\(if (.runner_name // "") == "" then "unstarted" else "ran" end)\t\(.name)"')"
  echo "$failed"
  if [ -z "$failed" ] || grep -q '^ran' <<<"$failed"; then
    echo "What failed ran on a machine, so it is not run again."
    exit 0
  fi
  if [ "$attempt" -ge "$attempts" ]; then
    echo "::error::No machine took it in $attempt attempts."
    exit 1
  fi

  began="$(about '.run_started_at | fromdate')"
  left=$((began + every - $(date +%s)))
  [ "$left" -le 0 ] || sleep "$left"
  # Someone may run it again by hand at any time, even between the look and the
  # rerun. That attempt is followed instead, as no other job of Rerun does.
  moved_on || gh run rerun "$run" --failed || moved_on
  until [ "$(about "(.run_attempt > $attempt) and .status == \"completed\"")" = true ]; do
    sleep "$poll"
  done
done
