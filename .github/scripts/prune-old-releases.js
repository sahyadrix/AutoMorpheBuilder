#!/usr/bin/env node
'use strict';

/**
 * @file prune-old-releases.js
 * @description
 * Prunes GitHub Releases after a successful build so each app retains only the
 * N most recently built releases (default `KEEP_COUNT=2`). Older releases and
 * their underlying git tags are deleted via `gh release delete --cleanup-tag`.
 *
 * Tag format (matches `create_release.sh`):
 *   <name>-v<apk>-<patches>
 *   e.g. youtube-v20.44.38-v1.24.0-dev.8
 *
 * Matching strategy:
 *   For each app in `config.json` `patch_repos`, match tags against:
 *     ^<escaped-name>-v[0-9]
 *   The trailing `-v[0-9]` prevents `youtube` from matching `youtube-music-...`.
 *
 * Selection rule:
 *   Sort matching releases by `lastBuilt()` newest-first (`build-inputs.json`
 *   upload time, else newest asset, else `publishedAt`), breaking ties on
 *   `tagName` descending for determinism. Keep the first `KEEP_COUNT` and
 *   delete the remainder oldest-first.
 *
 * Environment:
 *   CONFIG_FILE      optional  default `./config.json`
 *   KEEP_COUNT       optional  default `2`; non-negative integer
 *   DELETE_PACING_MS optional  default `500`; delay (ms) between deletions
 *   GH_TOKEN         required  the workflow's `GITHUB_TOKEN`
 */

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** @constant {string} Path to config.json. */
const CONFIG_FILE = process.env.CONFIG_FILE || './config.json';

/** @constant {string} Raw KEEP_COUNT environment value. */
const RAW_KEEP_COUNT = process.env.KEEP_COUNT || '2';

/** @constant {number} Delay (ms) between consecutive `gh release delete` calls. */
const DELETE_PACING_MS = Math.max(0, parseInt(process.env.DELETE_PACING_MS || '500', 10) || 0);

/** @constant {string} GitHub token for `gh` CLI authentication. */
const GH_TOKEN = process.env.GH_TOKEN || '';

// ---------------------------------------------------------------------------
// Selection Helpers (Pure)
// ---------------------------------------------------------------------------

/**
 * Determine when a release was last built as an RFC3339 string (`''` if unknown).
 *
 * A rebuild of the same version replaces assets in place while keeping the
 * original `publishedAt`. `build-inputs.json` is uploaded last, so it reflects
 * the most recent completed build. Drafts (no `publishedAt`) sort oldest.
 *
 * @param {object} release
 * @returns {string}
 */
function lastBuilt(release) {
  const published = release.publishedAt || '';
  if (!published) return '';
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const inputs = assets.find((a) => a && a.name === 'build-inputs.json' && a.updatedAt);
  const times = inputs ? [inputs.updatedAt] : assets.map((a) => (a && a.updatedAt) || '');
  return [published, ...times].reduce((max, t) => (t > max ? t : max), '');
}

/**
 * Select which release tags to delete for a single app (oldest-first).
 *
 * @param {Array<{tagName: string, publishedAt?: string, assets?: Array<{name: string, updatedAt?: string}>}>} releases
 * @param {string} appName Short app name from `config.json` `patch_repos[*].name`.
 * @param {number} keepCount Number of newest releases to retain.
 * @returns {string[]} Tag names to delete, ordered oldest-first.
 */
function selectTagsToDelete(releases, appName, keepCount) {
  // Escape regex metacharacters so app names containing `.`, `+`, etc. match literally.
  const escaped = String(appName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Match `-v<digit>` and Poweramp-style `-vbuild-<digit>` tags without matching longer app slugs.
  const prefix = new RegExp(`^${escaped}-v(?:[0-9]|build-[0-9])`);

  const matches = releases
    .filter((r) => typeof r.tagName === 'string' && prefix.test(r.tagName))
    // RFC3339 lexicographic order matches chronological order; break ties on tagName descending.
    .sort((a, b) => {
      const ta = lastBuilt(a);
      const tb = lastBuilt(b);
      if (ta !== tb) return tb.localeCompare(ta);
      return b.tagName.localeCompare(a.tagName);
    });

  if (matches.length <= keepCount) return [];
  return matches.slice(keepCount).map((r) => r.tagName).reverse();
}

// ---------------------------------------------------------------------------
// GitHub API Operations
// ---------------------------------------------------------------------------

/**
 * Fetch every release in the repository with its publish time and asset upload
 * times (`gh release list` omits asset timestamps). Paginates automatically.
 *
 * @returns {Array<object>}
 */
function listReleases() {
  const out = execFileSync(
    'gh',
    [
      'api', '--paginate', 'repos/{owner}/{repo}/releases?per_page=100',
      '--jq',
      '.[] | {tagName: .tag_name, publishedAt: .published_at, assets: [.assets[]? | {name, updatedAt: .updated_at}]} | tojson',
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );

  try {
    return out
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line));
  } catch (e) {
    throw new Error(`Failed to parse the release list from gh api: ${e.message}`, { cause: e });
  }
}

/**
 * Delete a single GitHub Release and its underlying git tag.
 *
 * @param {string} tag
 */
function deleteRelease(tag) {
  execFileSync(
    'gh',
    ['release', 'delete', tag, '--cleanup-tag', '--yes'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

/**
 * Synchronous sleep helper for pacing consecutive `gh release delete` calls.
 *
 * @param {number} ms
 */
function sleepSync(ms) {
  if (ms <= 0) return;
  const buf = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(buf, 0, 0, ms);
}

// ---------------------------------------------------------------------------
// Main Entrypoint
// ---------------------------------------------------------------------------

function main() {
  if (!GH_TOKEN) {
    console.error('::error::GH_TOKEN is required for GitHub API access.');
    process.exit(1);
  }

  const keepCount = parseInt(RAW_KEEP_COUNT, 10);
  if (!Number.isFinite(keepCount) || keepCount < 0) {
    console.error(`::error::KEEP_COUNT must be a non-negative integer; got ${RAW_KEEP_COUNT}`);
    process.exit(1);
  }

  let config;
  try {
    config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (e) {
    console.error(`::error::Failed to read ${CONFIG_FILE}: ${e.message}`);
    process.exit(1);
  }

  const apps = Object.entries(config.patch_repos || {});
  if (apps.length === 0) {
    console.error('::error::config.json patch_repos is empty; nothing to prune.');
    process.exit(1);
  }

  let releases;
  try {
    releases = listReleases();
  } catch (e) {
    console.error(`::error::Failed to list releases: ${e.message}`);
    process.exit(1);
  }

  let totalDeleted = 0;
  for (const [, cfg] of apps) {
    const tags = selectTagsToDelete(releases, cfg.name, keepCount);
    if (tags.length === 0) continue;

    console.log(`[${cfg.name}] pruning ${tags.length} old release(s); keeping newest ${keepCount}.`);
    for (const tag of tags) {
      if (totalDeleted > 0 && DELETE_PACING_MS > 0) {
        sleepSync(DELETE_PACING_MS);
      }

      try {
        deleteRelease(tag);
        totalDeleted += 1;
        console.log(`  ::notice::deleted ${tag}`);
      } catch (e) {
        // A missing tag (deleted concurrently or manually) should warn rather than fail the run.
        const stderr = (e.stderr || e.message || '').toString().trim();
        console.log(`  ::warning::could not delete ${tag}: ${stderr.split('\n')[0]}`);
      }
    }
  }

  if (totalDeleted === 0) {
    console.log(`::notice::No releases exceeded the keep-count of ${keepCount}; nothing pruned.`);
  } else {
    console.log(`::notice::Pruned ${totalDeleted} old release(s); kept ${keepCount} per app.`);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  lastBuilt,
  selectTagsToDelete,
  listReleases,
  deleteRelease,
  main,
};
