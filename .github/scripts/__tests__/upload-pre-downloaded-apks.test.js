'use strict';

/**
 * .github/scripts/__tests__/upload-pre-downloaded-apks.test.js
 *
 * Unit tests for `.github/scripts/pipeline/upload-pre-downloaded-apks.js`.
 *
 * Verifies:
 *   1. Recursive APK/bundle discovery (`.apk`, `.xapk`, `.apkm`, `.apks`).
 *   2. App discovery from `downloaded.txt` manifest with directory fallback.
 *   3. Per-app artifact uploads with `compressionLevel: 0` and `retentionDays`.
 *   4. Graceful warning fallback when `@actions/artifact` is missing or fails.
 */

/* ------------------------------------------------------------------ */
/* Imports                                                             */
/* ------------------------------------------------------------------ */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const ORIGINAL_ENV = { ...process.env };

/** Load a fresh copy of the module so module-level env constants re-read. */
function loadUploader(env = {}) {
  jest.resetModules();
  Object.assign(process.env, env);
  return require('../pipeline/upload-pre-downloaded-apks');
}

/* ------------------------------------------------------------------ */
/* Test suite                                                          */
/* ------------------------------------------------------------------ */

describe('upload-pre-downloaded-apks', () => {
  let root;
  let apkDir;
  let resultsDir;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-predl-'));
    apkDir = path.join(root, 'apks');
    resultsDir = path.join(root, 'results');
    fs.mkdirSync(apkDir, { recursive: true });
    fs.mkdirSync(resultsDir, { recursive: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.resetModules();
    // Restore environment cleanly so tests never leak variables into each other.
    for (const key of Object.keys(process.env)) {
      if (!(key in ORIGINAL_ENV)) delete process.env[key];
    }
    Object.assign(process.env, ORIGINAL_ENV);
    fs.rmSync(root, { recursive: true, force: true });
  });

  /* --- collectApkFiles --- */

  test('collectApkFiles finds APK bundle formats recursively and ignores other files', () => {
    const appDir = path.join(apkDir, 'com.example.app');
    const nested = path.join(appDir, 'sub');
    fs.mkdirSync(nested, { recursive: true });

    const expected = [
      path.join(appDir, 'base.apk'),
      path.join(appDir, 'bundle.XAPK'),
      path.join(nested, 'split.apkm'),
      path.join(nested, 'pack.apks'),
    ];
    for (const file of expected) fs.writeFileSync(file, 'data');
    // Non-APK metadata files must be ignored.
    fs.writeFileSync(path.join(appDir, 'notes.txt'), 'ignore');
    fs.writeFileSync(path.join(nested, 'meta.json'), '{}');

    const { collectApkFiles } = loadUploader({ APK_DIR: apkDir, RESULTS_DIR: resultsDir });
    expect(collectApkFiles(appDir).sort()).toEqual(expected.sort());
  });

  test('collectApkFiles returns empty array when directory does not exist', () => {
    const { collectApkFiles } = loadUploader({ APK_DIR: apkDir, RESULTS_DIR: resultsDir });
    expect(collectApkFiles(path.join(root, 'missing'))).toEqual([]);
  });

  /* --- listDownloadedApps --- */

  test('listDownloadedApps reads package IDs from downloaded.txt when present', () => {
    fs.writeFileSync(path.join(resultsDir, 'downloaded.txt'), 'com.beta\n\n  com.alpha  \n');
    const { listDownloadedApps } = loadUploader({ APK_DIR: apkDir, RESULTS_DIR: resultsDir });
    expect(listDownloadedApps()).toEqual(['com.beta', 'com.alpha']);
  });

  test('listDownloadedApps falls back to sorted APK_DIR subdirectories', () => {
    fs.mkdirSync(path.join(apkDir, 'com.zeta'));
    fs.mkdirSync(path.join(apkDir, 'com.alpha'));
    fs.writeFileSync(path.join(apkDir, 'loose-file.txt'), 'ignore');

    const { listDownloadedApps } = loadUploader({ APK_DIR: apkDir, RESULTS_DIR: resultsDir });
    expect(listDownloadedApps()).toEqual(['com.alpha', 'com.zeta']);
  });

  test('listDownloadedApps returns empty array when APK_DIR does not exist', () => {
    const { listDownloadedApps } = loadUploader({
      APK_DIR: path.join(root, 'no-apks'),
      RESULTS_DIR: resultsDir,
    });
    expect(listDownloadedApps()).toEqual([]);
  });

  /* --- main() --- */

  test('main uploads one uncompressed artifact per app and skips empty dirs', async () => {
    const appA = path.join(apkDir, 'com.alpha');
    const appB = path.join(apkDir, 'com.empty');
    const appC = path.join(apkDir, 'com.gamma');
    fs.mkdirSync(appA);
    fs.mkdirSync(appB);
    fs.mkdirSync(appC);
    const fileA = path.join(appA, 'alpha.apk');
    const fileC = path.join(appC, 'gamma.xapk');
    fs.writeFileSync(fileA, 'a');
    fs.writeFileSync(fileC, 'c');

    const uploadArtifact = jest.fn().mockResolvedValue({ id: 42, size: 2 * 1024 * 1024 });
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const { main } = loadUploader({ APK_DIR: apkDir, RESULTS_DIR: resultsDir, RETENTION_DAYS: '3' });
    await main({
      loadModule: async () => ({ DefaultArtifactClient: jest.fn(() => ({ uploadArtifact })) }),
    });

    expect(uploadArtifact).toHaveBeenCalledTimes(2);
    expect(uploadArtifact).toHaveBeenNthCalledWith(1, 'pre-downloaded-com.alpha', [fileA], appA, {
      retentionDays: 3,
      compressionLevel: 0,
    });
    expect(uploadArtifact).toHaveBeenNthCalledWith(2, 'pre-downloaded-com.gamma', [fileC], appC, {
      retentionDays: 3,
      compressionLevel: 0,
    });
    expect(logSpy.mock.calls.flat().join('\n')).toContain('2/3 uploaded');
  });

  test('main warns and continues when one upload fails', async () => {
    const appA = path.join(apkDir, 'com.fail');
    const appB = path.join(apkDir, 'com.ok');
    fs.mkdirSync(appA);
    fs.mkdirSync(appB);
    fs.writeFileSync(path.join(appA, 'a.apk'), 'a');
    fs.writeFileSync(path.join(appB, 'b.apk'), 'b');

    const uploadArtifact = jest.fn()
      .mockRejectedValueOnce(new Error('network blip'))
      .mockResolvedValueOnce({ id: 7, size: 1024 });
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const { main } = loadUploader({ APK_DIR: apkDir, RESULTS_DIR: resultsDir, RETENTION_DAYS: '1' });
    await main({
      loadModule: async () => ({ DefaultArtifactClient: jest.fn(() => ({ uploadArtifact })) }),
    });

    const output = logSpy.mock.calls.flat().join('\n');
    expect(output).toContain('::warning::Failed to upload pre-downloaded-com.fail: network blip');
    expect(output).toContain('1/2 uploaded');
  });

  test('main warns gracefully when @actions/artifact cannot be loaded', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const { main } = loadUploader({ APK_DIR: apkDir, RESULTS_DIR: resultsDir });
    await main({
      loadModule: async () => {
        throw new Error('Cannot find module');
      },
    });

    expect(logSpy.mock.calls.flat().join('\n')).toContain('@actions/artifact is not installed');
  });

  test('main warns gracefully when DefaultArtifactClient export is missing', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const { main } = loadUploader({ APK_DIR: apkDir, RESULTS_DIR: resultsDir });
    await main({
      loadModule: async () => ({}),
    });

    expect(logSpy.mock.calls.flat().join('\n')).toContain('DefaultArtifactClient export missing');
  });
});
