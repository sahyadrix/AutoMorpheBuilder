#!/usr/bin/env bash
# Download a fresh CLI and one patches archive per distinct repository/tag.
# Archives use tag-derived identities and must match the release API SHA-256
# before the compatibility probe or release filter can invoke them.

set -Eeuo pipefail

. "$(dirname "$0")/lib/common.sh"
. "$(dirname "$0")/lib/json.sh"
. "$(dirname "$0")/lib/config.sh"
. "$(dirname "$0")/lib/github.sh"
. "$(dirname "$0")/lib/checksums.sh"

TOOLS_DIR="${TOOLS_DIR:-./tools}"
REPO_VERSIONS="${REPO_VERSIONS:-}"
CLI_REPO="${CLI_REPO:-}"
CLI_TAG="${CLI_TAG:-}"

if [ -z "$CLI_REPO" ] || [ -z "$CLI_TAG" ]; then
  log_error "CLI_REPO and CLI_TAG must be set in the environment."
  exit 1
fi
if [ -z "$REPO_VERSIONS" ]; then
  log_error "REPO_VERSIONS must be set (JSON object of {repo:tag})."
  exit 1
fi

mkdir -p "$TOOLS_DIR"

# --- CLI jar --------------------------------------------------------------
# Always re-download fresh (never trust actions/cache for morphe-desktop.jar).
log "Downloading morphe-desktop ${CLI_TAG} (forced, not cached)..."
fetch_and_verify_cli_jar "$CLI_REPO" "$CLI_TAG" "$TOOLS_DIR" "true"

# --- patches .mpp files ---------------------------------------------------

while IFS='|' read -r repo tag slug; do
  mpp_dest="$TOOLS_DIR/${slug}.mpp"
  scratch="$(mktemp -d "${RUNNER_TEMP:-/tmp}/patches.XXXXXX")"
  # Non-GitHub sources: patch-source-runtime.js resolves the bundle URL and the
  # forge's own per-file SHA-256, which is verified here exactly as the GitHub
  # release-API digest is. No digest means no build.
  if [ "$(node "$(dirname "$0")/../patch-source-runtime.js" host "$repo")" != "github" ]; then
    bundle="$(node "$(dirname "$0")/../patch-source-runtime.js" mpp "$repo" "$tag")" || {
      log_error "Could not resolve a verifiable patches bundle for ${repo}@${tag}"
      exit 1
    }
    asset_name="$(printf '%s' "$bundle" | cut -f1)"
    asset_url="$(printf '%s' "$bundle" | cut -f2)"
    expected_sha="$(printf '%s' "$bundle" | cut -f3)"
    if [ -z "$asset_name" ] || [ -z "$asset_url" ] || [ -z "$expected_sha" ]; then
      log_error "Incomplete patches bundle metadata for ${repo}@${tag}"
      exit 1
    fi
    if ! with_retry 3 5 curl -fsSL --proto '=https' --tlsv1.2 \
        -o "$scratch/$asset_name" -- "$asset_url"; then
      log_error "Failed to download patches bundle for ${repo}@${tag}"
      exit 1
    fi
    actual_sha="$(sha256sum "$scratch/$asset_name" | awk '{print $1}')"
    if [ "$actual_sha" != "$expected_sha" ]; then
      log_error "Patches SHA-256 verification failed for ${repo}@${tag}: expected ${expected_sha}, got ${actual_sha}"
      exit 1
    fi
    log "${asset_name} SHA-256 verified against ${repo}'s published digest (${actual_sha})"
    mv "$scratch/$asset_name" "$mpp_dest"
    rm -rf "$scratch"
    continue
  fi
  gh_release_download "$repo" "$tag" 'patches-*.mpp' "$scratch" >/dev/null
  assets=("$scratch"/*.mpp)
  if [ "${#assets[@]}" -ne 1 ] || [ ! -f "${assets[0]}" ]; then
    log_error "Expected one patches archive for ${repo}@${tag}"
    exit 1
  fi
  asset_name="$(basename "${assets[0]}")"
  api_sha="$(gh_asset_sha256 "$repo" "$tag" "$asset_name")"
  actual_sha="$(sha256sum "${assets[0]}" | awk '{print $1}')"
  if [ -z "$api_sha" ] || [ "$actual_sha" != "$api_sha" ]; then
    log_error "Patches SHA-256 verification failed for ${repo}@${tag}"
    exit 1
  fi
  mv "${assets[0]}" "$mpp_dest"
  rm -rf "$scratch"
done < <(node "$(dirname "$0")/../build-plan.js" | jq -r 'unique_by(.patchSlug)[] | "\(.patchRepo)|\(.patchTag)|\(.patchSlug)"')
