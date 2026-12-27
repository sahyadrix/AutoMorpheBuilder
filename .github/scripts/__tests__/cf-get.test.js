'use strict';

const { isChallenge, getImpersonateTargets } = require('../cf_get');

describe('cf_get', () => {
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
});
