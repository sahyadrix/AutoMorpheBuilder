'use strict';

/**
 * @file skip-sources.test.js
 * @description
 * Unit tests for deterministic-absence `PRE_DOWNLOAD_HINTS` / `SKIP_SOURCES`
 * filtering in `unified-downloader.js`.
 */

const { parseSkipSources, parallelResolveSources } = require('../unified-downloader');

// ---------------------------------------------------------------------------
// 1. Environment Isolation Helpers
// ---------------------------------------------------------------------------

const ENV_KEYS = ['SKIP_SOURCES', 'PRE_DOWNLOAD_HINTS', 'APK_BUILD_ID'];
let savedEnv;

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

// ---------------------------------------------------------------------------
// 2. parseSkipSources Tests
// ---------------------------------------------------------------------------

describe('parseSkipSources', () => {
  test('normalizes explicit array, Set, and CSV options', () => {
    expect([...parseSkipSources('com.example.app', { skipSources: ['APKeep', ' uptodown '] })])
      .toEqual(['apkeep', 'uptodown']);
    expect([...parseSkipSources('com.example.app', { skipSources: new Set(['APKCombo']) })])
      .toEqual(['apkcombo']);
    expect([...parseSkipSources('com.example.app', { skipSources: 'apkeep, apkcombo' })])
      .toEqual(['apkeep', 'apkcombo']);
  });

  test('reads SKIP_SOURCES env var when opts.skipSources is omitted', () => {
    process.env.SKIP_SOURCES = 'apkeep,uptodown';
    expect([...parseSkipSources('com.example.app')]).toEqual(['apkeep', 'uptodown']);
  });

  test('reads PRE_DOWNLOAD_HINTS JSON map by APK_BUILD_ID first, then packageId', () => {
    process.env.PRE_DOWNLOAD_HINTS = JSON.stringify({
      'com.example.app': ['apkeep'],
      sbrowserx: ['apkcombo', 'uptodown'],
    });
    expect([...parseSkipSources('com.example.app')]).toEqual(['apkeep']);
    process.env.APK_BUILD_ID = 'sbrowserx';
    expect([...parseSkipSources('com.sec.android.app.sbrowser')]).toEqual(['apkcombo', 'uptodown']);
  });

  test('fails open to an empty Set on malformed PRE_DOWNLOAD_HINTS JSON', () => {
    process.env.PRE_DOWNLOAD_HINTS = '{not-json';
    expect(parseSkipSources('com.example.app').size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 3. parallelResolveSources Hint Filtering Tests
// ---------------------------------------------------------------------------

describe('parallelResolveSources skip hints', () => {
  test('skips sources marked absent by pre-download hints', async () => {
    const called = [];
    const result = await parallelResolveSources('com.example.app', '1.0.0', {
      sourceSharding: false,
      skipSources: ['apkeep', 'apkcombo'],
      sourceResolvers: {
        apkmirrorApi: async () => { called.push('apkmirror-api'); throw new Error('api miss'); },
        apkmirror: async () => { called.push('apkmirror'); throw new Error('mirror miss'); },
        apkeep: async () => { called.push('apkeep'); return { url: 'https://apkpure.example/a.apk' }; },
        uptodown: async () => { called.push('uptodown'); return { url: 'https://uptodown.example/a.apk' }; },
        apkcombo: async () => { called.push('apkcombo'); return { url: 'https://apkcombo.example/a.apk' }; },
        apkcube: async () => { called.push('apkcube'); return { url: 'https://apkcube.example/a.apk' }; },
      },
    });

    expect(result).toEqual({ url: 'https://uptodown.example/a.apk', source: 'uptodown' });
    expect(called).not.toContain('apkeep');
    expect(called).not.toContain('apkcombo');
    expect(called).toContain('uptodown');
  });

  test('ignores skip hints if they would exclude every eligible source', async () => {
    const result = await parallelResolveSources('com.example.app', '1.0.0', {
      sourceSharding: false,
      skipSources: ['apkmirror-api', 'apkmirror', 'apkeep', 'uptodown', 'apkcombo', 'apkcube'],
      sourceResolvers: {
        apkmirrorApi: async () => { throw new Error('miss'); },
        apkmirror: async () => { throw new Error('miss'); },
        apkeep: async () => { throw new Error('miss'); },
        uptodown: async () => ({ url: 'https://uptodown.example/saved.apk' }),
        apkcombo: async () => { throw new Error('miss'); },
        apkcube: async () => { throw new Error('miss'); },
      },
    });

    expect(result).toEqual({ url: 'https://uptodown.example/saved.apk', source: 'uptodown' });
  });
});
