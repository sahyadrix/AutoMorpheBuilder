#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# create_release.sh
# Publish per-app signed APKs, SHA256SUMS, and build-inputs.json as GitHub
# Releases. Existing assets are replaced on rebuilds/forced builds, and the
# build-input provenance marker is restored only after all uploads succeed.
# ---------------------------------------------------------------------------

set -Eeuo pipefail

. "$(dirname "$0")/lib/common.sh"
. "$(dirname "$0")/lib/github.sh"

# ---------------------------------------------------------------------------
# Configuration & Validation
# ---------------------------------------------------------------------------

APKS_DIR="${APKS_DIR:-./apks}"
CLI_VERSION="${CLI_VERSION:-}"
_default_repo_versions='{}'
REPO_VERSIONS="${REPO_VERSIONS:-$_default_repo_versions}"

# Delay (seconds) between consecutive app releases to avoid GitHub API
# secondary rate limits when publishing 50-100 apps in one run.
RELEASE_PACING_SECONDS="${RELEASE_PACING_SECONDS:-1}"

for var in CLI_VERSION REPO_VERSIONS; do
  if [ -z "${!var}" ]; then
    log_error "Required env var $var is empty."
    exit 1
  fi
done

if [ ! -d "$APKS_DIR" ]; then
  log_error "APKs directory not found: $APKS_DIR"
  exit 1
fi

# ---------------------------------------------------------------------------
# Group APKs by App (Sorted for Deterministic Order)
# ---------------------------------------------------------------------------

# `declare -A` iteration order is unspecified, so collect keys and sort them.
declare -A APP_APKS
for apk in "$APKS_DIR"/*.apk; do
  [ -f "$apk" ] || continue
  apk_basename="$(basename "$apk" .apk)"
  app_name="$(printf '%s' "$apk_basename" | sed -E 's/-v[0-9].*//')"
  APP_APKS["$app_name"]+="$apk "
done

if [ "${#APP_APKS[@]}" -eq 0 ]; then
  log_error "No APK files found in $APKS_DIR"
  exit 1
fi

mapfile -t APPS < <(printf '%s\n' "${!APP_APKS[@]}" | sort -u)
FINGERPRINTS="$(node "$(dirname "$0")/../build-fingerprint.js")"

# ---------------------------------------------------------------------------
# Publish Each App's Release
# ---------------------------------------------------------------------------

# Each app publishes in its own subshell so a single upload failure does not
# block the remaining apps. The script still exits non-zero at the end.
FAILED_APPS=()
for idx in "${!APPS[@]}"; do
  app_name="${APPS[$idx]}"

  # Pace consecutive releases (skip sleep before the very first app).
  if [ "$idx" -gt 0 ] && [ "$RELEASE_PACING_SECONDS" -gt 0 ]; then
    sleep "$RELEASE_PACING_SECONDS"
  fi

  set +e
  (
    set -e
    read -r -a apk_files <<<"${APP_APKS[$app_name]}"
    first_apk="${apk_files[0]}"
    apk_basename="$(basename "$first_apk" .apk)"
    # version_str = everything after "<name>-", e.g. "v20.44.38-v1.24.0-dev.8"
    version_str="${apk_basename#"$app_name"-}"

    TAG="${app_name}-${version_str}"
    TITLE="${app_name} ${version_str}"

    INSTALLS_AS=""
    if [ -s "${first_apk%.apk}.package" ]; then
      INSTALLS_AS="$(head -n1 "${first_apk%.apk}.package" | tr -cd 'A-Za-z0-9._')"
    fi

    CHANGELOG=""
    if [ -s "${first_apk%.apk}.changelog.md" ]; then
      CHANGELOG="$(<"${first_apk%.apk}.changelog.md")"
    fi

    RELEASE_NOTES="$(printf '%s\n\n' \
      "**CLI version:** ${CLI_VERSION}" \
      "**Base + patches:** ${version_str}" \
      ${INSTALLS_AS:+"**Installs as:** \`${INSTALLS_AS}\`"} \
      ${CHANGELOG:+"$CHANGELOG"} \
    )"

    digest="$(jq -r --arg name "$app_name" '.[$name] // empty' <<<"$FINGERPRINTS")"
    [ -n "$digest" ] || { log_error "No fingerprint for $app_name"; exit 1; }
    RELEASE_NOTES+=$'\n'"<!-- build-input:${digest} -->"

    # --- create or replace release assets ---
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

    # --- generate, self-test, and upload SHA256SUMS ---
    if [ "${#apk_files[@]}" -gt 0 ]; then
      sha256_dir="$(dirname "${apk_files[0]}")"
      log "Writing per-release SHA256SUMS to $sha256_dir/SHA256SUMS..."
      (
        cd "$sha256_dir"
        # Use bare filename because cwd is already $sha256_dir.
        sha256sum -- "${apk_files[@]#$sha256_dir/}" > SHA256SUMS
      )

      if ! ( cd "$sha256_dir" && sha256sum --check SHA256SUMS ); then
        log_error "SHA256SUMS self-test failed for $TAG"
        exit 1
      fi

      uploaded=false
      for try in 1 2 3 4 5; do
        if gh release upload "$TAG" "$sha256_dir/SHA256SUMS" --clobber; then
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

    # --- upload build provenance & finalize release notes ---
    provenance="$APKS_DIR/build-inputs.json"
    jq -n \
      --arg fingerprint "$digest" \
      --arg cli "$CLI_VERSION" \
      --arg tag "$TAG" \
      --arg commit "${GITHUB_SHA:-}" \
      '{fingerprint: $fingerprint, cliVersion: $cli, releaseTag: $tag}
       + (if $commit == "" then {} else {commit: $commit} end)' > "$provenance"

    with_retry 5 3 gh release upload "$TAG" "$provenance" --clobber
    gh release edit "$TAG" --title "$TITLE" --notes "$RELEASE_NOTES"

    if [ -n "${PUBLISHED_TAGS_FILE:-}" ]; then
      printf '%s\n' "$TAG" >> "$PUBLISHED_TAGS_FILE" \
        || log_warn "Could not record published release for notifications."
    fi
    log "::notice::Published release: ${TAG}"
  )
  app_status=$?
  set -e

  if [ "$app_status" -ne 0 ]; then
    FAILED_APPS+=("$app_name")
    log_error "Publishing $app_name failed; carrying on with the remaining apps."
  fi
done

# ---------------------------------------------------------------------------
# Final Status
# ---------------------------------------------------------------------------

if [ "${#FAILED_APPS[@]}" -gt 0 ]; then
  log_error "Not published: ${FAILED_APPS[*]}. Use 'Re-run failed jobs' to try again."
  exit 1
fi
