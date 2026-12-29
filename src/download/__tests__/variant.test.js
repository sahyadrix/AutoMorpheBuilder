'use strict';

/**
 * @file variant.test.js
 * @description Unit tests for APKMirror variant priority ordering and selection.
 *
 * Priority layout (arch outer loop, DPI inner loop):
 *   0–9   : arm64-v8a (5 DPIs × APK/BUNDLE)
 *   10–19 : universal (5 DPIs × APK/BUNDLE)
 *   20–24 : noarch    (5 DPIs × APK only)
 */

const cheerio = require('../html');
const { buildVariantPriorities, selectVariant, minAndroid } = require('../variant');

// ---------------------------------------------------------------------------
// Test HTML Helpers
// ---------------------------------------------------------------------------

function makeRowHtml(row) {
  return `
    <div class="table-row">
      <div class="table-cell"><a class="accent_color" href="${row.href}">${row.name || ''}</a></div>
      <div class="table-cell">${row.arch}</div>
      <div class="table-cell">${row.minver || 'minver'}</div>
      <div class="table-cell">${row.dpi}</div>
    </div>`;
}

function makePageHtml(rows) {
  return `<html><body><div class="listDetails">${rows.map(makeRowHtml).join('')}</div></body></html>`;
}

// ---------------------------------------------------------------------------
// Test Suites
// ---------------------------------------------------------------------------

describe('download/variant', () => {
  describe('buildVariantPriorities', () => {
    test('preferred_arch nodpi APK is first priority', () => {
      const priorities = buildVariantPriorities('arm64-v8a');
      expect(priorities[0]).toEqual({ arch: 'arm64-v8a', dpi: 'nodpi', type: 'APK' });
    });

    test('universal nodpi APK comes after all arm64-v8a tiers', () => {
      const priorities = buildVariantPriorities('arm64-v8a');
      expect(priorities[10]).toEqual({ arch: 'universal', dpi: 'nodpi', type: 'APK' });
    });

    test('noarch nodpi APK comes after all universal tiers', () => {
      const priorities = buildVariantPriorities('arm64-v8a');
      expect(priorities[20]).toEqual({ arch: 'noarch', dpi: 'nodpi', type: 'APK' });
    });

    test('returns 25 priorities total (5 DPIs × 5 arch/type combos)', () => {
      // arm64-v8a: 10 (5 DPIs × APK + BUNDLE)
      // universal: 10 (5 DPIs × APK + BUNDLE)
      // noarch:     5 (5 DPIs × APK only)
      expect(buildVariantPriorities('arm64-v8a')).toHaveLength(25);
    });

    test('order within preferred arch walks DPI tiers from nodpi to 120-640dpi', () => {
      const priorities = buildVariantPriorities('arm64-v8a');
      const firstTwoDpiTiers = priorities.slice(0, 4);

      expect(firstTwoDpiTiers).toEqual([
        { arch: 'arm64-v8a', dpi: 'nodpi', type: 'APK' },
        { arch: 'arm64-v8a', dpi: 'nodpi', type: 'BUNDLE' },
        { arch: 'arm64-v8a', dpi: '120-640dpi', type: 'APK' },
        { arch: 'arm64-v8a', dpi: '120-640dpi', type: 'BUNDLE' },
      ]);
    });

    test('outer loop is architecture', () => {
      const priorities = buildVariantPriorities('arm64-v8a');
      // Index 10 starts the universal arch block after all 10 arm64-v8a entries.
      expect(priorities[10]).toEqual({ arch: 'universal', dpi: 'nodpi', type: 'APK' });
    });
  });

  describe('selectVariant', () => {
    test('returns the first priority that matches a row', () => {
      const html = makePageHtml([
        { arch: 'arm64-v8a', dpi: 'nodpi', type: 'APK', href: '/apk/arm64-apk-nodpi/' },
        { arch: 'arm64-v8a', dpi: 'nodpi', type: 'BUNDLE', href: '/apk/arm64-bundle-nodpi/' },
      ]);
      const $ = cheerio.load(html);
      const priorities = buildVariantPriorities('arm64-v8a');

      // The nodpi APK is priority 0 and exists in the table, so it wins first.
      expect(selectVariant($, priorities)).toBe('/apk/arm64-apk-nodpi/');
    });

    test('falls through to a later priority when earlier ones are missing', () => {
      const html = makePageHtml([
        // Only one row available: universal bundle at nodpi.
        { arch: 'universal', dpi: 'nodpi', type: 'BUNDLE', href: '/apk/universal-bundle-nodpi/' },
      ]);
      const $ = cheerio.load(html);
      const priorities = buildVariantPriorities('arm64-v8a');

      expect(selectVariant($, priorities)).toBe('/apk/universal-bundle-nodpi/');
    });

    test('throws with the available variants when nothing matches', () => {
      const html = makePageHtml([
        { arch: 'x86', dpi: 'nodpi', type: 'APK', href: '/apk/x86-apk/' },
      ]);
      const $ = cheerio.load(html);

      expect(() => selectVariant($, buildVariantPriorities('arm64-v8a'))).toThrow(
        /No matching variant found on APKMirror\. Available: x86\/nodpi\/APK/,
      );
    });

    test('skips anchor-only links (href contains #)', () => {
      const html = makePageHtml([
        // Per the implementation, href.includes('#') is skipped.
        { arch: 'arm64-v8a', dpi: 'nodpi', type: 'APK', href: '#sidebar' },
      ]);
      const $ = cheerio.load(html);

      expect(() => selectVariant($, buildVariantPriorities('arm64-v8a'))).toThrow(
        /Available: none/,
      );
    });

    test('BUNDLE is detected from the row label even when no href text contains the word', () => {
      const html = makePageHtml([
        { name: 'APK + bundle', arch: 'arm64-v8a', dpi: 'nodpi', type: 'BUNDLE', href: '/apk/arm64-bundle/' },
      ]);
      const $ = cheerio.load(html);

      // After falling through the APK slots, the BUNDLE slot picks it up.
      expect(selectVariant($, buildVariantPriorities('arm64-v8a'))).toBe('/apk/arm64-bundle/');
    });
  });

  describe('minimum Android version', () => {
    test('minAndroid reads APKMirror cells', () => {
      expect(minAndroid('Android 9.0+')).toBe(9);
      expect(minAndroid('Android 11+')).toBe(11);
      expect(minAndroid('Android 12L+')).toBeGreaterThan(12);
      expect(minAndroid('Android 12L+')).toBeLessThan(13);
      expect(minAndroid('minver')).toBe(0);
    });

    test('the highest minimum wins among rows of the same priority', () => {
      const html = makePageHtml([
        { arch: 'arm64-v8a', dpi: 'nodpi', minver: 'Android 9.0+', href: '/apk/old/' },
        { arch: 'arm64-v8a', dpi: 'nodpi', minver: 'Android 11+', href: '/apk/new/' },
        { arch: 'arm64-v8a', dpi: 'nodpi', minver: 'Android 10+', href: '/apk/mid/' },
      ]);

      expect(selectVariant(cheerio.load(html), buildVariantPriorities('arm64-v8a'))).toBe('/apk/new/');
    });

    test('priority order still beats minimum Android', () => {
      const html = makePageHtml([
        { arch: 'universal', dpi: 'nodpi', minver: 'Android 14+', href: '/apk/universal/' },
        { arch: 'arm64-v8a', dpi: 'nodpi', minver: 'Android 9.0+', href: '/apk/arm64/' },
      ]);

      expect(selectVariant(cheerio.load(html), buildVariantPriorities('arm64-v8a'))).toBe('/apk/arm64/');
    });
  });
});
