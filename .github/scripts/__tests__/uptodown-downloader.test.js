'use strict';

/**
 * @file uptodown-downloader.test.js
 * @description
 * Unit tests for `.github/scripts/uptodown-downloader.js`.
 * Covers config lookup (`getUptodownUrl`), dynamic app discovery
 * (`parseSearchBaseUrl`, `discoverUptodownUrl`), direct HTML resolution,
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
  getUptodownUrl,
  buildSearchUrl,
  isValidUptodownDownloadToken,
  parseSearchBaseUrl,
  discoverUptodownUrl,
  resolveUptodownUrl,
} = require('../uptodown-downloader');

// ---------------------------------------------------------------------------
// Shared Constants & Helpers
// ---------------------------------------------------------------------------

/** @constant {string} Default app package used across test cases. */
const TEST_PACKAGE_ID = 'com.example.app';

/** @constant {string} Default Uptodown base URL used across test cases. */
const TEST_BASE_URL = 'https://example-app.en.uptodown.com/android';

/**
 * Stub `loadConfig` to return a single configured Uptodown entry.
 *
 * @param {string} [uptodownUrl=TEST_BASE_URL]
 */
function mockConfiguredApp(uptodownUrl = TEST_BASE_URL) {
  loadConfig.mockReturnValue({
    patch_repos: {
      [TEST_PACKAGE_ID]: { uptodown_url: uptodownUrl },
    },
  });
}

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

describe('uptodown-downloader', () => {
  /** @type {typeof global.fetch} */
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.APK_BUILD_ID;
    global.fetch = jest.fn();
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  // -------------------------------------------------------------------------
  // Config Lookup (`getUptodownUrl`)
  // -------------------------------------------------------------------------

  test('getUptodownUrl returns null when not configured', () => {
    loadConfig.mockReturnValue({ patch_repos: {} });
    expect(getUptodownUrl(TEST_PACKAGE_ID)).toBeNull();
  });

  test('getUptodownUrl returns configured uptodown_url', () => {
    mockConfiguredApp();
    expect(getUptodownUrl(TEST_PACKAGE_ID)).toBe(TEST_BASE_URL);
  });

  // -------------------------------------------------------------------------
  // Dynamic Discovery (`parseSearchBaseUrl` & `discoverUptodownUrl`)
  // -------------------------------------------------------------------------

  test('parseSearchBaseUrl prefers exact packageId match over first result', () => {
    const searchHtml = `
      <div class="item">
        <a href="https://generic-app.en.uptodown.com/android">Generic App</a>
      </div>
      <div class="item">
        <a href="${TEST_BASE_URL}">Example App</a>
        <span>${TEST_PACKAGE_ID}</span>
      </div>
    `;
    expect(parseSearchBaseUrl(searchHtml, TEST_PACKAGE_ID)).toBe(TEST_BASE_URL);
  });

  test('parseSearchBaseUrl ignores Uptodown store links like uptodown-android', () => {
    const searchHtml = `
      <header>
        <a href="https://uptodown-android.en.uptodown.com/android">Uptodown App Store</a>
        <a href="https://uptodown-app-store.en.uptodown.com/android">Store</a>
      </header>
      <div class="item">
        <a href="${TEST_BASE_URL}">Example App</a>
      </div>
    `;
    expect(parseSearchBaseUrl(searchHtml, TEST_PACKAGE_ID)).toBe(TEST_BASE_URL);
  });

  test('parseSearchBaseUrl falls back to first Uptodown link when no exact match', () => {
    const searchHtml = `
      <div class="item">
        <a href="https://first-result.en.uptodown.com/android/versions">First Result</a>
      </div>
    `;
    expect(parseSearchBaseUrl(searchHtml, TEST_PACKAGE_ID)).toBe(
      'https://first-result.en.uptodown.com/android',
    );
  });

  test('parseSearchBaseUrl returns null when no Uptodown links exist', () => {
    expect(parseSearchBaseUrl('<html><body>No results</body></html>', TEST_PACKAGE_ID)).toBeNull();
  });

  test('parseSearchBaseUrl skips unrelated trending apps when query is provided', () => {
    const searchHtml = `
      <nav>
        <a href="https://capcut.en.uptodown.com/android">CapCut</a>
      </nav>
      <div class="item">
        <a href="https://image-and-video-date-fixer.en.uptodown.com/android">Image &amp; Video Date Fixer</a>
      </div>
    `;
    expect(
      parseSearchBaseUrl(searchHtml, 'eu.duong.imagedatefixer', 'image-date-fixer'),
    ).toBe('https://image-and-video-date-fixer.en.uptodown.com/android');

    const onlyTrending = '<nav><a href="https://capcut.en.uptodown.com/android">CapCut</a></nav>';
    expect(
      parseSearchBaseUrl(onlyTrending, 'eu.duong.imagedatefixer', 'image-date-fixer'),
    ).toBeNull();
  });

  test('buildSearchUrl uses ?query= parameter', () => {
    expect(buildSearchUrl('com.example.app'))
      .toBe('https://en.uptodown.com/android/search?query=com.example.app');
  });

  test('isValidUptodownDownloadToken rejects truncated apps/games placeholders', () => {
    expect(isValidUptodownDownloadToken('apps')).toBe(false);
    expect(isValidUptodownDownloadToken('games')).toBe(false);
    expect(isValidUptodownDownloadToken('https://dw.uptodown.net/dwn/apps')).toBe(false);
    expect(isValidUptodownDownloadToken('abc123token')).toBe(true);
    expect(isValidUptodownDownloadToken('https://dw.uptodown.net/dwn/validtoken123')).toBe(true);
  });

  test('discoverUptodownUrl searches by packageId and falls back to app name', async () => {
    global.fetch
      .mockResolvedValueOnce(mockResponse('<html>No results</html>'))
      .mockResolvedValueOnce(
        mockResponse(`<div class="item"><a href="${TEST_BASE_URL}">Example App</a></div>`),
      );

    const found = await discoverUptodownUrl(TEST_PACKAGE_ID, 'Example App');
    expect(found).toBe(TEST_BASE_URL);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(global.fetch.mock.calls[0][0]).toContain(encodeURIComponent(TEST_PACKAGE_ID));
    expect(global.fetch.mock.calls[1][0]).toContain(encodeURIComponent('Example App'));
  });

  // -------------------------------------------------------------------------
  // Resolution & Fallback (`resolveUptodownUrl`)
  // -------------------------------------------------------------------------

  test('resolveUptodownUrl resolves download URL via direct fetch', async () => {
    mockConfiguredApp();

    const versionsHtml = `
      <div data-url="${TEST_BASE_URL}/download/12345">
        <span class="version">1.2.3</span>
      </div>
    `;
    const downloadPageHtml = `
      <button id="detail-download-button" data-url="abc123token">Download</button>
    `;

    global.fetch
      .mockResolvedValueOnce(mockResponse(versionsHtml))
      .mockResolvedValueOnce(mockResponse(downloadPageHtml));

    const result = await resolveUptodownUrl(TEST_PACKAGE_ID, '1.2.3');
    expect(result).toEqual({
      url: 'https://dw.uptodown.net/dwn/abc123token',
      source: 'uptodown',
    });
    expect(fetchFromSolverHtml).not.toHaveBeenCalled();
  });

  test('resolveUptodownUrl discovers URL dynamically when uptodown_url is omitted', async () => {
    loadConfig.mockReturnValue({ patch_repos: {} });

    const searchHtml = `<div class="item"><a href="${TEST_BASE_URL}">${TEST_PACKAGE_ID}</a></div>`;
    const versionsHtml = `<div data-url="${TEST_BASE_URL}/download/12345"><span class="version">1.2.3</span></div>`;
    const downloadPageHtml = '<button id="detail-download-button" data-url="abc123token">Download</button>';

    global.fetch
      .mockResolvedValueOnce(mockResponse(searchHtml))
      .mockResolvedValueOnce(mockResponse(versionsHtml))
      .mockResolvedValueOnce(mockResponse(downloadPageHtml));

    const result = await resolveUptodownUrl(TEST_PACKAGE_ID, '1.2.3');
    expect(result).toEqual({
      url: 'https://dw.uptodown.net/dwn/abc123token',
      source: 'uptodown',
    });
  });

  test('resolveUptodownUrl throws when neither config nor search locates app', async () => {
    loadConfig.mockReturnValue({ patch_repos: {} });
    global.fetch.mockResolvedValueOnce(mockResponse('<html><body>No results</body></html>'));

    await expect(resolveUptodownUrl(TEST_PACKAGE_ID, '1.2.3')).rejects.toThrow(
      /Could not locate Uptodown page/,
    );
  });

  test('resolveUptodownUrl falls back to cf-solver on challenge', async () => {
    mockConfiguredApp();
    isChallenge.mockReturnValueOnce(true).mockReturnValueOnce(false);

    global.fetch
      .mockResolvedValueOnce(mockResponse('<html>Just a moment...</html>', { status: 403 }))
      .mockResolvedValueOnce(
        mockResponse(
          '<button id="detail-download-button" data-url="https://dw.uptodown.net/dwn/direct-token">Download</button>',
        ),
      );

    fetchFromSolverHtml.mockResolvedValueOnce({
      html: `<a href="${TEST_BASE_URL}/download/999">1.2.3</a>`,
    });

    const result = await resolveUptodownUrl(TEST_PACKAGE_ID, '1.2.3');
    expect(fetchFromSolverHtml).toHaveBeenCalledWith(`${TEST_BASE_URL}/versions`);
    expect(result).toEqual({
      url: 'https://dw.uptodown.net/dwn/direct-token',
      source: 'uptodown',
    });
  });

  test('resolveUptodownUrl throws when version is missing', async () => {
    mockConfiguredApp();

    global.fetch.mockResolvedValueOnce(
      mockResponse(
        `<div data-url="${TEST_BASE_URL}/download/1"><span class="version">9.9.9</span></div>`,
      ),
    );

    await expect(resolveUptodownUrl(TEST_PACKAGE_ID, '1.2.3')).rejects.toThrow(
      /Version 1\.2\.3 not found/,
    );
  });
});

// ---------------------------------------------------------------------------
// Smoke Check: Real cf_get.js Integration (Unmocked)
// ---------------------------------------------------------------------------

describe('uptodown-downloader (real cf_get integration)', () => {
  /** @type {typeof global.fetch} */
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  test('falls back to cf-solver /html using the real cf_get.isChallenge()', async () => {
    const requestedUrls = [];

    // Stub global.fetch so the direct request hits a Cloudflare challenge
    // and the solver /html endpoint returns usable Uptodown HTML.
    global.fetch = jest.fn(async (rawUrl) => {
      const url = String(rawUrl);
      requestedUrls.push(url);

      // 1. Solver /html endpoint (invoked by real cf_get.fetchFromSolverHtml)
      if (url.includes('/html?')) {
        const target = new URL(url).searchParams.get('url') || '';
        const html = target.endsWith('/versions')
          ? `<div data-url="${TEST_BASE_URL}/download/12345"><span class="version">1.2.3</span></div>`
          : '<button id="detail-download-button" data-url="abc123token">Download</button>';

        return mockResponse(html, {
          status: 200,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'x-cf-bypasser-final-url': target,
          },
        });
      }

      // 2. Direct Uptodown request returns a Cloudflare challenge page
      return mockResponse('<html><title>Just a moment...</title></html>', {
        status: 403,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cf-mitigated': 'challenge',
        },
      });
    });

    // Load uptodown-downloader with the real cf_get module (unmocked) in isolation.
    let realResolveUptodownUrl;
    jest.isolateModules(() => {
      jest.unmock('../cf_get');
      const { loadConfig: isolatedLoadConfig } = require('../../../src/download/config');
      isolatedLoadConfig.mockReturnValue({
        patch_repos: {
          [TEST_PACKAGE_ID]: { uptodown_url: TEST_BASE_URL },
        },
      });
      ({ resolveUptodownUrl: realResolveUptodownUrl } = require('../uptodown-downloader'));
    });

    const result = await realResolveUptodownUrl(TEST_PACKAGE_ID, '1.2.3');
    expect(result).toEqual({
      url: 'https://dw.uptodown.net/dwn/abc123token',
      source: 'uptodown',
    });

    // Verify both the direct request and the solver /html fallback were hit.
    expect(requestedUrls.some((u) => u.includes('/versions'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('/html?'))).toBe(true);
  });
});
