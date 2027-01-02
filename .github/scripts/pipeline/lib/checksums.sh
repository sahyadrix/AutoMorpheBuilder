#!/usr/bin/env bash
#
# scripts/lib/checksums.sh — SHA-256 manifest lookup helpers.
#
# Sourced, not executed. Centralises the parsing of
# `checksums/tools.sha256` so the install / fetch scripts can consult
# a single source of truth for expected digests.
#
# Manifest format (see `docs/checksums.md`):
#
#   # comment
#   <sha256>  <artifact-name>  # optional human note
#
# Lines starting with `#` and blank lines are ignored. SHA column must
# match `^[0-9a-fA-F]{64}$` for the entry to be considered "pinned" —
# anything else (TODO placeholders, blank entries, malformed rows) is
# treated as "no verification requested, fall back to the existing
# tag-based check".
#
# Public API:
#   tools_sha_lookup <artifact-name>
#     Prints the expected SHA-256 for <artifact-name>, or empty string
#     when the manifest is missing, the artifact is not present, or
#     the entry is a TODO placeholder. Never errors — callers should
#     branch on the empty string to decide whether to skip SHA
#     verification.
#   tools_sha_pinned <artifact-name>
#     Returns 0 when tools_sha_lookup returns a non-empty SHA, 1
#     otherwise. Convenience for `if tools_sha_pinned foo; then ...`.
#   tools_sha_pinned_version <artifact-name>
#     Prints the version annotation (e.g. `v1.15.1`) from the pin row
#     for <artifact-name>, preserving any leading `v`, or empty when
#     the manifest is missing, the artifact is not present, or the
#     row carries no parseable `# vX.Y.Z` comment. Callers use this
#     to distinguish a stale pin from a true tamper signal: when the
#     pinned version disagrees with the running CLI_TAG, the SHA
#     mismatch is a CLI bump (refresh and continue); when it agrees,
#     the SHA mismatch is a republish attack (fail closed).

# shellcheck source=./common.sh
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"

CHECKSUMS_FILE="${CHECKSUMS_FILE:-./checksums/tools.sha256}"

# tools_sha_lookup <artifact-name>
#   Reads CHECKSUMS_FILE and returns the expected SHA-256 for the
#   given artifact name (matches the second whitespace-separated
#   column of the manifest). Returns '' if absent, TODO, or file
#   missing. Never errors.
tools_sha_lookup() {
  local artifact="$1"
  [ -f "$CHECKSUMS_FILE" ] || { printf ''; return 0; }
  awk -v want="$artifact" '
    /^[[:space:]]*#/ || /^[[:space:]]*$/ { next }
    {
      sha = $1
      name = $2
      sub(/[[:space:]]*#.*$/, "", name)  # strip inline comment + trailing ws
      gsub(/[[:space:]]+$/, "", name)
      if (name != want) next
      if (sha ~ /^[0-9a-fA-F]{64}$/) {
        print sha
        found = 1
        exit
      }
      # Non-empty second column but no valid SHA → TODO placeholder;
      # return empty so callers can fall back.
      exit
    }
    END {
      if (!found) exit 0
    }
  ' "$CHECKSUMS_FILE"
}

# tools_sha_pinned <artifact-name>
#   Returns 0 when tools_sha_lookup yields a valid SHA, 1 otherwise.
#   Use as a guard: `if tools_sha_pinned morphe-desktop.jar; then ...`.
tools_sha_pinned() {
  local sha
  sha="$(tools_sha_lookup "$1")"
  [ -n "$sha" ]
}

# tools_sha_pinned_version <artifact-name>
#   Reads CHECKSUMS_FILE and returns the version annotation embedded
#   in the pin row for <artifact-name> — the first token after the
#   trailing `#` comment, when it matches `v?[0-9]+(\.[0-9]+)+...`.
#   For a row like:
#       <sha>  morphe-desktop.jar  # v1.15.1  (verified via ...)
#   this prints `v1.15.1` (leading `v` preserved). Returns '' when the
#   manifest is missing, the artifact is not present, the row's SHA is
#   not a real hex digest (so the row is treated as a TODO), or the
#   comment carries no parseable version. Callers should branch on the
#   empty string — an unparseable version is treated as "indistinguish-
#   able from tamper" so callers fail closed when in doubt.
tools_sha_pinned_version() {
  local artifact="$1"
  [ -f "$CHECKSUMS_FILE" ] || { printf ''; return 0; }
  # Match rows that look like a real pin (64-hex SHA + artifact name +
  # `# v...` comment) and capture the first whitespace-delimited token
  # after the `#`. `[[:space:]]+` collapses any run of spaces between
  # the SHA, the name, and the `#`. The regex is anchored to start-of-
  # line so leading `#` comment lines and blank rows are skipped.
  local row_ver
  row_ver="$(
    grep -E "^[[:space:]]*[0-9a-fA-F]{64}[[:space:]]+${artifact}[[:space:]]+#" \
      "$CHECKSUMS_FILE" 2>/dev/null \
      | head -n1 \
      | sed -nE 's/^[[:space:]]*[0-9a-fA-F]{64}[[:space:]]+[^[:space:]]+[[:space:]]+#[[:space:]]*([vV]?[0-9]+(\.[0-9]+)+([._-][0-9A-Za-z]+)*).*/\1/p' \
      || true
  )"
  printf '%s' "$row_ver"
}

# ---------------------------------------------------------------------------
# fetch_and_verify_cli_jar <cli_repo> <cli_tag> <tools_dir> [warn_if_missing]
#
# Shared downloader and verifier for morphe-desktop.jar (used by both
# download_morphe_tools.sh and fetch_morphe_tools.sh).
# Always deletes any stale jar first, downloads fresh from GitHub Releases,
# checks MANIFEST.MF Implementation-Version, verifies SHA-256 against the
# GitHub release API digest (falling back to checksums/tools.sha256), and
# flags same-tag pin drift as a hard failure.
# ---------------------------------------------------------------------------
fetch_and_verify_cli_jar() {
  local cli_repo="$1" cli_tag="$2" tools_dir="$3" warn_if_missing="${4:-false}"
  local cli_asset_name="" f actual_version expected_version
  local api_sha="" pinned_sha="" actual_sha="" pinned_version_raw="" pinned_version=""

  rm -f "$tools_dir/morphe-desktop.jar"
  # Releases <= v1.10.x shipped as morphe-cli-X.Y.Z-all.jar; accept either name.
  gh_release_download "$cli_repo" "$cli_tag" "morphe-desktop-*-all.jar" "$tools_dir" >/dev/null || true

  for f in "$tools_dir"/morphe-desktop-*-all.jar "$tools_dir"/morphe-cli-*-all.jar; do
    [ -f "$f" ] || continue
    cli_asset_name="$(basename "$f")"
    if [ "$f" != "$tools_dir/morphe-desktop.jar" ]; then
      mv "$f" "$tools_dir/morphe-desktop.jar"
      log "  moved $(basename "$f") -> morphe-desktop.jar"
    fi
    break
  done

  if [ ! -f "$tools_dir/morphe-desktop.jar" ]; then
    if [ "$warn_if_missing" = "true" ]; then
      log_warn "morphe-desktop.jar not found; downstream APK version resolution will be skipped."
    fi
    return 0
  fi

  # Strip trailing CRLF from upstream MANIFEST.MF before version comparison.
  actual_version="$(unzip -p "$tools_dir/morphe-desktop.jar" META-INF/MANIFEST.MF 2>/dev/null \
    | grep '^Implementation-Version:' | sed 's/^Implementation-Version:[[:space:]]*//' \
    | head -n1 | tr -d '\r' || true)"
  expected_version="${cli_tag#v}"
  if [ -n "$actual_version" ] && [ "$actual_version" != "$expected_version" ]; then
    log_warn "morphe-desktop.jar version mismatch: expected ${expected_version}, got ${actual_version}."
  elif [ -n "$actual_version" ]; then
    log "morphe-desktop.jar version confirmed: ${actual_version}"
  fi

  # SHA-256 verification: API digest is primary; local manifest pin is tamper tripwire.
  if [ -n "$cli_asset_name" ]; then
    api_sha="$(gh_asset_sha256 "$cli_repo" "$cli_tag" "$cli_asset_name" || true)"
  fi
  if tools_sha_pinned "morphe-desktop.jar"; then
    pinned_sha="$(tools_sha_lookup "morphe-desktop.jar")"
  fi
  actual_sha="$(sha256sum "$tools_dir/morphe-desktop.jar" | awk '{print $1}')"

  if [ -n "$api_sha" ]; then
    if [ "$actual_sha" != "$api_sha" ]; then
      log_error "morphe-desktop.jar SHA-256 mismatch against upstream API digest. expected (from ${cli_repo}@${cli_tag}): ${api_sha}, got: ${actual_sha}."
      return 1
    fi
    log "morphe-desktop.jar SHA-256 verified against upstream API digest (${api_sha})"

    if [ -n "$pinned_sha" ] && [ "$pinned_sha" != "$api_sha" ]; then
      pinned_version_raw="$(tools_sha_pinned_version "morphe-desktop.jar" || true)"
      pinned_version="${pinned_version_raw#v}"
      if [ -n "$pinned_version_raw" ] && [ -n "$pinned_version" ] \
          && [ "$pinned_version" != "$expected_version" ]; then
        log "morphe-desktop.jar pin in checksums/tools.sha256 is for ${pinned_version_raw} but downloading v${expected_version}; treating as a CLI version bump (not a tamper signal). TODO(refresh-pin-morphe-desktop): update checksums/tools.sha256 to pin ${cli_asset_name} = ${api_sha}  # v${expected_version} so the next run can detect republish attacks."
      else
        log_error "morphe-desktop.jar pin in checksums/tools.sha256 disagrees with upstream API digest for ${cli_tag}. pinned: ${pinned_sha}, API: ${api_sha}. This means the asset was republished under ${cli_tag}; either refresh the pin or stop the workflow to investigate."
        return 1
      fi
    fi
    if [ -z "$pinned_sha" ]; then
      log "TODO(refresh-pin-morphe-desktop): API has no local pin to compare; update checksums/tools.sha256 to pin ${cli_asset_name} = ${api_sha} before the next CLI bump so subsequent runs can detect republish attacks."
    fi
    return 0
  fi

  if [ -n "$pinned_sha" ]; then
    if [ "$actual_sha" != "$pinned_sha" ]; then
      log_error "morphe-desktop.jar SHA-256 mismatch: expected ${pinned_sha}, got ${actual_sha}."
      return 1
    fi
    log "morphe-desktop.jar SHA-256 verified (manifest pin; no upstream digest available)"
  else
    log "morphe-desktop.jar SHA-256 not verified (no upstream digest, no manifest pin)"
  fi
}
