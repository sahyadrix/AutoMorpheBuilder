'use strict';

/**
 * .github/scripts/__tests__/generate-readme-tables.test.js
 *
 * Unit and CLI integration tests for the README Obtainium table generator.
 *
 * Sections covered:
 *   1. Shared fixtures and URL-decoding helper.
 *   2. Display name helpers (`capitalizeFirst`, `displayNameFor`).
 *   3. Obtainium `additionalSettings` builder (27-field JSON payload).
 *   4. Obtainium redirect URL, table row, and full markdown table builders.
 *   5. README marker splicing and line-diff helpers.
 *   6. End-to-end CLI tests against `scripts/generate-readme-tables.js`.
 */

/* ------------------------------------------------------------------ */
/* Imports                                                             */
/* ------------------------------------------------------------------ */

const fs = require('node:fs');
const path = require('node:path');

const {
  capitalizeFirst,
  displayNameFor,
  buildAdditionalSettings,
  obtainiumUrlFor,
  obtainiumRow,
  buildObtainiumTable,
  spliceObtainiumTable,
  lineDiff,
  MARKER_OBTAINIUM_BEGIN,
  MARKER_OBTAINIUM_END,
  OBTAINIUM_BADGE_IMG,
  REPO_AUTHOR,
} = require('../generate-readme-tables');

/* ------------------------------------------------------------------ */
/* Shared test fixtures and helpers                                    */
/* ------------------------------------------------------------------ */

// Fixed sample config used across unit tests so adding or removing apps
// in the live `config.json` does not break unit assertions.
const SAMPLE_CONFIG = {
  patch_repos: {
    'com.google.android.youtube': {
      name: 'youtube',
      repo: 'MorpheApp/morphe-patches',
      branch: 'main',
      apkmirror_path: 'google-inc/youtube',
      display_name: 'YouTube',
    },
    'com.google.android.apps.youtube.music': {
      name: 'ytmusic',
      repo: 'MorpheApp/morphe-patches',
      branch: 'main',
      apkmirror_path: 'google-inc/youtube-music',
      display_name: 'YouTube Music',
    },
    'com.reddit.frontpage': {
      name: 'reddit',
      repo: 'MorpheApp/morphe-patches',
      branch: 'main',
      apkmirror_path: 'redditinc/reddit',
      display_name: 'Reddit',
    },
    'com.getmimo': {
      name: 'mimo',
      repo: 'hoo-dles/morphe-patches',
      branch: 'main',
      apkmirror_path: 'mimohello-gmbh/mimo-learn-to-code',
      display_name: 'Mimo',
    },
  },
};

// Expected markdown header lines for the generated Obtainium table.
const OBTAINIUM_HEADER = '| App | Release Tag Filter | Add to Obtainium |';
const OBTAINIUM_SEPARATOR = '|-----|--------------------|------------------|';

/**
 * Verify an Obtainium redirect URL keeps the `obtainium://app/` prefix literal,
 * then decode both the outer app JSON and inner stringified `additionalSettings`.
 */
function decodeObtainiumUrl(url) {
  const prefix = 'https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/';
  expect(url.startsWith(prefix)).toBe(true);

  const outer = JSON.parse(decodeURIComponent(url.slice(prefix.length)));
  return {
    outer,
    settings: JSON.parse(outer.additionalSettings),
  };
}

/* ------------------------------------------------------------------ */
/* Display name helpers                                                */
/* ------------------------------------------------------------------ */

describe('capitalizeFirst', () => {
  // Normal strings: only the first character should be upper-cased.
  test('capitalises the first letter', () => {
    expect(capitalizeFirst('youtube')).toBe('Youtube');
    expect(capitalizeFirst('nzb360')).toBe('Nzb360');
  });

  // Guard against empty strings, undefined, and null inputs.
  test('handles empty / non-string inputs gracefully', () => {
    expect(capitalizeFirst('')).toBe('');
    expect(capitalizeFirst(undefined)).toBe('');
    expect(capitalizeFirst(null)).toBe('');
  });
});

describe('displayNameFor', () => {
  // Prefer explicit `display_name` when present and non-empty.
  test('returns display_name when set and non-empty', () => {
    expect(displayNameFor({ name: 'ytmusic', display_name: 'YouTube Music' })).toBe(
      'YouTube Music',
    );
  });

  // Fall back to capitalizing `name` when `display_name` is omitted.
  test('falls back to a capitalised name when display_name is absent', () => {
    expect(displayNameFor({ name: 'nzb360' })).toBe('Nzb360');
  });

  // Treat an empty `display_name` the same as omitted.
  test('falls back when display_name is empty', () => {
    expect(displayNameFor({ name: 'nzb360', display_name: '' })).toBe('Nzb360');
  });
});

/* ------------------------------------------------------------------ */
/* Obtainium additionalSettings (27-field JSON block)                  */
/* ------------------------------------------------------------------ */

describe('buildAdditionalSettings', () => {
  // Verify total field count (27) and all fork-specific Obtainium defaults.
  test('returns all 27 fields with fork Obtainium customizations', () => {
    const s = buildAdditionalSettings('youtube', false, 'YouTube');
    expect(Object.keys(s)).toHaveLength(27);
    expect(s.filterReleaseTitlesByRegEx).toBe('^youtube');
    expect(s.apkFilterRegEx).toBe('^youtube-v.*\\.apk$');
    expect(s.appName).toBe('YouTube');
    expect(s.fallbackToOlderReleases).toBe(true);
    expect(s.refreshBeforeDownload).toBe(true);
    expect(s.verifyLatestTag).toBe(true);
  });

  // When `exact` is true (e.g. cloned apps use `source_package`), release title
  // regex must require a `[ -]v[0-9]` boundary so short slugs don't over-match.
  test('appends exact version boundary when exact mode is enabled', () => {
    const s = buildAdditionalSettings('youtube', true, 'YouTube');
    expect(s.filterReleaseTitlesByRegEx).toBe('^youtube[ -]v[0-9]');
    expect(s.apkFilterRegEx).toBe('^youtube-v.*\\.apk$');
  });

  // Confirm all shared toggle/behavior settings stay identical between apps.
  test('keeps all non-app-specific settings identical across apps', () => {
    const a = buildAdditionalSettings('youtube', false, 'YouTube');
    const b = buildAdditionalSettings('mimo', false, 'Mimo');

    // Blank out the 3 fields that intentionally vary per app before comparing.
    const mask = (s) => ({
      ...s,
      filterReleaseTitlesByRegEx: undefined,
      apkFilterRegEx: undefined,
      appName: undefined,
    });
    expect(mask(a)).toEqual(mask(b));
  });
});

/* ------------------------------------------------------------------ */
/* Obtainium redirect URL, row, and full table builders                */
/* ------------------------------------------------------------------ */

describe('obtainiumUrlFor', () => {
  // Verify outer app metadata fields plus decoded inner `additionalSettings`.
  test('encodes outer payload and keeps obtainium://app/ prefix unencoded', () => {
    const url = obtainiumUrlFor('com.google.android.youtube', 'youtube', 'YouTube');
    const { outer, settings } = decodeObtainiumUrl(url);

    expect(outer.id).toBe('com.google.android.youtube');
    expect(outer.name).toBe('YouTube');
    expect(outer.preferredApkIndex).toBe(0);
    expect(settings.appName).toBe('YouTube');
    expect(settings.apkFilterRegEx).toBe('^youtube-v.*\\.apk$');
    expect(settings.filterReleaseTitlesByRegEx).toBe('^youtube');
    expect(settings.fallbackToOlderReleases).toBe(true);
    expect(settings.refreshBeforeDownload).toBe(true);
    expect(settings.verifyLatestTag).toBe(true);
  });
});

describe('obtainiumRow', () => {
  // Spot-check one markdown table row for label, filter code span, badge, and author.
  test('formats markdown row with display name, filter, and badge image', () => {
    const entry = SAMPLE_CONFIG.patch_repos['com.google.android.youtube'];
    const row = obtainiumRow('com.google.android.youtube', entry);
    expect(row.startsWith('| YouTube | `^youtube` | <a href="')).toBe(true);
    expect(row).toContain(OBTAINIUM_BADGE_IMG);
    expect(row).toContain(encodeURIComponent(REPO_AUTHOR));
  });

  // Loop through every app in SAMPLE_CONFIG to confirm each generated row matches
  // its own package ID, display name, APK filename regex, and badge image.
  test('every sample row sets matching appName, apkFilterRegEx, and badge', () => {
    for (const [pkgId, entry] of Object.entries(SAMPLE_CONFIG.patch_repos)) {
      const row = obtainiumRow(pkgId, entry);
      const hrefMatch = row.match(/href="([^"]+)"/);
      expect(hrefMatch).not.toBeNull();

      const { outer, settings } = decodeObtainiumUrl(hrefMatch[1]);
      expect(outer.id).toBe(pkgId);
      expect(settings.appName).toBe(displayNameFor(entry));
      expect(settings.apkFilterRegEx).toBe(`^${entry.name}-v.*\\.apk$`);
      expect(row).toContain(OBTAINIUM_BADGE_IMG);
    }
  });
});

describe('buildObtainiumTable', () => {
  // Confirm table structure: header line + separator line + one row per configured app.
  test('builds header, separator, and one row per app in config', () => {
    const md = buildObtainiumTable(SAMPLE_CONFIG);
    const lines = md.split('\n');
    expect(lines[0]).toBe(OBTAINIUM_HEADER);
    expect(lines[1]).toBe(OBTAINIUM_SEPARATOR);
    // 2 header lines + 4 sample app rows = 6 lines total.
    expect(lines).toHaveLength(2 + Object.keys(SAMPLE_CONFIG.patch_repos).length);
  });
});

/* ------------------------------------------------------------------ */
/* README marker splicing and diff helper                              */
/* ------------------------------------------------------------------ */

describe('spliceObtainiumTable', () => {
  // Helper wrapping any table body with surrounding prose and HTML marker comments.
  const withMarkers = (table) =>
    `intro\n${MARKER_OBTAINIUM_BEGIN}\n${table}\n${MARKER_OBTAINIUM_END}\nepilogue\n`;

  // Replacing stale content must match replacing already-updated content (idempotent).
  test('replaces only the table and is idempotent', () => {
    const table = buildObtainiumTable(SAMPLE_CONFIG);
    const expected = withMarkers(table);
    expect(spliceObtainiumTable(withMarkers('stale'), table)).toBe(expected);
    expect(spliceObtainiumTable(expected, table)).toBe(expected);
  });

  // Parameterized test across 3 invalid README shapes missing one or both markers.
  test.each(['no markers', MARKER_OBTAINIUM_BEGIN, MARKER_OBTAINIUM_END])(
    'rejects an incomplete block: %s',
    (readme) => {
      expect(() => spliceObtainiumTable(readme, 'table')).toThrow(/obtainium-table/);
    },
  );
});

describe('lineDiff', () => {
  // Identical inputs should report no line-level differences.
  test('reports no diffs for identical input', () => {
    expect(lineDiff('a\nb\nc', 'a\nb\nc')).toMatch(/no line-level differences/);
  });

  // Changed line should report the 1-based line number along with `-` and `+` lines.
  test('reports the diff line number on mismatch', () => {
    const d = lineDiff('a\nb\nc', 'a\nX\nc');
    expect(d).toMatch(/line 2/);
    expect(d).toMatch(/- b/);
    expect(d).toMatch(/\+ X/);
  });
});

/* ------------------------------------------------------------------ */
/* CLI integration tests (runs scripts/generate-readme-tables.js)      */
/* ------------------------------------------------------------------ */

describe('CLI integration --check mode', () => {
  const repoRoot = path.resolve(__dirname, '..', '..', '..');
  const cliPath = path.join(repoRoot, 'scripts', 'generate-readme-tables.js');

  // Exercises regenerating a README inside an isolated temp directory using a
  // synthetic fork slug, verifying every generated Obtainium payload against live config.json.
  test('generates links for the running fork and keeps them on local refresh', () => {
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'obtainium-readme-'));
    const run = (repository, ...args) => require('node:child_process').execFileSync(
      process.execPath,
      [path.join(root, 'scripts', path.basename(cliPath)), ...args],
      { cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: repository } },
    );

    try {
      // Copy only the minimal files the CLI script reads into the temp workspace.
      for (const file of [
        'config.json',
        'README.md',
        'scripts/generate-readme-tables.js',
        '.github/scripts/generate-readme-tables.js',
      ]) {
        const destination = path.join(root, file);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(path.join(repoRoot, file), destination);
      }

      // Regenerate README for a fake fork owner/repo name and verify the releases link.
      run('example-owner/renamed-builder');
      const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
      expect(readme).toContain('[Browse published releases](https://github.com/example-owner/renamed-builder/releases)');

      // Extract and decode every Obtainium deep-link JSON payload in the generated README.
      const payloads = Array.from(
        readme.matchAll(/obtainium:\/\/app\/([^"]+)/g),
        ([, payload]) => JSON.parse(decodeURIComponent(payload)),
      );
      const config = require('../../../config.json');
      // Mirror the generator rule: enable exact regex boundary whenever any app uses `source_package`.
      const exact = Object.values(config.patch_repos).some((entry) => entry.source_package);
      expect(payloads.map((app) => app.id)).toEqual(Object.keys(config.patch_repos));

      // Loop through every decoded app link and verify URL, author, and custom settings.
      for (const app of payloads) {
        const entry = config.patch_repos[app.id];
        const settings = JSON.parse(app.additionalSettings);
        expect(app.url).toBe('https://github.com/example-owner/renamed-builder/releases');
        expect(app.author).toBe('example-owner');
        expect(settings.filterReleaseTitlesByRegEx).toBe(`^${entry.name}${exact ? '[ -]v[0-9]' : ''}`);
        expect(settings.apkFilterRegEx).toBe(`^${entry.name}-v.*\\.apk$`);
        expect(settings.appName).toBe(displayNameFor(entry));
        expect(settings.fallbackToOlderReleases).toBe(true);
        expect(settings.refreshBeforeDownload).toBe(true);
        expect(settings.verifyLatestTag).toBe(true);
      }

      // Confirm `--check` validates against the fork recorded inside README.md (not upstream).
      expect(run('nxn94/AutoMorpheBuilder', '--check')).toContain('up to date');
      // Confirm regenerating with an empty GITHUB_REPOSITORY preserves the recorded fork.
      run('');
      expect(fs.readFileSync(path.join(root, 'README.md'), 'utf8')).toBe(readme);
    } finally {
      // Always clean up the temporary directory even when an assertion fails.
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Confirm the committed live README.md matches config.json and keeps expected top headings.
  test('--check exits 0 when the README is already in sync', () => {
    const result = require('node:child_process').spawnSync(
      process.execPath,
      [cliPath, '--check'],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/up to date/);

    const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
    // Check the first three H2 sections stay in order and legacy sections remain removed.
    expect(readme.match(/^## .+$/gm).slice(0, 3)).toEqual([
      '## Browser configuration UI',
      '## Releases & Obtainium',
      '## Workflows',
    ]);
    expect(/Tested apps|AUTOGENERATED: tested-apps/.test(readme)).toBe(false);
  });

  // Confirm running the generator without `--check` produces a byte-identical README.md.
  test('non-check mode regenerates the README byte-identically (idempotent)', () => {
    const readmePath = path.join(repoRoot, 'README.md');
    const original = fs.readFileSync(readmePath, 'utf8');
    try {
      const result = require('node:child_process').spawnSync(
        process.execPath,
        [cliPath],
        { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: '' } },
      );
      expect(result.status).toBe(0);
      const after = fs.readFileSync(readmePath, 'utf8');
      expect(after).toBe(original);
    } finally {
      // Restore the original file so the test never leaves local edits behind.
      fs.writeFileSync(readmePath, original);
    }
  });
});
