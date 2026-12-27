'use strict';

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
const { getUptodownUrl, resolveUptodownUrl } = require('../uptodown-downloader');

describe('uptodown-downloader', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.APK_BUILD_ID;
    global.fetch = jest.fn();
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  test('getUptodownUrl returns null when not configured', () => {
    loadConfig.mockReturnValue({ patch_repos: {} });
    expect(getUptodownUrl('com.example.app')).toBeNull();
  });

  test('getUptodownUrl returns configured uptodown_url', () => {
    loadConfig.mockReturnValue({
      patch_repos: {
        'com.example.app': {
          uptodown_url: 'https://example-app.en.uptodown.com/android',
        },
      },
    });
    expect(getUptodownUrl('com.example.app')).toBe(
      'https://example-app.en.uptodown.com/android',
    );
  });

  test('resolveUptodownUrl resolves download URL via direct fetch', async () => {
    loadConfig.mockReturnValue({
      patch_repos: {
        'com.example.app': {
          uptodown_url: 'https://example-app.en.uptodown.com/android',
        },
      },
    });

    const versionsHtml = `
      <div data-url="https://example-app.en.uptodown.com/android/download/12345">
        <span class="version">1.2.3</span>
      </div>
    `;
    const downloadPageHtml = `
      <button id="detail-download-button" data-url="abc123token">Download</button>
    `;

    global.fetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Map(),
        text: async () => versionsHtml,
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Map(),
        text: async () => downloadPageHtml,
      });

    const result = await resolveUptodownUrl('com.example.app', '1.2.3');
    expect(result).toEqual({
      url: 'https://dw.uptodown.net/dwn/abc123token',
      source: 'uptodown',
    });
    expect(fetchFromSolverHtml).not.toHaveBeenCalled();
  });

  test('resolveUptodownUrl falls back to cf-solver on challenge', async () => {
    loadConfig.mockReturnValue({
      patch_repos: {
        'com.example.app': {
          uptodown_url: 'https://example-app.en.uptodown.com/android',
        },
      },
    });

    isChallenge.mockReturnValueOnce(true).mockReturnValueOnce(false);

    global.fetch
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        headers: new Map(),
        text: async () => '<html>Just a moment...</html>',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Map(),
        text: async () =>
          '<button id="detail-download-button" data-url="https://dw.uptodown.net/dwn/direct-token">Download</button>',
      });

    fetchFromSolverHtml.mockResolvedValueOnce({
      html: '<a href="https://example-app.en.uptodown.com/android/download/999">1.2.3</a>',
    });

    const result = await resolveUptodownUrl('com.example.app', '1.2.3');
    expect(fetchFromSolverHtml).toHaveBeenCalledWith(
      'https://example-app.en.uptodown.com/android/versions',
    );
    expect(result).toEqual({
      url: 'https://dw.uptodown.net/dwn/direct-token',
      source: 'uptodown',
    });
  });

  test('resolveUptodownUrl throws when version is missing', async () => {
    loadConfig.mockReturnValue({
      patch_repos: {
        'com.example.app': {
          uptodown_url: 'https://example-app.en.uptodown.com/android',
        },
      },
    });

    global.fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Map(),
      text: async () => '<div data-url="https://example-app.en.uptodown.com/android/download/1"><span class="version">9.9.9</span></div>',
    });

    await expect(resolveUptodownUrl('com.example.app', '1.2.3')).rejects.toThrow(
      /Version 1\.2\.3 not found/,
    );
  });
});
