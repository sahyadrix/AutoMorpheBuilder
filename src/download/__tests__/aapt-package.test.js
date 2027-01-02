'use strict';

const {
  parsePackageNameFromBadging,
  validateApkVersion,
} = require('../aapt');
const {
  upstreamSignatures,
  judgeUnpinnedSigner,
} = require('../signer');

describe('aapt package verification', () => {
  const sampleBadging = "package: name='com.soosu.notialarm' versionCode='56' versionName='1.3.56'\n";

  test('parsePackageNameFromBadging extracts package name or null', () => {
    expect(parsePackageNameFromBadging(sampleBadging)).toBe('com.soosu.notialarm');
    expect(parsePackageNameFromBadging('garbage')).toBeNull();
    expect(parsePackageNameFromBadging(null)).toBeNull();
  });

  test('validateApkVersion rejects package mismatch even when version matches', () => {
    const execFileSyncImpl = jest.fn(() => sampleBadging);
    const res = validateApkVersion('a.apk', '1.3.56', {
      expectedPackage: 'com.other.app',
      execFileSyncImpl,
    });
    expect(res.valid).toBe(false);
    expect(res.actualPackage).toBe('com.soosu.notialarm');
    expect(res.error).toMatch(/package mismatch/);
  });

  test('validateApkVersion accepts matching package and version', () => {
    const execFileSyncImpl = jest.fn(() => sampleBadging);
    const res = validateApkVersion('a.apk', '1.3.56', {
      expectedPackage: 'com.soosu.notialarm',
      execFileSyncImpl,
    });
    expect(res).toEqual({ valid: true, actualVersion: '1.3.56' });
  });

  test('validateApkVersion reports real parse errors separately from ENOENT', () => {
    const parseErr = Object.assign(new Error('Command failed'), {
      code: 1,
      stderr: 'error: failed opening zip: Invalid file.\n',
    });
    const res1 = validateApkVersion('bad.apk', '1.0', { execFileSyncImpl: jest.fn(() => { throw parseErr; }) });
    expect(res1.valid).toBe(false);
    expect(res1.error).toMatch(/aapt failed to parse APK.*Invalid file/);

    const missingErr = Object.assign(new Error('not found'), { code: 'ENOENT' });
    const res2 = validateApkVersion('bad.apk', '1.0', { execFileSyncImpl: jest.fn(() => { throw missingErr; }) });
    expect(res2.error).toBe('aapt not available - cannot validate version');
  });
});

describe('unpinned signer trust tiers', () => {
  const shaA = 'a'.repeat(64);
  const shaB = 'b'.repeat(64);

  test('upstreamSignatures extracts valid 64-hex signatures for matching package', () => {
    const list = {
      patches: [{
        compatiblePackages: [
          { packageName: 'com.example.app', signatures: [shaA.toUpperCase(), 'bad'] },
          { packageName: 'com.other.app', signatures: [shaB] },
        ],
      }],
    };
    expect(upstreamSignatures(list, 'com.example.app')).toEqual([shaA]);
    expect(upstreamSignatures(null, 'com.example.app')).toEqual([]);
  });

  test('judgeUnpinnedSigner enforces upstream -> quorum -> strict unverified', () => {
    expect(judgeUnpinnedSigner([shaA], { upstreamDigests: [shaA] })).toMatchObject({ trusted: true, tier: 'upstream' });
    expect(judgeUnpinnedSigner([shaB], { upstreamDigests: [shaA] })).toMatchObject({ trusted: false, tier: 'upstream' });
    expect(judgeUnpinnedSigner([shaA], { quorumDigests: [shaA] })).toMatchObject({ trusted: true, tier: 'quorum' });
    expect(judgeUnpinnedSigner([shaB], { quorumDigests: [shaA] })).toMatchObject({ trusted: false, tier: 'quorum' });
    expect(judgeUnpinnedSigner([shaA])).toMatchObject({ trusted: false, tier: 'unverified' });
  });
});
