'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verifyUnpinnedSigner } = require('../pipeline/verify-unpinned-signer');
const { captureUnpinnedSigner } = require('../pipeline/capture-unpinned-signer');
const {
  isValidOverride,
  mergeSourceOverrides,
  recordDiscoveredOverride,
  readJsonOrNull,
} = require('../pipeline/apply-source-overrides');

describe('verify-unpinned-signer', () => {
  const shaA = 'a'.repeat(64);
  const shaB = 'b'.repeat(64);
  const patchList = {
    patches: [{
      compatiblePackages: [{ packageName: 'com.example.app', signatures: [shaA] }],
    }],
  };

  test('passes when upstream signature matches', () => {
    const res = verifyUnpinnedSigner({ pkgId: 'com.example.app', sha256: shaA, patchList });
    expect(res).toMatchObject({ ok: true, tier: 'upstream' });
  });

  test('fails when upstream signature mismatches', () => {
    const res = verifyUnpinnedSigner({ pkgId: 'com.example.app', sha256: shaB, patchList });
    expect(res.ok).toBe(false);
    expect(res.tier).toBe('upstream');
  });

  test('falls back to TOFU when upstream signatures[] is absent', () => {
    const res = verifyUnpinnedSigner({ pkgId: 'com.other.app', sha256: shaA, patchList });
    expect(res).toMatchObject({ ok: true, tier: 'tofu' });
  });
});

describe('apply-source-overrides', () => {
  test('validates override formats strictly', () => {
    expect(isValidOverride('apkmirror_path', 'google-inc/youtube')).toBe(true);
    expect(isValidOverride('apkmirror_path', 'bad')).toBe(false);
    expect(isValidOverride('uptodown_url', 'https://youtube.en.uptodown.com/android')).toBe(true);
    expect(isValidOverride('apkcube_url', 'http://apkcube.com/bad')).toBe(false);
  });

  test('backfills missing overrides without overwriting existing ones', () => {
    const cfg = {
      auto_update_urls: true,
      patch_repos: {
        'com.example.app': {
          name: 'example',
          uptodown_url: 'https://keep-me.en.uptodown.com/android',
        },
      },
    };
    const res = mergeSourceOverrides(cfg, [{
      'com.example.app': {
        uptodown_url: 'https://ignore-me.en.uptodown.com/android',
        apkcube_url: 'https://apkcube.com/com.example.app',
        apkmirror_path: 'example-dev/example-app',
      },
    }]);
    expect(res.updated).toBe(true);
    expect(cfg.patch_repos['com.example.app'].uptodown_url).toBe('https://keep-me.en.uptodown.com/android');
    expect(cfg.patch_repos['com.example.app'].apkcube_url).toBe('https://apkcube.com/com.example.app');
    expect(cfg.patch_repos['com.example.app'].apkmirror_path).toBe('example-dev/example-app');
  });

  test('respects auto_update_urls: false', () => {
    const cfg = { auto_update_urls: false, patch_repos: { 'com.example.app': {} } };
    const res = mergeSourceOverrides(cfg, [{ 'com.example.app': { apkcube_url: 'https://apkcube.com/a' } }]);
    expect(res).toEqual({ updated: false, applied: [] });
  });

  test('recordDiscoveredOverride writes valid snippets atomically and ignores invalid values', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'src-ov-'));
    const file = path.join(dir, 'snippet.json');
    try {
      expect(recordDiscoveredOverride('com.example.app', 'uptodown_url', 'http://bad', file)).toBe(false);
      expect(recordDiscoveredOverride('com.example.app', 'apkcube_url', 'https://apkcube.com/com.example.app', file)).toBe(true);
      expect(readJsonOrNull(file)).toEqual({
        'com.example.app': { apkcube_url: 'https://apkcube.com/com.example.app' },
      });
      expect(readJsonOrNull(path.join(dir, 'missing.json'))).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('capture-unpinned-signer', () => {
  const shaA = 'a'.repeat(64);
  const shaB = 'b'.repeat(64);

  test('skips when source_package is already pinned', () => {
    const res = captureUnpinnedSigner({
      appId: 'sbrowserx',
      apkPath: 'apps/sbrowserx.apk',
      config: { patch_repos: { sbrowserx: { source_package: 'com.sec.android.app.sbrowser' } } },
      signers: { 'com.sec.android.app.sbrowser': { sha256: [shaA] } },
      extract: () => { throw new Error('must not be called'); },
    });
    expect(res).toEqual({ status: 'already-pinned', pkgId: 'com.sec.android.app.sbrowser' });
  });

  test('returns mismatch when extracted digest disagrees with upstream signatures[]', () => {
    const res = captureUnpinnedSigner({
      appId: 'com.example.app',
      apkPath: 'apps/example.apk',
      config: { patch_repos: { 'com.example.app': {} } },
      signers: {},
      patchList: { patches: [{ compatiblePackages: [{ packageName: 'com.example.app', signatures: [shaA] }] }] },
      extract: () => ({ sha256: [shaB], subject: 'CN=Fake' }),
    });
    expect(res.status).toBe('mismatch');
    expect(res.sha256).toBe(shaB);
  });

  test('writes snippet atomically when unpinned signer passes upstream verification', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tofu-cap-'));
    try {
      const res = captureUnpinnedSigner({
        appId: 'com.example.app',
        apkPath: 'apps/example.apk',
        apkVersion: '1.2.3',
        config: { patch_repos: { 'com.example.app': {} } },
        signers: {},
        patchList: { patches: [{ compatiblePackages: [{ packageName: 'com.example.app', signatures: [shaA] }] }] },
        outDir: dir,
        extract: (_apk, _tool, ver) => ({ sha256: [shaA], subject: 'CN=Real', seen: ver }),
      });
      expect(res.status).toBe('captured');
      expect(readJsonOrNull(res.outFile)).toEqual({
        'com.example.app': { sha256: [shaA], subject: 'CN=Real', seen: '1.2.3' },
      });

      // Subsequent CLI fallback skips cleanly when pre-merge snippet already exists.
      const second = captureUnpinnedSigner({
        appId: 'com.example.app',
        apkPath: 'apps/example.apk',
        config: { patch_repos: { 'com.example.app': {} } },
        signers: {},
        outDir: dir,
        extract: () => { throw new Error('should not re-extract merged APK'); },
      });
      expect(second.status).toBe('already-captured');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
