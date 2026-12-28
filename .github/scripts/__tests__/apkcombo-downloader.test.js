'use strict';

/**
 * @file apkcombo-downloader.test.js
 * @description
 * Unit tests for `.github/scripts/apkcombo-downloader.js`.
 * Covers optional config lookup (`getApkcomboUrl`), direct HTML resolution,
 * mocked Cloudflare solver fallback, missing-version error handling,
 * and an isolated smoke check exercising the real `cf_get.js` integration.
 */

// ---------------------------------------------------------------------------
// Module Mocks (for isolated unit tests)
// ---------------------------------------------------------------------------

jest.mock('../../../src/download/config', () => ({
  loadConfig: jest.fn(),
}));

jest.mock('../cf_get', () => ({
  isChallenge: jest.fn(() => false),
  fetchFromSolverHtml: jest.fn(),
  getImpersonateTargets: jest.fn(() => [{ userAgent: 'MockUA/1.0' }]),
}));

const { loadConfig } = require('../../../src/download/config');
const { isChallenge, fetchFromSolverHtml } = require('../cf_get');
const {
  getApkcomboUrl,
  buildAppBaseUrl,
  resolveApkcomboUrl,
} = require('../apkcombo-downloader');

// ---------------------------------------------------------------------------
// Shared Constants & Helpers
// ---------------------------------------------------------------------------

/** @constant {string} Default app package used across test cases. */
const TEST_PACKAGE_ID = 'com.example.app';

/** @constant {string} Optional configured APKCombo URL override. */
const TEST_BASE_URL = 'https://apkcombo.com/example-app/com.example.app';

/**
 * Build a minimal fetch-like response stub without relying on the global
 * `Response` constructor (keeps ESLint `no-undef` happy on older envs).
 *
 * @param {string} bodyText
 * @param {object} [opts]
 * @param {number} [opts.status=200]
 * @param {Record<string, string>} [opts.headers={}]
 * @returns {object}
 */
function mockResponse(bodyText, { status = 200, headers = {} } = {}) {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => lower[String(name).toLowerCase()] || null,
    },
    text: async () => bodyText,
  };
}

// ---------------------------------------------------------------------------
// Unit Tests (Mocked cf_get.js)
// ---------------------------------------------------------------------------

describe('apkcombo-downloader', () => {
  /** @type {typeof global.fetch} */
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    // Reset queued mockReturnValueOnce overrides so challenge state cannot leak
    // across tests (e.g. from the fallback test into missing-version tests).
    isChallenge.mockReset().mockReturnValue(false);
    fetchFromSolverHtml.mockReset();
    delete process.env.APK_BUILD_ID;
    loadConfig.mockReturnValue({ patch_repos: {} });
    global.fetch = jest.fn();
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  // -------------------------------------------------------------------------
  // Config Lookup & URL Building
  // -------------------------------------------------------------------------

  test('getApkcomboUrl returns null when not configured', () => {
    expect(getApkcomboUrl(TEST_PACKAGE_ID)).toBeNull();
  });

  test('buildAppBaseUrl falls back to packageId when apkcombo_url is omitted', () => {
    expect(buildAppBaseUrl(TEST_PACKAGE_ID)).toBe(
      `https://apkcombo.com/${TEST_PACKAGE_ID}/${TEST_PACKAGE_ID}`,
    );
  });

  test('buildAppBaseUrl prefers configured apkcombo_url override', () => {
    loadConfig.mockReturnValue({
      patch_repos: {
        [TEST_PACKAGE_ID]: { apkcombo_url: `${TEST_BASE_URL}/` },
      },
    });
    expect(buildAppBaseUrl(TEST_PACKAGE_ID)).toBe(TEST_BASE_URL);
  });

  // -------------------------------------------------------------------------
  // Resolution & Fallback (`resolveApkcomboUrl`)
  // -------------------------------------------------------------------------

  test('resolveApkcomboUrl resolves download URL via direct fetch', async () => {
    const versionsHtml = `
      <a href="/example-app/com.example.app/download/phone-1.2.3-apk">v1.2.3 APK</a>
    `;
    const downloadPageHtml = `
      <a class="variant" href="https://apkcombo.com/r2?u=https%3A%2F%2Fcdn.example%2Fapp.apk">Download</a>
    `;

    global.fetch
      .mockResolvedValueOnce(mockResponse(versionsHtml))
      .mockResolvedValueOnce(mockResponse(downloadPageHtml));

    const result = await resolveApkcomboUrl(TEST_PACKAGE_ID, '1.2.3');
    expect(result).toEqual({
      url: 'https://apkcombo.com/r2?u=https%3A%2F%2Fcdn.example%2Fapp.apk',
      source: 'apkcombo',
    });
    expect(fetchFromSolverHtml).not.toHaveBeenCalled();
  });

  test('resolveApkcomboUrl falls back to cf-solver on challenge', async () => {
    isChallenge.mockReturnValueOnce(true);

    global.fetch.mockResolvedValueOnce(
      mockResponse('<html>Just a moment...</html>', { status: 403 }),
    );
    fetchFromSolverHtml.mockResolvedValueOnce({
      html: '<a href="/r2?u=direct-token">1.2.3</a>',
    });

    const result = await resolveApkcomboUrl(TEST_PACKAGE_ID, '1.2.3');
    expect(fetchFromSolverHtml).toHaveBeenCalledWith(
      `https://apkcombo.com/${TEST_PACKAGE_ID}/${TEST_PACKAGE_ID}/old-versions/`,
    );
    expect(result).toEqual({
      url: 'https://apkcombo.com/r2?u=direct-token',
      source: 'apkcombo',
    });
  });

  test('resolveApkcomboUrl throws when version is missing', async () => {
    global.fetch.mockResolvedValueOnce(
      mockResponse('<a href="/example-app/com.example.app/download/9.9.9">v9.9.9 APK</a>'),
    );

    await expect(resolveApkcomboUrl(TEST_PACKAGE_ID, '1.2.3')).rejects.toThrow(
      /Version 1\.2\.3 not found/,
    );
  });
});

// ---------------------------------------------------------------------------
// Smoke Check: Real cf_get.js Integration (Unmocked)
// ---------------------------------------------------------------------------

describe('apkcombo-downloader (real cf_get integration)', () => {
  /** @type {typeof global.fetch} */
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  test('falls back to cf-solver /html using the real cf_get.isChallenge()', async () => {
    const requestedUrls = [];

    global.fetch = jest.fn(async (rawUrl) => {
      const url = String(rawUrl);
      requestedUrls.push(url);

      // 1. Solver /html endpoint (invoked by real cf_get.fetchFromSolverHtml)
      if (url.includes('/html?')) {
        const html = '<a href="https://apkcombo.com/r2?u=smoke-token">1.2.3 APK</a>';
        return mockResponse(html, {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'x-cf-bypasser-final-url': `https://apkcombo.com/${TEST_PACKAGE_ID}/${TEST_PACKAGE_ID}/old-versions/`,
          },
        });
      }

      // 2. Direct APKCombo request returns a Cloudflare challenge page
      return mockResponse('<html><title>Just a moment...</title></html>', {
        status: 403,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cf-mitigated': 'challenge',
        },
      });
    });

    let realResolveApkcomboUrl;
    jest.isolateModules(() => {
      jest.unmock('../cf_get');
      const { loadConfig: isolatedLoadConfig } = require('../../../src/download/config');
      isolatedLoadConfig.mockReturnValue({ patch_repos: {} });
      ({ resolveApkcomboUrl: realResolveApkcomboUrl } = require('../apkcombo-downloader'));
    });

    const result = await realResolveApkcomboUrl(TEST_PACKAGE_ID, '1.2.3');
    expect(result).toEqual({
      url: 'https://apkcombo.com/r2?u=smoke-token',
      source: 'apkcombo',
    });

    expect(requestedUrls.some((u) => u.includes('/old-versions/'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('/html?'))).toBe(true);
  });
});
