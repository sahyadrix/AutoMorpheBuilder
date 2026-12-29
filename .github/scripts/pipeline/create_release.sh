#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# create_release.sh
# Publish per-app signed APKs, SHA256SUMS, and build-inputs.json as GitHub
# Releases. Existing assets are replaced on rebuilds/forced builds, and the
# build-input provenance marker is restored only after all uploads succeed.
#
# Supports bounded parallel publishing via RELEASE_CONCURRENCY (default 1 for
# deterministic sequential ordering in unit tests; set to e.g. 4 in CI).
# All per-app temp files (SHA256SUMS, build-inputs.json, tag & failure markers)
# are isolated inside a job-local temp directory so parallel workers never race.
# ---------------------------------------------------------------------------

set -Eeuo pipefail

# shellcheck source=lib/common.sh
. "$(dirname "$0")/lib/common.sh"
# shellcheck source=lib/github.sh
. "$(dirname "$0")/lib/github.sh"

# ---------------------------------------------------------------------------
# 1. Configuration & Validation
# ---------------------------------------------------------------------------

APKS_DIR="${APKS_DIR:-./apks}"
CLI_VERSION="${CLI_VERSION:-}"
_default_repo_versions='{}'
REPO_VERSIONS="${REPO_VERSIONS:-$_default_repo_versions}"

# Delay (seconds) between launching consecutive app releases to reduce
# GitHub API secondary rate-limit spikes when publishing many apps.
RELEASE_PACING_SECONDS="${RELEASE_PACING_SECONDS:-1}"

# Maximum number of apps published concurrently.
# Defaults to 1 so callers/tests expecting strict sequential order keep it.
# Set RELEASE_CONCURRENCY=4 in morphe-build.yml to speed up multi-app runs.
RELEASE_CONCURRENCY="${RELEASE_CONCURRENCY:-1}"

for var in CLI_VERSION REPO_VERSIONS; do
  if [ -z "${!var}" ]; then
    log_error "Required env var $var is empty."
    exit 1
  fi
done

if ! [[ "$RELEASE_CONCURRENCY" =~ ^[1-9][0-9]*$ ]]; then
  log_error "RELEASE_CONCURRENCY must be a positive integer (got: $RELEASE_CONCURRENCY)."
  exit 1
fi

if [ ! -d "$APKS_DIR" ]; then
  log_error "APKs directory not found: $APKS_DIR"
  exit 1
fi

# ---------------------------------------------------------------------------
# 2. Group APKs by App (Sorted for Deterministic Order)
# ---------------------------------------------------------------------------

# `declare -A` iteration order is unspecified, so collect keys and sort them.
declare -A APP_APKS
for apk in "$APKS_DIR"/*.apk; do
  [ -f "$apk" ] || continue
  apk_basename="$(basename "$apk" .apk)"
  # Strip "-v<version>..." suffix (including Poweramp's "-vbuild-<num>...") to derive the app slug.
  app_name="$(printf '%s' "$apk_basename" | sed -E 's/-v([0-9]|build-[0-9]).*//')"
  APP_APKS["$app_name"]+="$apk "
done

if [ "${#APP_APKS[@]}" -eq 0 ]; then
  log_error "No APK files found in $APKS_DIR"
  exit 1
fi

mapfile -t APPS < <(printf '%s\n' "${!APP_APKS[@]}" | sort -u)
FINGERPRINTS="$(node "$(dirname "$0")/../build-fingerprint.js")"

# Per-run scratch root holding isolated temp files for each app worker.
# Cleaned up automatically when the script exits (success or failure).
WORK_ROOT="$(mktemp -d "${RUNNER_TEMP:-/tmp}/amb-release.XXXXXX")"
TAGS_DIR="$WORK_ROOT/tags"
FAILED_DIR="$WORK_ROOT/failed"
mkdir -p "$TAGS_DIR" "$FAILED_DIR"
trap 'rm -rf -- "$WORK_ROOT"' EXIT

# ---------------------------------------------------------------------------
# 3. Single-App Publisher Worker
# ---------------------------------------------------------------------------

# Publishes one app's release inside a subshell so a failure in one app never
# aborts the remaining apps. Records its tag (on success) or failure marker
# into isolated per-app files so parallel workers never overwrite each other.
publish_app() {
  local app_name="$1"
  local app_work="$WORK_ROOT/work-${app_name}"
  local app_status=0
  mkdir -p "$app_work"

  set +e
  (
    set -Eeuo pipefail

    read -r -a apk_files <<<"${APP_APKS[$app_name]}"
    first_apk="${apk_files[0]}"
    apk_basename="$(basename "$first_apk" .apk)"
    # version_str = everything after "<name>-", e.g. "v20.44.38-v1.24.0-dev.8"
    version_str="${apk_basename#"$app_name"-}"

    TAG="${app_name}-${version_str}"
    TITLE="${app_name} ${version_str}"

    # Read optional package ID metadata written during signing/patching.
    INSTALLS_AS=""
    if [ -s "${first_apk%.apk}.package" ]; then
      INSTALLS_AS="$(head -n1 "${first_apk%.apk}.package" | tr -cd 'A-Za-z0-9._')"
    fi

    # Read optional link-only changelog generated for this exact APK version.
    CHANGELOG=""
    if [ -s "${first_apk%.apk}.changelog.md" ]; then
      CHANGELOG="$(<"${first_apk%.apk}.changelog.md")"
    fi

    # Compose release body without duplicate title or redundant summary blocks.
    RELEASE_NOTES="$(printf '%s\n\n' \
      "**CLI version:** ${CLI_VERSION}" \
      "**Base + patches:** ${version_str}" \
      ${INSTALLS_AS:+"**Installs as:** \`${INSTALLS_AS}\`"} \
      ${CHANGELOG:+"$CHANGELOG"} \
    )"

    # Look up the build-input fingerprint used to skip unchanged future rebuilds.
    digest="$(jq -r --arg name "$app_name" '.[$name] // empty' <<<"$FINGERPRINTS")"
    [ -n "$digest" ] || { log_error "No fingerprint for $app_name"; exit 1; }
    RELEASE_NOTES+=$'\n'"<!-- build-input:${digest} -->"

    # --- Step A: Create a new release or replace existing APK assets ---
    if gh release view "$TAG" >/dev/null 2>&1; then
      log "Release $TAG exists; replacing assets."
      gh release edit "$TAG" \
        --notes "Build replacement in progress; provenance will be restored after all uploads succeed."
      for apk in "${apk_files[@]}"; do
        apk_name="$(basename "$apk")"
        uploaded=false
        for try in 1 2 3 4 5; do
          if gh release upload "$TAG" "$apk" --clobber; then
            uploaded=true
            break
          fi
          log_warn "  upload attempt $try for $apk_name failed; retrying in 3s..."
          sleep 3
        done
        if [ "$uploaded" != "true" ]; then
          log_error "Failed to upload $apk_name to release $TAG after 5 attempts."
          exit 1
        fi
      done
    else
      log "Creating release $TAG..."
      gh release create "$TAG" "${apk_files[@]}" \
        --title "$TITLE" \
        --notes "Build publication in progress; provenance will be attached after all uploads succeed."
    fi

    # --- Step B: Generate, verify, and upload per-app SHA256SUMS ---
    if [ "${#apk_files[@]}" -gt 0 ]; then
      sha256_dir="$(dirname "${apk_files[0]}")"
      # Use isolated temp file in parallel mode; keep legacy path when sequential (tests check it).
      if [ "$RELEASE_CONCURRENCY" -gt 1 ]; then
        sha256_file="$app_work/SHA256SUMS"
      else
        sha256_file="$sha256_dir/SHA256SUMS"
      fi
      log "Writing per-release SHA256SUMS to $sha256_file..."
      (
        cd "$sha256_dir"
        # Use bare filenames inside SHA256SUMS because cwd is already $sha256_dir.
        sha256sum -- "${apk_files[@]#$sha256_dir/}" > "$sha256_file"
      )

      if ! ( cd "$sha256_dir" && sha256sum --check "$sha256_file" ); then
        log_error "SHA256SUMS self-test failed for $TAG"
        exit 1
      fi

      uploaded=false
      for try in 1 2 3 4 5; do
        if gh release upload "$TAG" "$sha256_file" --clobber; then
          uploaded=true
          break
        fi
        log_warn "  SHA256SUMS upload attempt $try failed; retrying in 3s..."
        sleep 3
      done
      if [ "$uploaded" != "true" ]; then
        log_error "Failed to upload SHA256SUMS to release $TAG after 5 attempts."
        exit 1
      fi
      log "  SHA256SUMS uploaded"
    fi

    # --- Step C: Upload per-app build provenance & finalize release notes ---
    # Use isolated temp file in parallel mode; keep legacy path when sequential (tests check it).
    if [ "$RELEASE_CONCURRENCY" -gt 1 ]; then
      provenance="$app_work/build-inputs.json"
    else
      provenance="$APKS_DIR/build-inputs.json"
    fi
    jq -n \
      --arg fingerprint "$digest" \
      --arg cli "$CLI_VERSION" \
      --arg tag "$TAG" \
      --arg commit "${GITHUB_SHA:-}" \
      '{fingerprint: $fingerprint, cliVersion: $cli, releaseTag: $tag}
       + (if $commit == "" then {} else {commit: $commit} end)' > "$provenance"

    with_retry 5 3 gh release upload "$TAG" "$provenance" --clobber
    gh release edit "$TAG" --title "$TITLE" --notes "$RELEASE_NOTES"

    # Record success in a per-app file; merged in sorted order after all workers finish.
    printf '%s\n' "$TAG" > "$TAGS_DIR/${app_name}.tag"
    log "::notice::Published release: ${TAG}"
  )
  app_status=$?
  set -e

  if [ "$app_status" -ne 0 ]; then
    : > "$FAILED_DIR/${app_name}.failed"
    log_error "Publishing $app_name failed; carrying on with the remaining apps."
  fi
}

# ---------------------------------------------------------------------------
# 4. Run Publishers (Sequential or Bounded Parallel Worker Pool)
# ---------------------------------------------------------------------------

log "Publishing ${#APPS[@]} app release(s) (concurrency=${RELEASE_CONCURRENCY}, pacing=${RELEASE_PACING_SECONDS}s)..."

pids=()
for idx in "${!APPS[@]}"; do
  app_name="${APPS[$idx]}"

  # Pace consecutive launches (skip sleep before the very first app).
  if [ "$idx" -gt 0 ] && [ "$RELEASE_PACING_SECONDS" -gt 0 ]; then
    sleep "$RELEASE_PACING_SECONDS"
  fi

  if [ "$RELEASE_CONCURRENCY" -le 1 ]; then
    # Sequential mode preserves strict output order (used by unit tests).
    publish_app "$app_name"
  else
    # Parallel mode: launch up to RELEASE_CONCURRENCY workers at a time.
    publish_app "$app_name" &
    pids+=("$!")

    if [ "${#pids[@]}" -ge "$RELEASE_CONCURRENCY" ]; then
      # Wait for any one running worker to finish before launching the next.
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

# Wait for all remaining background workers to finish.
for pid in "${pids[@]+"${pids[@]}"}"; do
  wait "$pid" || true
done

# ---------------------------------------------------------------------------
# 5. Merge Published Tags (Sorted) & Report Failures
# ---------------------------------------------------------------------------

if [ -n "${PUBLISHED_TAGS_FILE:-}" ]; then
  for tag_file in "$TAGS_DIR"/*.tag; do
    [ -f "$tag_file" ] || continue
    cat "$tag_file" >> "$PUBLISHED_TAGS_FILE" \
      || log_warn "Could not record published release for notifications."
  done
fi

FAILED_APPS=()
for fail_file in "$FAILED_DIR"/*.failed; do
  [ -f "$fail_file" ] || continue
  FAILED_APPS+=("$(basename "$fail_file" .failed)")
done

if [ "${#FAILED_APPS[@]}" -gt 0 ]; then
  log_error "Not published: ${FAILED_APPS[*]}. Use 'Re-run failed jobs' to try again."
  exit 1
fi
