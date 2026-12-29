'use strict';

/**
 * .github/scripts/__tests__/build-fingerprint-extra.test.js
 *
 * Additional unit tests for `.github/scripts/build-fingerprint.js` covering
 * fork-specific digest rules and helper edge cases:
 *   1. Full-line YAML comments and blank lines in `morphe-build.yml` do not
 *      change `pipelineDigest`.
 *   2. `apk-signers.json` edits do not change `pipelineDigest`.
 *   3. `appFingerprint` canonicalizes key order and reflects `honorPatchOptIns`,
 *      `additional_patch_repos`, `cliVersion`, and patch toggles.
 *   4. `releaseIsCurrent` requires both the fingerprint marker and all 3 assets.
 */

/* ------------------------------------------------------------------ */
/* Imports and fixtures                                                */
/* ------------------------------------------------------------------ */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  fingerprint,
  appFingerprint,
  releaseIsCurrent,
  pipelineDigest,
} = require('../build-fingerprint');

const JAR_PIN = `${'a'.repeat(64)}  morphe-desktop.jar  # v2.8.0\n`;

/* ------------------------------------------------------------------ */
/* Test suite                                                          */
/* ------------------------------------------------------------------ */

describe('build-fingerprint fork rules and helpers', () => {
  let root;

  const write = (rel, text) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-extra-'));
    write('checksums/tools.sha256', JAR_PIN);
    write('package-lock.json', '{}');
    write('.github/workflows/morphe-build.yml', 'name: Build\njobs:\n  a: {}\n');
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('YAML comments and blank lines in morphe-build.yml do not change pipelineDigest', () => {
    const before = pipelineDigest(root);
    write(
      '.github/workflows/morphe-build.yml',
      '# Top readability comment\n\nname: Build\n  # Indented comment\njobs:\n\n  a: {}\n',
    );
    expect(pipelineDigest(root)).toBe(before);

    // Real functional change must still invalidate the digest.
    write('.github/workflows/morphe-build.yml', 'name: Build\njobs:\n  a: { runs-on: ubuntu-latest }\n');
    expect(pipelineDigest(root)).not.toBe(before);
  });

  test('changes to apk-signers.json do not change pipelineDigest', () => {
    write('.github/scripts/apk-signers.json', '{"a":"1"}');
    const before = pipelineDigest(root);
    write('.github/scripts/apk-signers.json', '{"a":"2"}');
    expect(pipelineDigest(root)).toBe(before);
  });

  test('fingerprint is deterministic regardless of object key order', () => {
    expect(fingerprint({ b: 2, a: { z: 1, y: 2 } })).toBe(
      fingerprint({ a: { y: 2, z: 1 }, b: 2 }),
    );
  });

  test('appFingerprint reflects honorPatchOptIns, additional_patch_repos, and cliVersion', () => {
    const baseConfig = {
      preferred_arch: 'arm64-v8a',
      cli: 'MorpheApp/morphe-desktop',
      patch_repos: {
        'com.example.app': {
          name: 'example',
          repo: 'owner/primary',
          branch: 'main',
        },
      },
    };
    const patches = { 'owner/primary': { 'com.example.app': { 'Fix X': true } } };

    const d1 = appFingerprint(baseConfig, patches, 'com.example.app', 'v2.8.0', 'pipe1', {});
    const d2 = appFingerprint(
      { ...baseConfig, honor_patch_opt_ins: true },
      patches,
      'com.example.app',
      'v2.8.0',
      'pipe1',
      {},
    );
    const d3 = appFingerprint(baseConfig, patches, 'com.example.app', 'v2.9.0', 'pipe1', {});

    expect(d1).not.toBe(d2);
    expect(d1).not.toBe(d3);

    const extraConfig = {
      ...baseConfig,
      patch_repos: {
        'com.example.app': {
          ...baseConfig.patch_repos['com.example.app'],
          additional_patch_repos: ['owner/extra'],
        },
      },
    };
    const extraPatches = {
      ...patches,
      'owner/extra': { 'com.example.app': { 'Extra Y': true } },
    };
    const d4 = appFingerprint(extraConfig, extraPatches, 'com.example.app', 'v2.8.0', 'pipe1', {
      'owner/extra': 'v1.0.0',
    });
    const d5 = appFingerprint(extraConfig, extraPatches, 'com.example.app', 'v2.8.0', 'pipe1', {
      'owner/extra': 'v1.0.1',
    });
    expect(d4).not.toBe(d5);
  });

  test('releaseIsCurrent requires matching digest marker and all three assets', () => {
    const complete = {
      body: 'Notes\n<!-- build-input:abc123 -->',
      assets: [
        { name: 'app-v1-p1.apk' },
        { name: 'SHA256SUMS' },
        { name: 'build-inputs.json' },
      ],
    };
    expect(releaseIsCurrent(complete, 'app-v1-p1', 'abc123')).toBe(true);
    expect(releaseIsCurrent(complete, 'app-v1-p1', 'other')).toBe(false);
    expect(
      releaseIsCurrent({ ...complete, assets: [{ name: 'app-v1-p1.apk' }] }, 'app-v1-p1', 'abc123'),
    ).toBe(false);
    expect(
      releaseIsCurrent({ body: '', assets: complete.assets }, 'app-v1-p1', 'abc123'),
    ).toBe(false);
  });
});
