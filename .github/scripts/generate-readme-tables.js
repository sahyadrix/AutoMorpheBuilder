#!/usr/bin/env node
'use strict';

/**
 * generate-readme-tables.js — pure logic for the README table generator.
 *
 * Generates the "Releases & Obtainium" markdown table from `config.json`.
 *
 * How each Obtainium deep-link URL is built:
 *   1. Build the 27-field `additionalSettings` object and JSON-stringify it.
 *   2. Wrap it inside the outer Obtainium app JSON (`id`, `url`, `author`,
 *      `name`, `preferredApkIndex`, `additionalSettings`).
 *   3. URL-encode ONLY the outer JSON payload, keeping the literal
 *      `obtainium://app/` scheme prefix unencoded after `?r=`.
 *
 * Customizations applied for this fork:
 *   - `appName`: set to the app's display name so Obtainium doesn't default
 *     to showing the fork repository name.
 *   - `apkFilterRegEx`: matches `^<name>-v.*\.apk$` so Obtainium picks the
 *     exact app APK and ignores `SHA256SUMS` / `build-inputs.json`.
 *   - `fallbackToOlderReleases`: enabled (`true`) so Obtainium falls back
 *     cleanly when scanning a multi-app releases feed.
 *   - `refreshBeforeDownload`: enabled (`true`) so Obtainium refreshes
 *     release metadata before starting a download.
 *   - `verifyLatestTag`: enabled (`true`) per fork preference.
 *     ONE release as "Latest" across all apps in a multi-app repository.
 */

const REPO = 'nxn94/AutoMorpheBuilder';
const REPO_AUTHOR = REPO.split('/')[0];
const OBTAINIUM_BADGE_COLOR = '7B42BC';
const OBTAINIUM_EXPORT_FILE = 'obtainium-export.json';
const OBTAINIUM_BADGE_IMG =
  'https://raw.githubusercontent.com/ImranR98/Obtainium/main/assets/graphics/badge_obtainium.png';

/* ------------------------------------------------------------------ */
/* Escaping, display name, sorting, and filter helpers                 */
/* ------------------------------------------------------------------ */

/** Escape text for safe use inside HTML attribute values. */
function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** Escape a label segment for Shields.io static badge URLs. */
function escapeShieldsSegment(str) {
  const escaped = String(str).replaceAll('-', '--').replaceAll('_', '__');
  return encodeURIComponent(escaped);
}

/** Build a compact Shields.io pill badge URL for one app. */
function obtainiumBadgeUrl(displayName) {
  return `https://img.shields.io/badge/${escapeShieldsSegment(displayName)}-${OBTAINIUM_BADGE_COLOR}?style=for-the-badge&logo=android&logoColor=white`;
}

/**
 * Fallback capitalisation for apps that omit `display_name`.
 * Example: 'nzb360' -> 'Nzb360', 'youtube' -> 'Youtube'.
 */
function capitalizeFirst(str) {
  if (typeof str !== 'string' || str.length === 0) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/** Resolve the human-readable label for one `patch_repos` entry. */
function displayNameFor(entry) {
  if (typeof entry.display_name === 'string' && entry.display_name.length > 0) {
    return entry.display_name;
  }
  return capitalizeFirst(entry.name);
}

/** Return configured apps sorted alphabetically by display name. */
function sortedAppEntries(config) {
  return Object.entries(config.patch_repos || {})
    .map(([id, entry]) => ({ id, entry, displayName: displayNameFor(entry) }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'en', { sensitivity: 'base' }));
}

/**
 * Regex matching GitHub release titles for one app.
 * When `exact` is true (e.g., when any app uses `source_package`),
 * appends `[ -]v[0-9]` so short slugs like `youtube` don't match variants.
 */
function releaseFilter(name, exact) {
  return `^${name}${exact ? '[ -]v[0-9]' : ''}`;
}

/**
 * Regex matching the signed APK asset filename for one app.
 * Matches `<name>-v<base-version>-<patches-version>.apk` and skips
 * `SHA256SUMS` / `build-inputs.json`.
 */
function apkFilter(name) {
  return `^${name}-v.*\\.apk$`;
}

/* ------------------------------------------------------------------ */
/* Obtainium deep-link generation                                      */
/* ------------------------------------------------------------------ */

/**
 * Build the 27-field Obtainium `additionalSettings` object for one app.
 */
function buildAdditionalSettings(name, exact = false, displayName = '') {
  return {
    includePrereleases: false,
    // Keep enabled so Obtainium checks past newer releases from other apps.
    fallbackToOlderReleases: true,
    // Filter which GitHub release belongs to this app.
    filterReleaseTitlesByRegEx: releaseFilter(name, exact),
    filterReleaseNotesByRegEx: '',
    // Verify GitHub's "Latest" tag.
    verifyLatestTag: true,
    sortMethodChoice: 'date',
    useLatestAssetDateAsReleaseDate: false,
    releaseTitleAsVersion: false,
    trackOnly: false,
    versionExtractionRegEx: '',
    matchGroupToUse: '',
    versionDetection: true,
    releaseDateAsVersion: false,
    useVersionCodeAsOSVersion: false,
    // Filter which asset file to download inside the matched release.
    apkFilterRegEx: apkFilter(name),
    invertAPKFilter: false,
    autoApkFilterByArch: true,
    // Display name shown inside Obtainium instead of the repository name.
    appName: displayName,
    appAuthor: '',
    shizukuPretendToBeGooglePlay: false,
    allowInsecure: false,
    exemptFromBackgroundUpdates: false,
    skipUpdateNotifications: false,
    about: '',
    // Re-fetch release metadata right before downloading the APK.
    refreshBeforeDownload: true,
    includeZips: false,
    zippedApkFilterRegEx: '',
  };
}

/**
 * Build one Obtainium app object (shared by deep links and bulk export JSON).
 */
function buildObtainiumApp(packageId, name, displayName, repository = REPO, exact = false) {
  const settings = buildAdditionalSettings(name, exact, displayName);
  return {
    id: packageId,
    url: `https://github.com/${repository}/releases`,
    author: repository.split('/')[0],
    name: displayName,
    preferredApkIndex: 0,
    additionalSettings: JSON.stringify(settings),
  };
}

/**
 * Build the full Obtainium redirect URL for one app, ready for `<a href="...">`.
 */
function obtainiumUrlFor(packageId, name, displayName, repository = REPO, exact = false) {
  const outer = buildObtainiumApp(packageId, name, displayName, repository, exact);
  const encoded = encodeURIComponent(JSON.stringify(outer));
  return `https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/${encoded}`;
}

/** Build one compact Obtainium pill badge anchor tag for an app. */
function obtainiumBadgeLink(packageId, entry, repository, exact) {
  const displayName = displayNameFor(entry);
  const url = obtainiumUrlFor(packageId, entry.name, displayName, repository, exact);
  const badgeSrc = obtainiumBadgeUrl(displayName);
  const alt = escapeHtml(`Add ${displayName} to Obtainium`);
  return `  <a href="${url}"><img src="${badgeSrc}" alt="${alt}" height="28"></a>`;
}

/** Format one markdown table row for the collapsible manual-setup regex table. */
function obtainiumRow(packageId, entry, repository, exact) {
  const displayName = displayNameFor(entry);
  return `| ${displayName} | \`${releaseFilter(entry.name, exact)}\` |`;
}

/** Build the complete "Releases & Obtainium" block (pill badges + collapsible regex table). */
function buildObtainiumTable(config, repository) {
  const entries = sortedAppEntries(config);
  // Switch to exact title matching whenever any app defines `source_package`.
  const exact = entries.some(({ entry }) => entry.source_package);
  const badges = entries.map(({ id, entry }) => obtainiumBadgeLink(id, entry, repository, exact));
  const filterHeader = '| App | Release Tag Filter |';
  const filterSeparator = '|-----|--------------------|';
  const filterRows = entries.map(({ id, entry }) => obtainiumRow(id, entry, repository, exact));
  const label = entries.length === 1 ? '1 app' : `${entries.length} apps`;

  return [
    '<p align="center">',
    ...badges,
    '</p>',
    '',
    '<details>',
    `<summary><b>Manual setup: Release Tag Filters (${label})</b></summary>`,
    '',
    filterHeader,
    filterSeparator,
    ...filterRows,
    '',
    '</details>',
  ].join('\n');
}

/** Build the bulk Obtainium import JSON payload (`{ apps: [...] }`). */
function buildObtainiumExport(config, repository = REPO) {
  const entries = sortedAppEntries(config);
  const exact = entries.some(({ entry }) => entry.source_package);
  return {
    apps: entries.map(({ id, entry, displayName }) =>
      buildObtainiumApp(id, entry.name, displayName, repository, exact)),
  };
}

/* ------------------------------------------------------------------ */
/* Marker-based splice into README.md                                  */
/* ------------------------------------------------------------------ */

const MARKER_OBTAINIUM_BEGIN = '<!-- BEGIN AUTOGENERATED: obtainium-table -->';
const MARKER_OBTAINIUM_END = '<!-- END AUTOGENERATED: obtainium-table -->';

/** Replace only the block between the autogenerated README markers. */
function spliceObtainiumTable(readmeText, obtainiumTable) {
  const block = new RegExp(`${MARKER_OBTAINIUM_BEGIN}[\\s\\S]*?${MARKER_OBTAINIUM_END}`);
  if (!block.test(readmeText)) {
    throw new Error(
      `README is missing marker pair:\n  ${MARKER_OBTAINIUM_BEGIN}\n  ${MARKER_OBTAINIUM_END}`,
    );
  }
  return readmeText.replace(block, () => `${MARKER_OBTAINIUM_BEGIN}\n${obtainiumTable}\n${MARKER_OBTAINIUM_END}`);
}

/* ------------------------------------------------------------------ */
/* Lightweight line-by-line diff (used by `--check` mode)              */
/* ------------------------------------------------------------------ */

/** Produce a readable line diff between expected and actual markdown text. */
function lineDiff(expected, actual) {
  const e = expected.split('\n');
  const a = actual.split('\n');
  const max = Math.max(e.length, a.length);
  const out = [];
  let mismatches = 0;
  for (let i = 0; i < max; i++) {
    const el = e[i] ?? '<EOF>';
    const al = a[i] ?? '<EOF>';
    if (el !== al) {
      mismatches++;
      if (out.length < 200) {
        out.push(`@@ line ${i + 1} @@\n  - ${el}\n  + ${al}`);
      }
    }
  }
  if (out.length === 0) return 'no line-level differences found';
  const header = `${mismatches} line(s) differ (showing up to 200):`;
  return [header, ...out].join('\n');
}

module.exports = {
  // Pure logic — exported for unit tests.
  escapeHtml,
  escapeShieldsSegment,
  obtainiumBadgeUrl,
  capitalizeFirst,
  displayNameFor,
  sortedAppEntries,
  buildAdditionalSettings,
  buildObtainiumApp,
  obtainiumUrlFor,
  obtainiumBadgeLink,
  obtainiumRow,
  buildObtainiumTable,
  buildObtainiumExport,
  spliceObtainiumTable,
  lineDiff,
  // Constants — shared between the CLI wrapper and tests.
  MARKER_OBTAINIUM_BEGIN,
  MARKER_OBTAINIUM_END,
  REPO,
  REPO_AUTHOR,
  OBTAINIUM_BADGE_COLOR,
  OBTAINIUM_BADGE_IMG,
  OBTAINIUM_EXPORT_FILE,
};
