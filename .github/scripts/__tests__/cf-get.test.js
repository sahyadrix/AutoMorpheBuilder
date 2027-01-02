'use strict';

/**
 * @file cf-get.test.js
 * @description
 * Unit tests for `.github/scripts/cf_get.js`.
 * Covers browser profile targets, Cloudflare challenge detection,
 * cookie attribute parsing/filtering (`Secure`, `Max-Age`, `Expires`),
 * single-attempt solver guard in `downloadFile()`, and empty-chunk
 * safety for HTML interstitial probing.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const {
  CookieJar,
  HttpSession,
  isChallenge,
  getImpersonateTargets,
  downloadFile,
} = require('../cf_get');

// ---------------------------------------------------------------------------
// Test Helpers
// ---------------------------------------------------------------------------

/** @type {typeof global.fetch} */
const originalFetch = global.fetch;

/**
 * Build a minimal fetch-like `Response` stub for unit testing.
 *
 * @param {object} opts
 * @param {number} [opts.status=200]
 * @param {string} [opts.url='https://example.com/']
 * @param {Record<string, string>} [opts.headers={}]
 * @param {string[]} [opts.setCookies=[]]
 * @param {ReadableStream<Uint8Array>|null} [opts.body=null]
 * @returns {object}
 */
function mockResponse({
  status = 200,
  url = 'https://example.com/',
  headers = {},
  setCookies = [],
  body = null,
} = {}) {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
  );
  return {
    status,
    url,
    body,
    headers: {
      get: (name) => lower[String(name).toLowerCase()] || null,
      getSetCookie: () => setCookies,
    },
    text: async () => '',
    json: async () => ({}),
  };
}

// ---------------------------------------------------------------------------
// Test Suite
// ---------------------------------------------------------------------------

describe('cf_get', () => {
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // Browser Profiles & Challenge Detection
  // -------------------------------------------------------------------------

  test('getImpersonateTargets returns a non-empty array with userAgent strings', () => {
    const targets = getImpersonateTargets();
    expect(Array.isArray(targets)).toBe(true);
    expect(targets.length).toBeGreaterThan(0);
    expect(typeof targets[0].userAgent).toBe('string');
    expect(targets[0].userAgent.length).toBeGreaterThan(0);
  });

  test('isChallenge detects Cloudflare 403 / interstitial pages', () => {
    expect(isChallenge(403, '<html><title>Just a moment...</title></html>', {})).toBe(true);
    expect(isChallenge(503, '<div>Checking your browser before accessing</div>', {})).toBe(true);
  });

  test('isChallenge returns false for normal 200 OK HTML pages', () => {
    expect(isChallenge(200, '<html><body><h1>App Versions</h1></body></html>', {})).toBe(false);
  });

  test('isChallenge does not reject large 200 OK pages with embedded Turnstile scripts', () => {
    const padding = 'x'.repeat(60_000);
    const html = `<html><head><title>Download NotiAlarm</title></head><body><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>${padding}</body></html>`;
    expect(isChallenge(200, html, {})).toBe(false);
    expect(isChallenge(200, '<html><head><title>Just a moment...</title></head><body>' + padding + '</body></html>', {})).toBe(true);
  });

  // -------------------------------------------------------------------------
  // CookieJar & HttpSession Attribute Parsing
  // -------------------------------------------------------------------------

  test('HttpSession parses Secure, Max-Age, and Expires from Set-Cookie', async () => {
    const futureDate = new Date(Date.now() + 3600 * 1000).toUTCString();
    global.fetch = jest.fn(async () =>
      mockResponse({
        url: 'https://example.com/page',
        setCookies: [
          'sec_tok=abc; Path=/; Secure; Max-Age=600',
          `exp_tok=xyz; Path=/; Expires=${futureDate}`,
          'old_tok=dead; Path=/; Max-Age=0',
        ],
      })
    );

    const session = new HttpSession('TestUA/1.0');
    await session.get('https://example.com/page');

    const sec = session.jar.cookies.find((c) => c.name === 'sec_tok');
    const exp = session.jar.cookies.find((c) => c.name === 'exp_tok');
    expect(sec.secure).toBe(true);
    expect(sec.expires).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(exp.expires).toBeGreaterThan(Math.floor(Date.now() / 1000));

    // Secure cookie should be included on HTTPS and omitted on HTTP.
    expect(session.jar.toHeaderString('https://example.com/page')).toContain('sec_tok=abc');
    expect(session.jar.toHeaderString('http://example.com/page')).not.toContain('sec_tok=abc');
    expect(session.jar.toHeaderString('http://example.com/page')).toContain('exp_tok=xyz');
  });

  test('CookieJar drops expired cookies when building Cookie headers', () => {
    const jar = new CookieJar();
    const pastSec = Math.floor(Date.now() / 1000) - 60;
    const futureSec = Math.floor(Date.now() / 1000) + 60;

    jar.set('stale', '1', { domain: 'example.com', expires: pastSec });
    jar.set('fresh', '2', { domain: 'example.com', expires: futureSec });

    const header = jar.toHeaderString('https://example.com/');
    expect(header).toBe('fresh=2');
  });

  // -------------------------------------------------------------------------
  // downloadFile() Guards
  // -------------------------------------------------------------------------

  test('downloadFile calls the CF solver only once when all targets hit a challenge', async () => {
    let solverCalls = 0;
    global.fetch = jest.fn(async (url) => {
      if (String(url).includes('/cookies')) {
        solverCalls += 1;
        return mockResponse({ status: 500, url: String(url) });
      }
      return mockResponse({
        status: 403,
        url: String(url),
        headers: { 'cf-mitigated': 'challenge' },
      });
    });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-get-test-'));
    const dest = path.join(tmpDir, 'app.apk');
    try {
      const ok = await downloadFile('https://example.com/app.apk', dest);
      expect(ok).toBe(false);
      expect(solverCalls).toBe(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('downloadFile still rejects HTML interstitials after an empty leading chunk', async () => {
    global.fetch = jest.fn(async () => {
      const stream = Readable.toWeb(
        Readable.from([Buffer.alloc(0), Buffer.from('<!DOCTYPE html><html>blocked</html>')])
      );
      return mockResponse({
        status: 200,
        url: 'https://example.com/app.apk',
        headers: { 'content-type': 'application/octet-stream' },
        body: stream,
      });
    });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-get-test-'));
    const dest = path.join(tmpDir, 'app.apk');
    try {
      const ok = await downloadFile('https://example.com/app.apk', dest);
      expect(ok).toBe(false);
      expect(fs.existsSync(dest)).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
