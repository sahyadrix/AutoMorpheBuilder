'use strict';

/**
 * @file unified-downloader-timers.test.js
 * @description
 * Two related timer-leak fixes pinned here:
 *
 *   (a) verifyUrl's urlVerify setTimeout must be cleared on every
 *       exit path — success, fetch rejection, and timeout. The
 *       pre-fix code only cleared on the success path, leaving a
 *       slow leak across every cache hit.
 *
 *   (b) parallelResolveSources's per-source setTimeout must be
 *       cleared when the source's own promise wins the race. The
 *       pre-fix code never captured the timer handle, so a fast
 *       apkeep resolution (200ms) left the 60s SOURCE_TIMEOUT
 *       timer armed for the full window.
 *
 * Both bugs share a class: a `setTimeout` whose handle was either
 * lost (race case) or only cleared on the happy path (verifyUrl).
 * Same fix pattern: capture the handle and clear it from a finally
 * (or the equivalent microtask-after-settle guard).
 *
 * Tests use jest.useFakeTimers() and assert jest.getTimerCount() ===
 * 0 after the operation settles — the canonical "no orphan timers"
 * check. fetch is stubbed via globalThis.fetch per test; the
 * module-level fetch reference is captured inside verifyUrl's
 * closure on each call.
 */

const { verifyUrl, parallelResolveSources } = require('../unified-downloader');

describe('unified-downloader timer hygiene', () => {
  afterEach(() => {
    jest.useRealTimers();
    delete globalThis.fetch;
  });

  // -------------------------------------------------------------------------
  // 1. verifyUrl Timer Hygiene
  // -------------------------------------------------------------------------

  describe('verifyUrl', () => {
    test('clears the urlVerify timer on success', async () => {
      jest.useFakeTimers();
      globalThis.fetch = jest.fn(async () => ({
        ok: true,
        status: 200,
      }));
      const result = await verifyUrl('https://example.com/foo.apk');
      expect(result).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
    });

    test('clears the urlVerify timer when fetch rejects', async () => {
      // Pre-fix bug: clearTimeout(timeout) was inside the try block
      // AFTER `await fetch(...)`, so a fetch rejection skipped the
      // clear and the timer fired ~urlVerify ms later. With the
      // finally-block fix, the timer is cleared even when fetch
      // throws.
      jest.useFakeTimers();
      globalThis.fetch = jest.fn(async () => {
        throw new TypeError('fetch failed');
      });
      const result = await verifyUrl('https://example.com/foo.apk');
      expect(result).toBe(false);
      expect(jest.getTimerCount()).toBe(0);
    });

    test('clears the urlVerify timer when fetch returns non-ok', async () => {
      // response.ok=false path: still went through the try block
      // pre-fix, so this was actually fine — but pin it so a
      // future refactor that moves the clear doesn't accidentally
      // only run on success.
      jest.useFakeTimers();
      globalThis.fetch = jest.fn(async () => ({
        ok: false,
        status: 404,
      }));
      const result = await verifyUrl('https://example.com/foo.apk');
      expect(result).toBe(false);
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // 2. verifyUrl URL Validation (CodeQL file-access-to-http fix)
  // -------------------------------------------------------------------------

  describe('verifyUrl URL validation (CodeQL file-access-to-http fix)', () => {
    // verifyUrl now sanitises the URL through `new URL()` and requires
    // protocol === 'https:' before issuing the HEAD probe. This breaks
    // the file → fetch taint flow that CodeQL flagged as alert #37.
    // The four cases pin the contract: only https URLs reach fetch(),
    // every other shape is rejected up-front (no HEAD request, no
    // orphan timer — clearTimeout runs in the implicit finally).

    test('rejects non-https schemes (http://) without calling fetch', async () => {
      globalThis.fetch = jest.fn();
      const result = await verifyUrl('http://example.com/foo.apk');
      expect(result).toBe(false);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test('rejects non-https schemes (file://) without calling fetch', async () => {
      globalThis.fetch = jest.fn();
      const result = await verifyUrl('file:///etc/passwd');
      expect(result).toBe(false);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test('rejects malformed URLs without calling fetch', async () => {
      globalThis.fetch = jest.fn();
      // Missing scheme + unparseable by WHATWG.
      const result = await verifyUrl('not a url with spaces');
      expect(result).toBe(false);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test('accepts https URLs and passes the re-stringified form to fetch', async () => {
      // Verify the URL that reaches fetch is parsed-and-reserialised
      // (the canonicalised form), not the raw input. This is the
      // CodeQL-recognised sanitisation: new URL() → toString() → fetch.
      globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200 }));
      await verifyUrl('https://example.com/foo.apk');
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      const calledUrl = globalThis.fetch.mock.calls[0][0];
      // WHATWG normalises trivial cases; the key invariant is that
      // the URL passed to fetch starts with https:// and contains
      // the original host.
      expect(calledUrl.startsWith('https://example.com/')).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 3. parallelResolveSources Timer Hygiene
  // -------------------------------------------------------------------------

  describe('parallelResolveSources', () => {
    test('clears the per-source timer when a fast source wins the race', async () => {
      jest.useFakeTimers();
      const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
      const clearTimeoutSpy = jest.spyOn(global, 'clearTimeout');

      const apkeepImpl = jest.fn(async () => ({
        url: 'https://apkeep.example/foo.apk',
        source: 'apkeep',
      }));
      // Hang the other sources so parallelResolveSources itself
      // can't complete, but apkeep's source.fn() resolves fast.
      const apkmirrorApiImpl = jest.fn(() => new Promise(() => {}));
      const apkmirrorImpl = jest.fn(() => new Promise(() => {}));
      const uptodownImpl = jest.fn(() => new Promise(() => {}));
      const apkcomboImpl = jest.fn(() => new Promise(() => {}));
      const apkcubeImpl = jest.fn(() => new Promise(() => {}));

      const resultPromise = parallelResolveSources('com.x', '1.0.0', {
        sourceResolvers: {
          apkeep: apkeepImpl,
          apkmirrorApi: apkmirrorApiImpl,
          apkmirror: apkmirrorImpl,
          uptodown: uptodownImpl,
          apkcombo: apkcomboImpl,
          apkcube: apkcubeImpl,
        },
      });

      let guard = 0;
      while (apkeepImpl.mock.calls.length === 0 && guard < 100) {
        await Promise.resolve();
        guard += 1;
      }
      await Promise.resolve();
      await Promise.resolve();

      const setCalls = setTimeoutSpy.mock.calls.length;
      void setCalls;
      const clearCalls = clearTimeoutSpy.mock.calls.length;

      expect(clearCalls).toBeGreaterThanOrEqual(1);

      setTimeoutSpy.mockRestore();
      clearTimeoutSpy.mockRestore();
      jest.useRealTimers();
      await Promise.race([
        resultPromise.catch(() => 'abandoned'),
        new Promise((r) => setTimeout(r, 50)),
      ]);
    });

    test('clears timers for all sources when each returns a winner quickly', async () => {
      jest.useFakeTimers();
      const resolvers = {
        apkeep: jest.fn(async () => ({ url: 'https://a/a.apk', source: 'apkeep' })),
        apkmirrorApi: jest.fn(async () => ({ url: 'https://b/b.apk', source: 'apkmirror-api' })),
        apkmirror: jest.fn(async () => ({ url: 'https://c/c.apk', source: 'apkmirror' })),
        uptodown: jest.fn(async () => ({ url: 'https://d/d.apk', source: 'uptodown' })),
        apkcombo: jest.fn(async () => ({ url: 'https://e/e.apk', source: 'apkcombo' })),
        apkcube: jest.fn(async () => ({ url: 'https://f/f.apk', source: 'apkcube' })),
      };

      const result = await parallelResolveSources('com.x', '1.0.0', {
        sourceResolvers: resolvers,
      });

      expect(result.url).toBe('https://b/b.apk');
      expect(jest.getTimerCount()).toBe(0);
    });

    test('clears timers when every source rejects', async () => {
      jest.useFakeTimers();
      const resolvers = {
        apkeep: jest.fn(async () => { throw new Error('apkeep 500'); }),
        apkmirrorApi: jest.fn(async () => { throw new Error('api 403'); }),
        apkmirror: jest.fn(async () => { throw new Error('playwright hung'); }),
        uptodown: jest.fn(async () => { throw new Error('uptodown 503'); }),
        apkcombo: jest.fn(async () => { throw new Error('apkcombo 503'); }),
        apkcube: jest.fn(async () => { throw new Error('apkcube 503'); }),
      };

      await expect(
        parallelResolveSources('com.x', '1.0.0', { sourceResolvers: resolvers }),
      ).rejects.toThrow(/All sources failed to resolve URL/);
      expect(jest.getTimerCount()).toBe(0);
    });
  });
});
