'use strict';

/**
 * .github/scripts/__tests__/fetch-app-icons.test.js
 *
 * Unit tests for the 4-tier icon resolver and Google Play Store icon fetcher.
 *
 * Sections covered:
 *   1. Original stock package ID resolution and slug validation.
 *   2. Play Store `og:image` extraction and URL normalization.
 *   3. HTTP icon download validation and error handling.
 *   4. Resolution priority order (repo cache before Google Play).
 */

/* ------------------------------------------------------------------ */
/* Imports                                                             */
/* ------------------------------------------------------------------ */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  originalPackageFor,
  assertSafeSlug,
  findCachedIcon,
  extractPlayStoreIconUrl,
  fetchPlayStoreIcon,
  ensureAppIcons,
} = require('../fetch-app-icons');

/* ------------------------------------------------------------------ */
/* Package ID resolution and slug validation                           */
/* ------------------------------------------------------------------ */

describe('originalPackageFor', () => {
  test('prefers source_package for cloned/repackaged apps', () => {
    expect(originalPackageFor('com.google.android.apps.photos.x0r', {
      source_package: 'com.google.android.apps.photos',
    })).toBe('com.google.android.apps.photos');
  });

  test('falls back to packageId when source_package is omitted', () => {
    expect(originalPackageFor('com.google.android.youtube', { name: 'youtube' })).toBe(
      'com.google.android.youtube',
    );
  });
});

describe('assertSafeSlug', () => {
  test('accepts valid slugs and rejects traversal/invalid names', () => {
    expect(assertSafeSlug('image-date-fixer')).toBe('image-date-fixer');
    expect(() => assertSafeSlug('../evil')).toThrow(/Unsafe icon slug/);
    expect(() => assertSafeSlug('foo/bar')).toThrow(/Unsafe icon slug/);
  });
});

/* ------------------------------------------------------------------ */
/* Play Store icon URL extraction and download                         */
/* ------------------------------------------------------------------ */

describe('extractPlayStoreIconUrl', () => {
  test('extracts og:image from googleusercontent.com and normalizes size to =s96', () => {
    const html = '<meta property="og:image" content="https://play-lh.googleusercontent.com/abc123=w512-h512-rw">';
    expect(extractPlayStoreIconUrl(html)).toBe('https://play-lh.googleusercontent.com/abc123=s96');
  });

  test('handles reversed attribute order and &amp; escaping', () => {
    const html = '<meta content="https://play-lh.googleusercontent.com/xyz?a=1&amp;b=2" property="og:image">';
    expect(extractPlayStoreIconUrl(html)).toBe('https://play-lh.googleusercontent.com/xyz=s96');
  });

  test('rejects non-https and non-googleusercontent hosts', () => {
    expect(extractPlayStoreIconUrl('<meta property="og:image" content="http://play-lh.googleusercontent.com/abc">')).toBeNull();
    expect(extractPlayStoreIconUrl('<meta property="og:image" content="https://evil.example/icon.png">')).toBeNull();
    expect(extractPlayStoreIconUrl('<html></html>')).toBeNull();
  });
});

describe('fetchPlayStoreIcon', () => {
  test('downloads and validates image response', async () => {
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(url);
      if (new URL(url).hostname === 'play.google.com') {
        return {
          ok: true,
          text: async () => '<meta property="og:image" content="https://play-lh.googleusercontent.com/icon123=s512">',
        };
      }
      return {
        ok: true,
        headers: { get: () => 'image/png' },
        arrayBuffer: async () => pngBytes,
      };
    };

    const result = await fetchPlayStoreIcon('com.example.app', { fetchImpl });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('id=com.example.app');
    expect(calls[1]).toBe('https://play-lh.googleusercontent.com/icon123=s96');
    expect(result.ext).toBe('.png');
    expect(result.mimeType).toBe('image/png');
    expect(result.buffer.equals(pngBytes)).toBe(true);
  });

  test('returns null cleanly on 404 or non-image content type', async () => {
    const res404 = await fetchPlayStoreIcon('com.missing.app', {
      fetchImpl: async () => ({ ok: false }),
    });
    expect(res404).toBeNull();

    const resHtml = await fetchPlayStoreIcon('com.bad.mime', {
      fetchImpl: async (url) => {
        if (new URL(url).hostname === 'play.google.com') {
          return {
            ok: true,
            text: async () => '<meta property="og:image" content="https://play-lh.googleusercontent.com/bad">',
          };
        }
        return {
          ok: true,
          headers: { get: () => 'text/html' },
          arrayBuffer: async () => Buffer.from('nope'),
        };
      },
    });
    expect(resHtml).toBeNull();
  });
});

/* ------------------------------------------------------------------ */
/* Resolution priority order                                           */
/* ------------------------------------------------------------------ */

describe('ensureAppIcons priority order', () => {
  test('prefers repo cache over Google Play unless refresh=true', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'icons-test-'));
    try {
      const cachedBytes = Buffer.from([1, 2, 3, 4]);
      const freshBytes = Buffer.from([9, 8, 7, 6]);
      fs.writeFileSync(path.join(dir, 'youtube.png'), cachedBytes);

      let fetchCalls = 0;
      const fetchImpl = async (url) => {
        fetchCalls++;
        if (new URL(url).hostname === 'play.google.com') {
          return {
            ok: true,
            text: async () => '<meta property="og:image" content="https://play-lh.googleusercontent.com/yt">',
          };
        }
        return {
          ok: true,
          headers: { get: () => 'image/png' },
          arrayBuffer: async () => freshBytes,
        };
      };

      const cfg = { patch_repos: { 'com.google.android.youtube': { name: 'youtube' } } };
      const first = await ensureAppIcons(cfg, dir, { fetchMissing: true, fetchImpl });
      expect(fetchCalls).toBe(0);
      expect(first.get('youtube').source).toBe('cache');
      expect(first.get('youtube').buffer.equals(cachedBytes)).toBe(true);

      const refreshed = await ensureAppIcons(cfg, dir, { refresh: true, fetchImpl });
      expect(fetchCalls).toBe(2);
      expect(refreshed.get('youtube').source).toBe('playstore');
      expect(findCachedIcon(dir, 'youtube').buffer.equals(freshBytes)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
