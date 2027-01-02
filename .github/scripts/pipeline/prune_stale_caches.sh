#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# prune_stale_caches.sh
# Keep only the single newest `apk-<appId>-*` cache entry per app so older
# versions (e.g. after a patch repo version bump) are deleted automatically
# while shared caches (Playwright, apkeep, .mpp, apk-urls) stay protected.
#
# Supports bounded parallel deletion via CACHE_DELETE_CONCURRENCY (default 1
# for deterministic sequential ordering in unit tests; set to e.g. 6 in CI).
# Uses `sub("-[0-9].*$"; "")` so hyphenated app IDs (e.g. `image-date-fixer`)
# are grouped accurately.
# ---------------------------------------------------------------------------

set -Eeuo pipefail

# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"

# ---------------------------------------------------------------------------
# 1. Configuration
# ---------------------------------------------------------------------------

CACHE_DELETE_CONCURRENCY="${CACHE_DELETE_CONCURRENCY:-1}"

if ! [[ "$CACHE_DELETE_CONCURRENCY" =~ ^[1-9][0-9]*$ ]]; then
  log_error "CACHE_DELETE_CONCURRENCY must be a positive integer (got: $CACHE_DELETE_CONCURRENCY)."
  exit 1
fi

# ---------------------------------------------------------------------------
# 2. Single-Cache Delete Worker
# ---------------------------------------------------------------------------

delete_one() {
  local id="$1"
  if gh cache delete "$id"; then
    log "Deleted stale APK cache ${id}"
  else
    log_warn "Could not delete stale APK cache ${id}; it will expire naturally."
  fi
}

# ---------------------------------------------------------------------------
# 3. Identify & Prune Stale Per-App APK Caches
# ---------------------------------------------------------------------------

ids="$(gh cache list --json id,key,lastAccessedAt --limit 500 \
  | jq -r '
      map(select(.key | startswith("apk-")))
      | group_by(.key | sub("-[0-9].*$"; ""))
      | map(sort_by(.lastAccessedAt) | reverse | .[1:][])
      | .[].id
    ')"

if [ -z "$ids" ]; then
  log "No stale APK caches to delete."
  exit 0
fi

pids=()
for id in $ids; do
  if [ "$CACHE_DELETE_CONCURRENCY" -le 1 ]; then
    delete_one "$id"
  else
    delete_one "$id" &
    pids+=("$!")

    if [ "${#pids[@]}" -ge "$CACHE_DELETE_CONCURRENCY" ]; then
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
