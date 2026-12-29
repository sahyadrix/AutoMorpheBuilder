'use strict';

/**
 * patch-changelog.js — emit link-only upstream patch changelog entries.
 *
 * Fork customization: instead of copying full upstream release notes into
 * every release body, prints only a `### Patch changelog` section containing
 * direct Markdown links to the primary patch release tag and any resolved
 * `EXTRA_PATCH_TAGS` release tags.
 *
 * Supported hosts: GitHub, GitLab, and Codeberg (via `parsePatchSource`).
 *
 * Expected environment variables:
 *   - `PATCH_REPO`: primary patch repository slug (e.g. `owner/patches`).
 *   - `PATCH_TAG`: resolved release tag for `PATCH_REPO` (e.g. `v1.2.3`).
 *   - `EXTRA_PATCH_TAGS`: optional JSON object mapping `{ repo: tag }`.
 */

/* ------------------------------------------------------------------ */
/* Imports                                                             */
/* ------------------------------------------------------------------ */

const { parsePatchSource } = require('./patch-source');

/* ------------------------------------------------------------------ */
/* Formatting and URL helpers                                          */
/* ------------------------------------------------------------------ */

/**
 * Escape Markdown/HTML characters in dynamic text so repo slugs and tags
 * render safely as plain link labels without breaking layout or creating mentions.
 */
function plainMarkdown(text) {
  return text
    // Strip existing Markdown links to just their visible label text.
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // Remove bold markers and inline code backticks.
    .replace(/\*\*|`/g, '')
    // Escape HTML-significant characters first.
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    // Escape Markdown formatting characters BEFORE encoding `@` as `&#64;`,
    // otherwise the `#` inside `&#64;` gets double-escaped into `&\#64;`.
    .replace(/[\\*_[\]~#]/g, '\\$&')
    // Encode `@` last to prevent unintended @mentions.
    .replace(/@/g, '&#64;');
}

/**
 * Build the upstream release page URL for a given patch repo and tag.
 * GitLab uses `/-/releases/<tag>`; GitHub and Codeberg use `/releases/tag/<tag>`.
 */
function releaseUrl(repo, tag) {
  const source = parsePatchSource(repo);
  const encoded = encodeURIComponent(tag);

  if (source.host === 'gitlab') {
    return `https://gitlab.com/${source.projectPath}/-/releases/${encoded}`;
  }

  const host = source.host === 'codeberg' ? 'codeberg.org' : 'github.com';
  return `https://${host}/${source.projectPath}/releases/tag/${encoded}`;
}

/* ------------------------------------------------------------------ */
/* Changelog builder                                                   */
/* ------------------------------------------------------------------ */

/**
 * Build the Markdown `### Patch changelog` block from environment variables.
 * Lists the primary repo/tag first, followed by any extra repos (skipping
 * duplicates of `PATCH_REPO`).
 */
async function buildChangelog(env = process.env) {
  const { PATCH_REPO, PATCH_TAG, EXTRA_PATCH_TAGS } = env;
  if (!PATCH_REPO || !PATCH_TAG) {
    throw new Error('Missing patch repo or patch tag');
  }

  // Parse optional extra patch tags and exclude the primary repo to avoid duplicate links.
  const extras = Object.entries(JSON.parse(EXTRA_PATCH_TAGS || '{}') || {})
    .filter(([repo]) => repo !== PATCH_REPO);

  const sources = [[PATCH_REPO, PATCH_TAG], ...extras];

  // Format each `[repo tag](releaseUrl)` entry as a Markdown bullet item.
  const links = sources.map(
    ([repo, tag]) => `- [${plainMarkdown(repo)} ${plainMarkdown(tag)}](${releaseUrl(repo, tag)})`,
  );

  return ['### Patch changelog', '', ...links].join('\n');
}

/* ------------------------------------------------------------------ */
/* CLI entry point                                                     */
/* ------------------------------------------------------------------ */

// Print a safe fallback notice if env inputs are missing or JSON parsing fails.
if (require.main === module) {
  buildChangelog().then(console.log).catch(() => {
    console.log('### Patch changelog\n\nUpstream release notes unavailable.');
  });
}
