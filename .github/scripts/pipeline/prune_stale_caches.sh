#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# prune_stale_caches.sh
# Prunes superseded GitHub Actions caches after a build so the repo stays
# well below GitHub's 10 GB cache cap:
#   - `apk-<appId>-*`          : keep 1 newest per app
#   - `playwright-*`           : keep 1 newest
#   - `node-cache-*` (npm)     : keep 1 newest
#   - `morphe-patches-<slug>-*`: keep 1 newest per patch repo slug
#   - `codeql-trap-*`          : keep 4 newest
# Protected untouched: `apkeep-*`, `apk-urls-*`.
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
KEEP_CODEQL_CACHES="${KEEP_CODEQL_CACHES:-4}"

if ! [[ "$CACHE_DELETE_CONCURRENCY" =~ ^[1-9][0-9]*$ ]]; then
  log_error "CACHE_DELETE_CONCURRENCY must be a positive integer (got: $CACHE_DELETE_CONCURRENCY)."
  exit 1
fi
if ! [[ "$KEEP_CODEQL_CACHES" =~ ^[0-9]+$ ]]; then
  log_error "KEEP_CODEQL_CACHES must be a non-negative integer (got: $KEEP_CODEQL_CACHES)."
  exit 1
fi

# ---------------------------------------------------------------------------
# 2. Single-Cache Delete Worker
# ---------------------------------------------------------------------------

delete_one() {
  local id="$1"
  if gh cache delete "$id"; then
    log "Deleted stale cache ${id}"
  else
    log_warn "Could not delete stale cache ${id}; it will expire naturally."
  fi
}

# ---------------------------------------------------------------------------
# 3. Identify & Prune Stale Caches
# ---------------------------------------------------------------------------

ids="$(gh cache list --json id,key,lastAccessedAt --limit 500 \
  | jq -r --argjson keepCodeql "$KEEP_CODEQL_CACHES" '
      def stale_group(keep): sort_by(.lastAccessedAt) | reverse | .[keep:][];
      [
        (map(select((.key | startswith("apk-")) and ((.key | startswith("apk-urls-")) | not)))
          | group_by(.key | sub("-[0-9].*$"; ""))
          | map(stale_group(1))
          | .[].id),
        (map(select(.key | startswith("playwright-")))
          | stale_group(1) | .id),
        (map(select(.key | startswith("node-cache-")))
          | stale_group(1) | .id),
        (map(select(.key | startswith("morphe-patches-")))
          | group_by(.key | sub("-v[0-9].*$"; ""))
          | map(stale_group(1))
          | .[].id),
        (map(select(.key | startswith("codeql-trap-")))
          | stale_group($keepCodeql) | .id)
      ]
      | unique
      | .[]
    ')"

if [ -z "$ids" ]; then
  log "No stale caches to delete."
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
