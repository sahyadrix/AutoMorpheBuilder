#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# delete_run_artifacts.sh
# Delete every temporary artifact uploaded by the current workflow run.
#
# Supports bounded parallel deletion via DELETE_CONCURRENCY (default 1 for
# deterministic sequential ordering in unit tests; set to e.g. 6 in CI).
# A failed delete only warns: the artifact still expires at its retention date.
# ---------------------------------------------------------------------------

set -Eeuo pipefail

# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

# ---------------------------------------------------------------------------
# 1. Configuration
# ---------------------------------------------------------------------------

DELETE_CONCURRENCY="${DELETE_CONCURRENCY:-1}"

if ! [[ "$DELETE_CONCURRENCY" =~ ^[1-9][0-9]*$ ]]; then
  log_error "DELETE_CONCURRENCY must be a positive integer (got: $DELETE_CONCURRENCY)."
  exit 1
fi

# ---------------------------------------------------------------------------
# 2. Single-Artifact Delete Worker
# ---------------------------------------------------------------------------

delete_one() {
  local id="$1"
  if gh api -X DELETE "repos/${GITHUB_REPOSITORY}/actions/artifacts/${id}"; then
    log "Deleted artifact ${id}"
  else
    log_warn "Could not delete artifact ${id}; it will expire at its retention date."
  fi
}

# ---------------------------------------------------------------------------
# 3. Delete All Artifacts for This Run
# ---------------------------------------------------------------------------

ids="$(gh api --paginate "repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/artifacts" --jq '.artifacts[].id')"

if [ -z "$ids" ]; then
  log "No artifacts to delete."
  exit 0
fi

pids=()
for id in $ids; do
  if [ "$DELETE_CONCURRENCY" -le 1 ]; then
    delete_one "$id"
  else
    delete_one "$id" &
    pids+=("$!")

    if [ "${#pids[@]}" -ge "$DELETE_CONCURRENCY" ]; then
      wait -n || true
      alive=()
      for pid in "${pids[@]}"; do
        if kill -0 "$pid" 2>/dev/null; then
          alive+=("$pid")
        fi
      done
      pids=("${alive[@]+"${alive[@]}"}")
    fi
  fi
done

for pid in "${pids[@]+"${pids[@]}"}"; do
  wait "$pid" || true
done
