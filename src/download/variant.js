'use strict';

/**
 * @file variant.js
 * @description
 * APKMirror variant selection helpers extracted from
 * `.github/scripts/unified-downloader.js`.
 *
 * Selection flow:
 *   1. `buildVariantPriorities(preferredArch)` builds the ordered list of
 *      `(arch, dpi, type)` triples to try.
 *        - Outer loop = architecture (`preferredArch` → `universal` → `noarch`)
 *        - Inner loop = DPI tier (`nodpi` → wide → narrower bands)
 *        - Within each `(arch, dpi)` pair: `APK` → `BUNDLE`
 *          (`BUNDLE` is skipped for `noarch`, which never ships as a split).
 *   2. `selectVariant($, priorities)` parses a cheerio-loaded APKMirror
 *      release page's variant table and returns the href of the first row
 *      matching the priority list. When multiple rows share the same priority,
 *      the highest minimum Android version wins.
 *
 * Both helpers are pure (no I/O, no network): `buildVariantPriorities`
 * enumerates a fixed cartesian product, and `selectVariant` walks a
 * pre-loaded DOM.
 *
 * Note: DPI preference is APKMirror-only. APKPure (via `apkeep`) does not
 * expose DPI as a selectable axis; its variants are ranked by arch split in
 * `unified-downloader.js` and validated post-download.
 *
 * DPI tiers ordered by band tightness:
 *   - nodpi       → no DPI-specific resources; runs on any density.
 *   - 120-640dpi  → wide umbrella covering every shipping device.
 *   - 480-640dpi  → upper-density-only; falls back visually on lower densities.
 *   - 120-480dpi  → explicit upper bound of 480 (xxxhdpi excluded).
 *   - 240-480dpi  → narrower band than 120-480dpi; last resort.
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** @constant {string[]} Supported DPI tiers ordered from broadest to narrowest. */
const DPI_PRIORITY_ORDER = [
  'nodpi',
  '120-640dpi',
  '480-640dpi',
  '120-480dpi',
  '240-480dpi',
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Parse the minimum Android version from a table cell such as
 * `"Android 9.0+"` or `"Android 12L+"`. Returns `0` if unknown.
 *
 * @param {string} text
 * @returns {number}
 */
function minAndroid(text) {
  const match = /android\s*(\d+)(?:\.(\d+))?(l)?/i.exec(String(text || ''));
  if (!match) return 0;

  const major = Number(match[1]);
  const minor = match[2] ? Number(match[2]) / 10 : 0;
  const isL = match[3] ? 0.05 : 0;

  return major + minor + isL;
}

// ---------------------------------------------------------------------------
// Priority & Selection
// ---------------------------------------------------------------------------

/**
 * Build the ordered list of `(arch, dpi, type)` variant candidates to try.
 *
 * Architecture is the outer loop so a `preferredArch` (e.g. `arm64-v8a`)
 * DPI-specific APK is always chosen over a larger `universal` + `nodpi`
 * build.
 *
 * @param {string} preferredArch
 * @returns {Array<{ arch: string, dpi: string, type: 'APK' | 'BUNDLE' }>}
 */
function buildVariantPriorities(preferredArch) {
  const archs = [preferredArch, 'universal', 'noarch'];
  const priorities = [];

  for (const arch of archs) {
    for (const dpi of DPI_PRIORITY_ORDER) {
      priorities.push({ arch, dpi, type: 'APK' });
      if (arch !== 'noarch') {
        priorities.push({ arch, dpi, type: 'BUNDLE' });
      }
    }
  }

  return priorities;
}

/**
 * Parse variant table rows from a cheerio-loaded APKMirror release page and
 * return the href of the best matching row.
 *
 * Rows sharing the same `(arch, dpi, type)` priority can differ in minimum
 * Android version; the highest minimum wins so patches target the current
 * build rather than an older-device variant.
 *
 * @param {object} $ A cheerio root handle (from `cheerio.load(html)`).
 * @param {Array<{ arch: string, dpi: string, type: string }>} priorities
 * @returns {string} Href of the first matching variant row.
 * @throws {Error} When no row matches any entry in `priorities`.
 */
function selectVariant($, priorities) {
  const rows = [];

  // Real APKMirror DOM columns:
  //   cells[0] = variant name + type + link
  //   cells[1] = arch
  //   cells[2] = minimum Android version
  //   cells[3] = DPI
  $('.table-row').each((_, row) => {
    const cells = $(row).find('.table-cell');
    if (cells.length < 4) return;

    const href = $(cells[0])
      .find('a.accent_color[href], a[href*="/apk/"]')
      .attr('href');
    if (!href || href.includes('#')) return; // Skip anchor-only sidebar links

    const variantText = $(cells[0]).text().toUpperCase();
    const type = variantText.includes('BUNDLE') ? 'BUNDLE' : 'APK';

    rows.push({
      arch: $(cells[1]).text().trim().toLowerCase(),
      minver: minAndroid($(cells[2]).text()),
      dpi: $(cells[3]).text().trim().toLowerCase(),
      type,
      href,
    });
  });

  for (const { arch, dpi, type } of priorities) {
    const targetArch = arch.toLowerCase();
    const targetDpi = dpi.toLowerCase();

    const matches = rows.filter(
      (row) =>
        row.arch.includes(targetArch) &&
        row.dpi === targetDpi &&
        row.type === type,
    );

    if (matches.length > 0) {
      return matches.reduce((best, row) => (row.minver > best.minver ? row : best)).href;
    }
  }

  const found = rows.map((row) => `${row.arch}/${row.dpi}/${row.type}`).join(', ') || 'none';
  throw new Error(`No matching variant found on APKMirror. Available: ${found}`);
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

module.exports = {
  buildVariantPriorities,
  selectVariant,
  minAndroid,
};
