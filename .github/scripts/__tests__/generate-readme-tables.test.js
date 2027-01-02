'use strict';

/**
 * .github/scripts/__tests__/generate-readme-tables.test.js
 *
 * Unit and CLI integration tests for the README Obtainium section generator.
 *
 * Sections covered:
 *   1. Shared fixtures and URL-decoding helper.
 *   2. Display name helpers (`capitalizeFirst`, `displayNameFor`).
 *   3. Obtainium `additionalSettings` builder (27-field JSON payload).
 *   4. Obtainium redirect URL, escaping/sorting, capsule SVG, and bulk export.
 *   5. README marker splicing and line-diff helpers.
 *   6. End-to-end CLI tests against `scripts/generate-readme-tables.js`.
 */

/* ------------------------------------------------------------------ */
/* Imports                                                             */
/* ------------------------------------------------------------------ */

const fs = require('node:fs');
const path = require('node:path');

const {
  escapeHtml,
  escapeShieldsSegment,
  badgePathFor,
  buildCapsuleBadgeSvg,
  obtainiumLogoSlug,
  obtainiumBadgeUrl,
  capitalizeFirst,
  displayNameFor,
  sortedAppEntries,
  buildAdditionalSettings,
  obtainiumUrlFor,
  obtainiumBadgeLink,
  obtainiumRow,
  buildObtainiumTable,
  buildObtainiumExport,
  spliceObtainiumTable,
  lineDiff,
  MARKER_OBTAINIUM_BEGIN,
  MARKER_OBTAINIUM_END,
  OBTAINIUM_BADGE_COLOR,
  OBTAINIUM_BADGES_DIR,
  OBTAINIUM_ICONS_DIR,
  OBTAINIUM_EXPORT_FILE,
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

// Expected markdown header lines for the collapsible manual-setup regex table.
const OBTAINIUM_HEADER = '| App | Release Tag Filter |';
const OBTAINIUM_SEPARATOR = '|-----|--------------------|';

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
    expect(s.filterReleaseTitlesByRegEx).toBe('^youtube[ -]v(?:[0-9]|build-[0-9])');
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

/* ------------------------------------------------------------------ */
/* Escaping, sorting, pill badges, and bulk export builders            */
/* ------------------------------------------------------------------ */

describe('escapeHtml and Shields.io helpers', () => {
  test('escapes HTML special characters in attribute values', () => {
    expect(escapeHtml('Image & Video <Date> "Fixer"')).toBe(
      'Image &amp; Video &lt;Date&gt; &quot;Fixer&quot;',
    );
  });

  test('escapes dashes, underscores, and URI characters for Shields.io', () => {
    expect(escapeShieldsSegment('Foo-Bar_Baz & More')).toBe('Foo--Bar__Baz%20%26%20More');
  });

  test('resolves verified Simple Icons slugs with android fallback', () => {
    expect(obtainiumLogoSlug('youtube')).toBe('youtube');
    expect(obtainiumLogoSlug('ytmusic')).toBe('youtubemusic');
    expect(obtainiumLogoSlug('gphotos')).toBe('googlephotos');
    expect(obtainiumLogoSlug('unknown-app')).toBe('android');
  });

  test('builds purple for-the-badge Shields.io URLs with app logo', () => {
    expect(obtainiumBadgeUrl('YouTube Music', 'ytmusic')).toBe(
      `https://img.shields.io/badge/YouTube%20Music-${OBTAINIUM_BADGE_COLOR}?style=for-the-badge&logo=youtubemusic&logoColor=white`,
    );
    expect(obtainiumBadgeUrl('Action Notch', 'action-notch')).toBe(
      `https://img.shields.io/badge/Action%20Notch-${OBTAINIUM_BADGE_COLOR}?style=for-the-badge&logo=android&logoColor=white`,
    );
  });

  test('sorts configured apps alphabetically by display name', () => {
    expect(sortedAppEntries(SAMPLE_CONFIG).map((e) => e.displayName)).toEqual([
      'Mimo',
      'Reddit',
      'YouTube',
      'YouTube Music',
    ]);
  });
});

describe('obtainiumBadgeLink', () => {
  test('formats compact capsule SVG badge link with escaped alt text and author', () => {
    const entry = SAMPLE_CONFIG.patch_repos['com.google.android.youtube'];
    const html = obtainiumBadgeLink('com.google.android.youtube', entry);
    expect(html).toContain(`src="${badgePathFor('youtube')}"`);
    expect(html).toContain('alt="Add YouTube to Obtainium"');
    expect(html).toContain('height="32"');
    expect(html).toContain(encodeURIComponent(REPO_AUTHOR));
  });

  test('every sample badge link sets matching appName, apkFilterRegEx, and local SVG path', () => {
    for (const [pkgId, entry] of Object.entries(SAMPLE_CONFIG.patch_repos)) {
      const html = obtainiumBadgeLink(pkgId, entry);
      const hrefMatch = html.match(/href="([^"]+)"/);
      expect(hrefMatch).not.toBeNull();

      const { outer, settings } = decodeObtainiumUrl(hrefMatch[1]);
      expect(outer.id).toBe(pkgId);
      expect(settings.appName).toBe(displayNameFor(entry));
      expect(settings.apkFilterRegEx).toBe(`^${entry.name}-v.*\\.apk$`);
      expect(html).toContain(`src="${badgePathFor(entry.name)}"`);
    }
  });
});

describe('buildCapsuleBadgeSvg', () => {
  test('renders rounded capsule SVG with embedded raster icon when cached', () => {
    const svg = buildCapsuleBadgeSvg('YouTube', 'youtube', {
      mimeType: 'image/png',
      buffer: Buffer.from([137, 80, 78, 71]),
    });
    expect(svg).toContain('rx="15.25"');
    expect(svg).toContain('href="data:image/png;base64,');
    expect(svg).toContain('>YouTube</text>');
  });

  test('falls back offline to Simple Icons or android vector and escapes HTML', () => {
    const ytSvg = buildCapsuleBadgeSvg('Image & Video Date Fixer', 'image-date-fixer', null);
    expect(ytSvg).toContain('Image &amp; Video Date Fixer');
    expect(ytSvg).toContain('<path ');
    expect(ytSvg).not.toContain('data:image/');
  });
});

describe('obtainiumRow', () => {
  test('formats compact manual-setup filter row', () => {
    const entry = SAMPLE_CONFIG.patch_repos['com.google.android.youtube'];
    expect(obtainiumRow('com.google.android.youtube', entry)).toBe('| YouTube | `^youtube` |');
    expect(obtainiumRow('com.google.android.youtube', entry, undefined, true)).toBe(
      '| YouTube | `^youtube[ -]v(?:[0-9]|build-[0-9])` |',
    );
  });
});

describe('buildObtainiumTable', () => {
  test('builds sorted pill badges plus collapsible manual-setup regex table', () => {
    const md = buildObtainiumTable(SAMPLE_CONFIG);
    expect(md).toContain('<p align="center">');
    expect(md).toContain('<details>');
    expect(md).toContain('<summary><b>Manual setup: Release Tag Filters (4 apps)</b></summary>');
    expect(md).toContain(OBTAINIUM_HEADER);
    expect(md).toContain(OBTAINIUM_SEPARATOR);

    const namesInBadges = Array.from(
      md.matchAll(/alt="Add ([^"]+) to Obtainium"/g),
      ([, name]) => name,
    );
    expect(namesInBadges).toEqual(['Mimo', 'Reddit', 'YouTube', 'YouTube Music']);
  });
});

describe('buildObtainiumExport', () => {
  test('builds Obtainium import JSON with sorted apps and stringified settings', () => {
    const exported = buildObtainiumExport(SAMPLE_CONFIG, 'example-owner/demo');
    expect(exported.apps.map((a) => a.name)).toEqual([
      'Mimo',
      'Reddit',
      'YouTube',
      'YouTube Music',
    ]);
    for (const app of exported.apps) {
      expect(app.url).toBe('https://github.com/example-owner/demo/releases');
      expect(app.author).toBe('example-owner');
      const settings = JSON.parse(app.additionalSettings);
      expect(Object.keys(settings)).toHaveLength(27);
      expect(settings.appName).toBe(app.name);
      expect(settings.fallbackToOlderReleases).toBe(true);
      expect(settings.refreshBeforeDownload).toBe(true);
      expect(settings.verifyLatestTag).toBe(true);
    }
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
      // Copy minimal files plus cached icons/badges into the temp workspace.
      for (const file of [
        'config.json',
        'README.md',
        'scripts/generate-readme-tables.js',
        '.github/scripts/generate-readme-tables.js',
        '.github/scripts/fetch-app-icons.js',
      ]) {
        const destination = path.join(root, file);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.copyFileSync(path.join(repoRoot, file), destination);
      }
      const srcIcons = path.join(repoRoot, OBTAINIUM_ICONS_DIR);
      if (fs.existsSync(srcIcons)) {
        fs.cpSync(srcIcons, path.join(root, OBTAINIUM_ICONS_DIR), { recursive: true });
      }
      const srcBadges = path.join(repoRoot, OBTAINIUM_BADGES_DIR);
      if (fs.existsSync(srcBadges)) {
        fs.cpSync(srcBadges, path.join(root, OBTAINIUM_BADGES_DIR), { recursive: true });
      }

      // Regenerate README and export JSON for a fake fork owner/repo name.
      run('example-owner/renamed-builder');
      const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
      const exportPath = path.join(root, OBTAINIUM_EXPORT_FILE);
      const exported = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
      expect(readme).toContain('[Browse published releases](https://github.com/example-owner/renamed-builder/releases)');
      expect(readme).toContain(`(${OBTAINIUM_EXPORT_FILE})`);

      // Extract and decode every Obtainium deep-link JSON payload in the generated README.
      const payloads = Array.from(
        readme.matchAll(/obtainium:\/\/app\/([^"]+)/g),
        ([, payload]) => JSON.parse(decodeURIComponent(payload)),
      );
      const config = require('../../../config.json');
      const expectedIds = sortedAppEntries(config).map((item) => item.id);
      // Mirror the generator rule: enable exact regex boundary whenever any app uses `source_package`.
      const exact = Object.values(config.patch_repos).some((entry) => entry.source_package);
      expect(payloads.map((app) => app.id)).toEqual(expectedIds);
      expect(exported.apps.map((app) => app.id)).toEqual(expectedIds);

      // Loop through every decoded app link and exported entry to verify URL, author, and settings.
      for (const app of [...payloads, ...exported.apps]) {
        const entry = config.patch_repos[app.id];
        const settings = JSON.parse(app.additionalSettings);
        expect(app.url).toBe('https://github.com/example-owner/renamed-builder/releases');
        expect(app.author).toBe('example-owner');
        expect(settings.filterReleaseTitlesByRegEx).toBe(`^${entry.name}${exact ? '[ -]v(?:[0-9]|build-[0-9])' : ''}`);
        expect(settings.apkFilterRegEx).toBe(`^${entry.name}-v.*\\.apk$`);
        expect(settings.appName).toBe(displayNameFor(entry));
        expect(settings.fallbackToOlderReleases).toBe(true);
        expect(settings.refreshBeforeDownload).toBe(true);
        expect(settings.verifyLatestTag).toBe(true);
      }

      // Confirm `--check` validates against the fork recorded inside README.md (not upstream).
      expect(run('sahyadrix/AutoMorpheBuilder', '--check')).toContain('up to date');
      // Confirm regenerating with an empty GITHUB_REPOSITORY preserves the recorded fork.
      run('');
      expect(fs.readFileSync(path.join(root, 'README.md'), 'utf8')).toBe(readme);
      expect(JSON.parse(fs.readFileSync(exportPath, 'utf8'))).toEqual(exported);
    } finally {
      // Always clean up the temporary directory even when an assertion fails.
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Confirm the committed live README.md and obtainium-export.json match config.json.
  test('--check exits 0 when the README and export JSON are already in sync', () => {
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

  // Confirm running the generator without `--check` is byte-identical (idempotent).
  test('non-check mode regenerates README.md and export JSON byte-identically (idempotent)', () => {
    const readmePath = path.join(repoRoot, 'README.md');
    const exportPath = path.join(repoRoot, OBTAINIUM_EXPORT_FILE);
    const originalReadme = fs.readFileSync(readmePath, 'utf8');
    const originalExport = fs.readFileSync(exportPath, 'utf8');
    try {
      const result = require('node:child_process').spawnSync(
        process.execPath,
        [cliPath],
        { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: '' } },
      );
      expect(result.status).toBe(0);
      expect(fs.readFileSync(readmePath, 'utf8')).toBe(originalReadme);
      expect(fs.readFileSync(exportPath, 'utf8')).toBe(originalExport);
    } finally {
      // Restore originals so the test never leaves local edits behind.
      fs.writeFileSync(readmePath, originalReadme);
      fs.writeFileSync(exportPath, originalExport);
    }
  });
});
