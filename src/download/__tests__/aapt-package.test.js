'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  parseVersionFromBadging,
  parsePackageNameFromBadging,
  findAaptCandidates,
  validateApkVersion,
} = require('../aapt');
const {
  upstreamSignatures,
  judgeUnpinnedSigner,
} = require('../signer');

describe('aapt package verification', () => {
  const sampleBadging = "package: name='com.soosu.notialarm' versionCode='56' versionName='1.3.56'\n";

  test('findAaptCandidates returns PATH binaries plus ANDROID_HOME build-tools', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aapt-cand-'));
    try {
      const bt = path.join(tmp, 'build-tools', '35.0.0');
      fs.mkdirSync(bt, { recursive: true });
      fs.writeFileSync(path.join(bt, 'aapt'), '');
      fs.writeFileSync(path.join(bt, 'aapt2'), '');
      const list = findAaptCandidates({ ANDROID_HOME: tmp });
      expect(list).toContain('aapt');
      expect(list).toContain('aapt2');
      expect(list).toContain(path.join(bt, 'aapt'));
      expect(list).toContain(path.join(bt, 'aapt2'));
      expect(findAaptCandidates({ ANDROID_HOME: path.join(tmp, 'missing') })).toEqual(['aapt', 'aapt2']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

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

  test('validateApkVersion handles missing versionName, version mismatch, and aapt2 fallback', () => {
    const noVer = validateApkVersion('a.apk', '1.3.56', {
      execFileSyncImpl: jest.fn(() => "package: name='com.soosu.notialarm'\n"),
    });
    expect(noVer).toEqual({
      valid: false,
      actualVersion: 'unknown',
      error: 'could not extract version from APK',
    });

    const mismatch = validateApkVersion('a.apk', '9.9.9', {
      execFileSyncImpl: jest.fn(() => sampleBadging),
    });
    expect(mismatch.valid).toBe(false);
    expect(mismatch.error).toMatch(/version mismatch: got 1\.3\.56, wanted 9\.9\.9/);

    const fallback = validateApkVersion('a.apk', '1.3.56', {
      execFileSyncImpl: jest.fn((bin) => {
        if (bin === 'aapt') throw Object.assign(new Error('missing'), { code: 'ENOENT' });
        return sampleBadging;
      }),
    });
    expect(fallback).toEqual({ valid: true, actualVersion: '1.3.56' });

    const pkgNoVer = validateApkVersion('a.apk', '1.3.56', {
      expectedPackage: 'com.other.app',
      execFileSyncImpl: jest.fn(() => "package: name='com.soosu.notialarm'\n"),
    });
    expect(pkgNoVer.actualVersion).toBe('unknown');

    expect(findAaptCandidates({})[0]).toBe('aapt');
    const errMsgOnly = validateApkVersion('bad.apk', '1.0', {
      execFileSyncImpl: jest.fn(() => { throw Object.assign(new Error('boom'), { code: 1 }); }),
    });
    expect(errMsgOnly.error).toMatch(/boom/);

    expect(parseVersionFromBadging(null)).toBeNull();
    expect(findAaptCandidates()[0]).toBe('aapt');
    const errNoMsg = validateApkVersion('bad.apk', '1.0', {
      execFileSyncImpl: jest.fn(() => { throw { code: 1 }; }),
    });
    expect(errNoMsg.error).toMatch(/failed to read APK metadata/);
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
