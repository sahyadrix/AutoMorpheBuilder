#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# pre_download_apks.sh
# Download required apps in parallel into tools/apks/<package-id>/.
#
# Reuses supported-versions.json from the compatibility probe (pins stay exact).
# Download failures are logged as warnings here; the downstream build matrix
# retries and validates the final APK. SKIP_LIST omits apps with complete
# matching releases, and compat-failed.json omits dropped apps.
#
# Each downloader is bounded by PRE_DOWNLOAD_TIMEOUT_SECONDS (default 180s)
# so a single hung source cannot stall check-versions.
# ---------------------------------------------------------------------------

set -Eeuo pipefail

# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"
# shellcheck source=lib/json.sh
. "$(dirname "$0")/lib/json.sh"
# shellcheck source=lib/config.sh
. "$(dirname "$0")/lib/config.sh"

# ---------------------------------------------------------------------------
# 1. Configuration & Setup
# ---------------------------------------------------------------------------

TOOLS_DIR="${TOOLS_DIR:-./tools}"
APK_DIR="${APK_DIR:-${TOOLS_DIR}/apks}"
RESULTS_DIR="${RESULTS_DIR:-${RUNNER_TEMP:-/tmp}/download_results}"
_default_repo_versions='{}'
REPO_VERSIONS="${REPO_VERSIONS:-$_default_repo_versions}"
SKIP_LIST="${SKIP_LIST:-[]}"

# Fail fast on hung downloads while giving normal APKs room to finish fallback.
PRE_DOWNLOAD_TIMEOUT_SECONDS="${PRE_DOWNLOAD_TIMEOUT_SECONDS:-120}"

# Hybrid scaling cap: pre-download at most Wave 1 (`min(N, PRE_DOWNLOAD_MAX_APPS)`).
# Apps beyond this cap download in their own build runners with individual IPs.
PRE_DOWNLOAD_MAX_APPS="${PRE_DOWNLOAD_MAX_APPS:-18}"

# Bounded worker pool inside check-versions to avoid single-IP 429 bursts and CPU thrash.
PRE_DOWNLOAD_CONCURRENCY="${PRE_DOWNLOAD_CONCURRENCY:-8}"

if ! [[ "$PRE_DOWNLOAD_MAX_APPS" =~ ^[1-9][0-9]*$ ]]; then
  log_error "PRE_DOWNLOAD_MAX_APPS must be a positive integer (got: $PRE_DOWNLOAD_MAX_APPS)."
  exit 1
fi
if ! [[ "$PRE_DOWNLOAD_CONCURRENCY" =~ ^[1-9][0-9]*$ ]]; then
  log_error "PRE_DOWNLOAD_CONCURRENCY must be a positive integer (got: $PRE_DOWNLOAD_CONCURRENCY)."
  exit 1
fi

mkdir -p "$APK_DIR" "$RESULTS_DIR"

# All child downloaders share one job-local APKMirror origin pacing gate.
APKMIRROR_PACING_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/amb-apkmirror.XXXXXX")"
export APKMIRROR_PACING_DIR
trap 'rm -rf -- "$APKMIRROR_PACING_DIR"' EXIT

# Clean any prior results so stale entries from previous runs never merge in.
rm -f "$RESULTS_DIR"/*.txt "$RESULTS_DIR"/*.failed "$RESULTS_DIR"/*.skip \
  "$RESULTS_DIR/downloaded.txt" "$RESULTS_DIR/skip-sources.json" 2>/dev/null || true

# ---------------------------------------------------------------------------
# 2. Version Resolution
# ---------------------------------------------------------------------------

resolve_version_for() {
  local pkg="$1"
  local pin slug repo generated_versions

  if uses_verified_targets "$pkg"; then
    jq -er --arg pkg "$pkg" '.[$pkg][0] | strings | select(length > 0)' "$TOOLS_DIR/supported-versions.json"
    return $?
  fi

  slug="$(node "$(dirname "$0")/../build-plan.js" | jq -r --arg pkg "$pkg" '.[] | select(.appId == $pkg) | .patchSlug')"
  repo="$(app_config "$pkg" '.repo')"
  pin="$(pinned_version "$pkg")"

  if [ -f "$TOOLS_DIR/${slug}.metadata.json" ] && jq -e '.generated == true' "$TOOLS_DIR/${slug}.metadata.json" >/dev/null; then
    generated_versions="$(APP_ID="$pkg" PATCH_REPO="$repo" PATCH_SLUG="$slug" PINNED_VERSION="$pin" \
      node "$(dirname "$0")/../patch-metadata-runtime.js" versions)" || return 1
    printf '%s\n' "$generated_versions" | head -n1
    return 0
  fi

  if [ -n "$pin" ] && [ "$pin" != "null" ]; then
    log "  [$pkg] using pinned version $pin"
    printf '%s' "$pin"
    return 0
  fi

  local resolved
  resolved="$(jq -r --arg pkg "$pkg" '.[$pkg][0] // empty' "$TOOLS_DIR/supported-versions.json" 2>/dev/null || true)"
  if [ -n "$resolved" ]; then
    printf '%s' "$resolved"
    return 0
  fi

  # Fall back to resolving versions directly from the patch repo's .mpp file.
  local mpp
  mpp="$TOOLS_DIR/${slug}.mpp"
  if [ ! -f "$mpp" ] || [ ! -f "$TOOLS_DIR/morphe-desktop.jar" ]; then
    log_warn "  [$pkg] no .mpp or morphe-desktop.jar; cannot resolve version"
    return 1
  fi

  local versions version
  versions="$(APP_ID="$pkg" PATCH_REPO="$repo" PATCH_SLUG="$slug" PINNED_VERSION="$pin" \
    node "$(dirname "$0")/../patch-metadata-runtime.js" versions)" || return 1
  version="$(printf '%s\n' "$versions" | head -n1)"
  if [ -z "$version" ]; then
    log_warn "  [$pkg] could not determine version"
    return 1
  fi

  printf '%s' "$version"
}

# ---------------------------------------------------------------------------
# 3. Single-App Downloader
# ---------------------------------------------------------------------------

download_for() {
  local pkg="$1"
  local version

  if ! version="$(resolve_version_for "$pkg")"; then
    echo "FAILED:no-version" > "$RESULTS_DIR/${pkg}.failed"
    return 0
  fi

  local app_apk_dir="${APK_DIR}/${pkg}"
  mkdir -p "$app_apk_dir"
  log "  [$pkg] downloading v${version}..."

  local result err stderr_log rc=0 failed_reason=download
  stderr_log="$(mktemp)"
  # Single-quoted trap ensures $stderr_log is evaluated when RETURN fires.
  trap 'rm -f "$stderr_log"' RETURN

  # Separate stderr (per-source diagnostics) from stdout (JSON result) so jq
  # can parse the outcome reliably. timeout exits 124, or 137 on SIGKILL.
  result="$(timeout --kill-after=30 "$PRE_DOWNLOAD_TIMEOUT_SECONDS" \
    node "$(dirname "$0")/../unified-downloader.js" "$pkg" "$version" "$app_apk_dir" 2>"$stderr_log")" || rc=$?

  if [ "$rc" -eq 124 ] || [ "$rc" -eq 137 ]; then
    failed_reason=timeout
    log_warn "  [$pkg] unified-downloader timed out after ${PRE_DOWNLOAD_TIMEOUT_SECONDS}s; the build job will download it again"
    result=''
    # Remove any truncated APK left behind by a killed download.
    rm -rf -- "${app_apk_dir:?}"/*
  fi

  if printf '%s' "$result" | jq -e '.success' >/dev/null 2>&1; then
    local url
    url="$(printf '%s' "$result" | jq -r '.url // empty')"
    if [ -n "$url" ] && [ "$url" != "null" ]; then
      printf '%s:%s:%s\n' "$pkg" "$version" "$url" > "$RESULTS_DIR/${pkg}.txt"
      return 0
    fi

    # Google Play (goopdl) returns a local artifact rather than a public URL.
    if printf '%s' "$result" | jq -e '.source == "goopdl" and (.file | type == "string")' >/dev/null 2>&1; then
      local artifact
      artifact="$(printf '%s' "$result" | jq -r '.file')"
      if [ -f "$artifact" ]; then
        printf '%s\n' "$pkg" > "$RESULTS_DIR/${pkg}.ok"
        return 0
      fi
    fi
  fi

  # Clean up empty or failed directory so stale folders aren't uploaded.
  rm -rf -- "${app_apk_dir:?}"

  log_warn "  [$pkg] unified-downloader failed for v${version}"
  err="$(printf '%s' "$result" | jq -r '.error // empty' 2>/dev/null || true)"
  if [ -n "$err" ] && [ "$err" != "null" ]; then
    log_warn "  [$pkg]   reason: ${err}"
  fi

  # Surface per-source diagnostic lines to pinpoint which fallback source failed.
  if [ -s "$stderr_log" ]; then
    log_warn "  [$pkg]   stderr:"
    sed 's/^/    /' "$stderr_log" \
      | grep -E '^\s+\[(apkpure-exact|apkeep-resolve|apkmirror-api-resolve|apkmirror-resolve|parallel-resolve|apkeep|apkmirror-api|apkmirror-pw|apkmirror|uptodown|apkcombo|download|min-sdk)\] ' \
      | while IFS= read -r line; do
          log_warn "  [$pkg]   ${line}"
        done
  fi

  # Record only deterministic-absence failures (never transient 403/429/timeout)
  # so downstream build jobs skip re-probing sources that confirmed they lack this version.
  local skip_list=()
  if [ -s "$stderr_log" ]; then
    if grep -qiE '^\[apkeep\] Failed: .*(version not available|does not have)' "$stderr_log"; then
      skip_list+=("apkeep")
    fi
    if grep -qiE '^\[apkmirror-api\] Failed: .*(not found|404)' "$stderr_log"; then
      skip_list+=("apkmirror-api")
    fi
    if grep -qiE '^\[uptodown\] Failed: .*(not found|404)' "$stderr_log" \
      || printf '%s' "$err" | grep -qiE '^\[uptodown\].*(not found|404)'; then
      skip_list+=("uptodown")
    fi
    if grep -qiE '^\[apkcombo\] Failed: .*(not found|404)' "$stderr_log" \
      || printf '%s' "$err" | grep -qiE '^\[apkcombo\].*(not found|404)'; then
      skip_list+=("apkcombo")
    fi
  fi
  if [ "${#skip_list[@]}" -gt 0 ]; then
    printf '%s\n' "${skip_list[@]}" | sort -u | jq -Rsc 'split("\n") | map(select(length > 0))' > "$RESULTS_DIR/${pkg}.skip"
  fi

  echo "FAILED:${failed_reason}" > "$RESULTS_DIR/${pkg}.failed"
  return 0
}

# ---------------------------------------------------------------------------
# 4. Parallel Execution
# ---------------------------------------------------------------------------

# Build a lookup map of apps to skip (up-to-date releases or compat-probe drops).
declare -A SKIPPED
if [ "$SKIP_LIST" != "[]" ] && [ -n "$SKIP_LIST" ]; then
  while IFS= read -r pkg; do
    [ -n "$pkg" ] || continue
    SKIPPED["$pkg"]=1
  done < <(jq -r '.[]' <<<"$SKIP_LIST")
fi

if [ -s "$TOOLS_DIR/compat-failed.json" ]; then
  while IFS= read -r pkg; do
    [ -n "$pkg" ] || continue
    SKIPPED["$pkg"]=1
  done < <(jq -r '.[]?' "$TOOLS_DIR/compat-failed.json")
fi

buildable=()
while IFS= read -r pkg; do
  if [ -n "${SKIPPED[$pkg]:-}" ]; then
    log "  [$pkg] in skip-list or dropped by the compat probe; not pre-downloading."
    continue
  fi
  buildable+=("$pkg")
done < <(list_app_ids)

total_buildable="${#buildable[@]}"
if [ "$total_buildable" -eq 0 ]; then
  log "All apps are in the skip-list; nothing to pre-download."
  exit 0
fi

# Dynamic hybrid cap: pre-download Wave 1 (`min(N, PRE_DOWNLOAD_MAX_APPS)`);
# any remaining apps (Wave 2+) download in their own build runners with fresh IPs.
if [ "$total_buildable" -gt "$PRE_DOWNLOAD_MAX_APPS" ]; then
  selected=("${buildable[@]:0:$PRE_DOWNLOAD_MAX_APPS}")
  deferred_count=$((total_buildable - PRE_DOWNLOAD_MAX_APPS))
  log "Hybrid mode: pre-downloading ${#selected[@]} of ${total_buildable} app(s); ${deferred_count} deferred to build runners (fresh IPs)."
else
  selected=("${buildable[@]}")
fi

concurrency="$PRE_DOWNLOAD_CONCURRENCY"
if [ "$concurrency" -gt "${#selected[@]}" ]; then
  concurrency="${#selected[@]}"
fi

log "Pre-downloading APKs for ${#selected[@]} app(s) (concurrency=${concurrency}, timeout=${PRE_DOWNLOAD_TIMEOUT_SECONDS}s)..."

pids=()
for pkg in "${selected[@]}"; do
  download_for "$pkg" &
  pids+=("$!")

  if [ "${#pids[@]}" -ge "$concurrency" ]; then
    # Wait for any one active download before spawning the next.
    wait -n || true
    alive=()
    for pid in "${pids[@]}"; do
      if kill -0 "$pid" 2>/dev/null; then
        alive+=("$pid")
      fi
    done
    pids=("${alive[@]+"${alive[@]}"}")
  fi
done

for pid in "${pids[@]+"${pids[@]}"}"; do
  wait "$pid" || true
done

# ---------------------------------------------------------------------------
# 5. Merge Results & Summary
# ---------------------------------------------------------------------------

if compgen -G "$RESULTS_DIR/*.txt" >/dev/null; then
  cat "$RESULTS_DIR"/*.txt > "$RESULTS_DIR/merged.txt" || true
  if auto_update_urls_enabled; then
    while IFS=: read -r pkg ver url; do
      [ -z "$pkg" ] && continue
      node "$(dirname "$0")/../update-download-urls.js" "$pkg" "$ver" "$url" >/dev/null || true
    done < "$RESULTS_DIR/merged.txt"
  else
    log "auto_update_urls is disabled in config.json; skipping download_urls backfill."
  fi
fi

# Record successfully downloaded app IDs (for per-app artifact uploads/inspection).
{
  if compgen -G "$RESULTS_DIR/*.txt" >/dev/null; then
    for f in "$RESULTS_DIR"/*.txt; do
      [ "$(basename "$f")" = "merged.txt" ] && continue
      basename "$f" .txt
    done
  fi
  if compgen -G "$RESULTS_DIR/*.ok" >/dev/null; then
    for f in "$RESULTS_DIR"/*.ok; do
      basename "$f" .ok
    done
  fi
} | sort -u > "$RESULTS_DIR/downloaded.txt"

# Merge deterministic-absence hints into a single compact JSON map for build jobs.
HINTS_JSON='{}'
if compgen -G "$RESULTS_DIR/*.skip" >/dev/null; then
  tmp_hints='{}'
  for f in "$RESULTS_DIR"/*.skip; do
    pkg="$(basename "$f" .skip)"
    tmp_hints="$(jq -c --arg pkg "$pkg" --slurpfile list "$f" '. + {($pkg): $list[0]}' <<<"$tmp_hints")"
  done
  HINTS_JSON="$tmp_hints"
fi
printf '%s\n' "$HINTS_JSON" > "$RESULTS_DIR/skip-sources.json"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  printf 'pre-download-hints=%s\n' "$HINTS_JSON" >> "$GITHUB_OUTPUT"
fi

log "Pre-download complete."
if compgen -G "$RESULTS_DIR/*.failed" >/dev/null; then
  log_warn "Some apps failed to pre-download:"
  for f in "$RESULTS_DIR"/*.failed; do
    log_warn "  $(basename "$f" .failed): $(cat "$f")"
  done
fi
