// .github/scripts/__tests__/generate-readme-tables.test.js
'use strict';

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

// Sample config used as a stable fixture across unit tests so tests do not
// break whenever you add or remove apps in your live config.json.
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

const OBTAINIUM_HEADER = '| App | Release Tag Filter | Add to Obtainium |';
const OBTAINIUM_SEPARATOR = '|-----|--------------------|------------------|';

// Helper: extract and decode the Obtainium JSON payload from a redirect URL
// so tests can check individual fields clearly instead of huge encoded strings.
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
  test('capitalises the first letter', () => {
    expect(capitalizeFirst('youtube')).toBe('Youtube');
    expect(capitalizeFirst('nzb360')).toBe('Nzb360');
  });

  test('handles empty / non-string inputs gracefully', () => {
    expect(capitalizeFirst('')).toBe('');
    expect(capitalizeFirst(undefined)).toBe('');
    expect(capitalizeFirst(null)).toBe('');
  });
});

describe('displayNameFor', () => {
  test('returns display_name when set and non-empty', () => {
    expect(displayNameFor({ name: 'ytmusic', display_name: 'YouTube Music' })).toBe(
      'YouTube Music',
    );
  });

  test('falls back to a capitalised name when display_name is absent', () => {
    expect(displayNameFor({ name: 'nzb360' })).toBe('Nzb360');
  });

  test('falls back when display_name is empty', () => {
    expect(displayNameFor({ name: 'nzb360', display_name: '' })).toBe('Nzb360');
  });
});

/* ------------------------------------------------------------------ */
/* Obtainium additionalSettings (27-field JSON block)                  */
/* ------------------------------------------------------------------ */

describe('buildAdditionalSettings', () => {
  test('returns all 27 fields with fork Obtainium customizations', () => {
    const s = buildAdditionalSettings('youtube', false, 'YouTube');
    expect(Object.keys(s)).toHaveLength(27);
    expect(s.filterReleaseTitlesByRegEx).toBe('^youtube');
    expect(s.apkFilterRegEx).toBe('^youtube-v.*\\.apk$');
    expect(s.appName).toBe('YouTube');
    expect(s.fallbackToOlderReleases).toBe(true);
    expect(s.refreshBeforeDownload).toBe(true);
    expect(s.verifyLatestTag).toBe(false);
  });

  test('appends exact version boundary when exact mode is enabled', () => {
    const s = buildAdditionalSettings('youtube', true, 'YouTube');
    expect(s.filterReleaseTitlesByRegEx).toBe('^youtube[ -]v[0-9]');
    expect(s.apkFilterRegEx).toBe('^youtube-v.*\\.apk$');
  });

  test('keeps all non-app-specific settings identical across apps', () => {
    const a = buildAdditionalSettings('youtube', false, 'YouTube');
    const b = buildAdditionalSettings('mimo', false, 'Mimo');
    // Mask out the 3 fields that intentionally differ per app, then compare.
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
/* Obtainium redirect URL and markdown row                             */
/* ------------------------------------------------------------------ */

describe('obtainiumUrlFor', () => {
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
    expect(settings.verifyLatestTag).toBe(false);
  });
});

describe('obtainiumRow', () => {
  test('formats markdown row with display name, filter, and badge image', () => {
    const entry = SAMPLE_CONFIG.patch_repos['com.google.android.youtube'];
    const row = obtainiumRow('com.google.android.youtube', entry);
    expect(row.startsWith('| YouTube | `^youtube` | <a href="')).toBe(true);
    expect(row).toContain(OBTAINIUM_BADGE_IMG);
    expect(row).toContain(encodeURIComponent(REPO_AUTHOR));
  });

  // Loop through every sample app to verify each generated row uses its own
  // display name, APK filename filter, and Obtainium badge image.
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
  const withMarkers = (table) => `intro\n${MARKER_OBTAINIUM_BEGIN}\n${table}\n${MARKER_OBTAINIUM_END}\nepilogue\n`;

  test('replaces only the table and is idempotent', () => {
    const table = buildObtainiumTable(SAMPLE_CONFIG);
    const expected = withMarkers(table);
    expect(spliceObtainiumTable(withMarkers('stale'), table)).toBe(expected);
    expect(spliceObtainiumTable(expected, table)).toBe(expected);
  });

  // Run the same missing-marker check against 3 invalid README shapes.
  test.each(['no markers', MARKER_OBTAINIUM_BEGIN, MARKER_OBTAINIUM_END])('rejects an incomplete block: %s', (readme) => {
    expect(() => spliceObtainiumTable(readme, 'table')).toThrow(/obtainium-table/);
  });
});

describe('lineDiff', () => {
  test('reports no diffs for identical input', () => {
    expect(lineDiff('a\nb\nc', 'a\nb\nc')).toMatch(/no line-level differences/);
  });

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

  test('generates links for the running fork and keeps them on local refresh', () => {
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'obtainium-readme-'));
    const run = (repository, ...args) => require('node:child_process').execFileSync(
      process.execPath,
      [path.join(root, 'scripts', path.basename(cliPath)), ...args],
      { cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: repository } },
    );
    try {
      // Copy only the files the CLI script needs into an isolated temp folder.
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

      // Regenerate README using a fake fork owner/repo name.
      run('example-owner/renamed-builder');
      const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
      expect(readme).toContain('[Browse published releases](https://github.com/example-owner/renamed-builder/releases)');

      // Parse every Obtainium redirect link embedded in the generated README.
      const payloads = Array.from(
        readme.matchAll(/obtainium:\/\/app\/([^"]+)/g),
        ([, payload]) => JSON.parse(decodeURIComponent(payload)),
      );
      const config = require('../../../config.json');
      // Match the generator's rule: exact filter when any app uses source_package.
      const exact = Object.values(config.patch_repos).some((entry) => entry.source_package);
      expect(payloads.map((app) => app.id)).toEqual(Object.keys(config.patch_repos));

      // Verify every app's link points at the fork and carries the custom settings.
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
        expect(settings.verifyLatestTag).toBe(false);
      }

      // Confirm --check passes against the recorded repository in README.md.
      expect(run('nxn94/AutoMorpheBuilder', '--check')).toContain('up to date');
      // Confirm regenerating without GITHUB_REPOSITORY preserves the recorded fork.
      run('');
      expect(fs.readFileSync(path.join(root, 'README.md'), 'utf8')).toBe(readme);
    } finally {
      // Always clean up the temp folder even if an assertion fails.
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test('--check exits 0 when the README is already in sync', () => {
    const result = require('node:child_process').spawnSync(
      process.execPath,
      [cliPath, '--check'],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/up to date/);
    const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
    expect(readme.match(/^## .+$/gm).slice(0, 3)).toEqual([
      '## Browser configuration UI', '## Releases & Obtainium', '## Workflows',
    ]);
    expect(/Tested apps|AUTOGENERATED: tested-apps/.test(readme)).toBe(false);
  });

  test('non-check mode regenerates the README byte-identically (idempotent)', () => {
    // Save the original README, regenerate it, confirm zero diff, then restore.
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
      fs.writeFileSync(readmePath, original);
    }
  });
});
