'use strict';

/**
 * @file fallback-chain.test.js
 * @description
 * Tests for `parallelResolveSources()`, the high-level `download()` fallback
 * chain, and `resolveApkeepVariant()` arm64-v8a selection in
 * `.github/scripts/unified-downloader.js`.
 *
 * Core contracts verified:
 *   1. Cache hit short-circuits the rest of the download chain.
 *   2. All sources failing throws cleanly.
 *   3. Parallel resolution picks the first fulfilled source by priority order
 *      (`apkmirror-api` -> `apkmirror` -> `apkeep` -> `uptodown` when sharding is off).
 *
 * Uses sanitized API/HTML fixtures. Playwright is not mocked: the APKMirror
 * HTML parser reads fixture files and real `child_process` APIs launch the
 * fixture `apkeep` command.
 */

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const childProcess = require('node:child_process');

// ---------------------------------------------------------------------------
// Fixture Paths & Process Shims
// ---------------------------------------------------------------------------

const fixtureRoot = path.resolve(__dirname, '../../../test/fixtures');
const fixtureTools = path.join(fixtureRoot, 'fixture-tools');
const apiFixturePath = path.join(fixtureRoot, 'api', 'apkmirror-success.json');
const originalPath = process.env.PATH;

/**
 * Forward `execFile` to real `child_process` while substituting the fixture
 * `apkeep` binary so call-count assertions work without mocking the module.
 */
const execFile = jest.fn((file, args, ...rest) => {
  const command = file === 'apkeep'
    ? path.join(fixtureTools, process.env.APKEEP_RESULT === 'fail' ? 'apkeep-fail' : 'apkeep')
    : file;
  return childProcess.execFile(command, args, ...rest);
});

/**
 * Stub `aapt` / `aapt2` invocations with fixture badging output.
 */
const execFileSync = jest.fn((file, args, ...rest) => {
  if (file === 'aapt') {
    return fs.readFileSync(
      process.env.AAPT_FIXTURE || path.join(fixtureRoot, 'apk-metadata', 'valid-badging.txt'),
      'utf8',
    );
  }
  if (file === 'aapt2') {
    const error = new Error('aapt2 is unavailable in fixture mode');
    error.code = 'ENOENT';
    throw error;
  }
  return childProcess.execFileSync(file, args, ...rest);
});

// Required so `apkMirrorAuthHeader()` does not throw during API tests.
process.env.APKMIRROR_API_USER = 'test-user';
process.env.APKMIRROR_API_PASS = 'test-pass';

const apiFixture = JSON.parse(fs.readFileSync(apiFixturePath, 'utf8'));
const { parseApkmirrorFixture } = require('../../../test/fixtures/fixture-tools/parse-apkmirror.js');
const unifiedDownloader = require('../unified-downloader');

const {
  parallelResolveSources,
  download,
  resolveApkeep,
  resolveApkeepVariant,
  isSourceShardingEnabled,
  DEFAULT_SHARD_ORDER,
} = unifiedDownloader;

// ---------------------------------------------------------------------------
// Shared Helpers & Lifecycle Hooks
// ---------------------------------------------------------------------------

/** @returns {string} Path to a fresh temporary directory. */
function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fallback-test-'));
}

/** Prepend fixture binaries onto `PATH` and configure `APKEEP_FIXTURE`. */
function installFixtureTools() {
  process.env.APKEEP_FIXTURE = path.join(fixtureRoot, 'apk-metadata', 'placeholder.apk');
  process.env.APKEEP_RESULT = 'success';
  process.env.PATH = `${fixtureTools}:${process.env.PATH}`;
}

/**
 * Build a deterministic HTTPS fixture URL.
 * @param {string} fileName
 * @returns {string}
 */
function fixtureUrl(fileName) {
  return `https://example.invalid/fixtures/${fileName}`;
}

/** @returns {object} Stub APKMirror API 200 response. */
function fixtureApiResponse() {
  return {
    ok: true,
    status: 200,
    json: () => Promise.resolve({ downloadUrl: apiFixture.downloadUrl }),
  };
}

/** @returns {Promise<object>} Parsed APKMirror HTML fixture result. */
function fixtureApkmirrorResolver() {
  return Promise.resolve(parseApkmirrorFixture());
}

/** Stub Uptodown resolver so isolated parallel-resolve tests do not hit live search. */
function stubUptodownFail() {
  return Promise.reject(new Error('uptodown unavailable (mocked)'));
}

/** Stub APKCombo resolver so isolated parallel-resolve tests do not hit live search. */
function stubApkcomboFail() {
  return Promise.reject(new Error('apkcombo unavailable (mocked)'));
}

/** Stub APKCube resolver so isolated parallel-resolve tests do not hit live search. */
function stubApkcubeFail() {
  return Promise.reject(new Error('apkcube unavailable (mocked)'));
}

beforeEach(() => {
  jest.clearAllMocks();
  installFixtureTools();
});

afterEach(() => {
  delete process.env.APKEEP_FIXTURE;
  delete process.env.APKEEP_RESULT;
  if (originalPath === undefined) {
    delete process.env.PATH;
  } else {
    process.env.PATH = originalPath;
  }
});

// ---------------------------------------------------------------------------
// Suite 1: parallelResolveSources
// ---------------------------------------------------------------------------

describe('parallelResolveSources', () => {
  // Must match an entry in config.json so `getApkmirrorPath()` returns a path.
  const PKG = 'com.google.android.youtube';
  const VER = '20.44.38';

  test('returns the first fulfilled source by index (apkmirror-api wins when apkeep fails)', async () => {
    // Priority order is apkmirror-api -> apkmirror -> apkeep -> uptodown.
    // Even with APKPure returning empty, apkmirror-api wins at index 0.
    global.fetch = jest.fn((url) => {
      if (url.includes('app_version')) {
        return Promise.resolve({ ok: true, text: () => Promise.resolve('') });
      }
      return Promise.resolve(fixtureApiResponse());
    });

    const result = await parallelResolveSources(PKG, VER, {
      execFileImpl: execFile,
      sourceResolvers: {
        apkmirror: fixtureApkmirrorResolver,
        uptodown: stubUptodownFail,
        apkcombo: stubApkcomboFail,
        apkcube: stubApkcubeFail,
      },
    });
    expect(result).toEqual({
      url: apiFixture.downloadUrl,
      source: 'apkmirror-api',
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(execFile).not.toHaveBeenCalled();
  });

  test('attempts APKMirror sources via dynamic discovery when the package has no apkmirror_path', async () => {
    global.fetch = jest.fn(() => Promise.reject(new Error('fetch should not be called')));
    const apkmirrorApi = jest.fn(() => Promise.reject(new Error('api: not found')));
    const apkmirror = jest.fn(() => Promise.reject(new Error('scraper: not found')));
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(parallelResolveSources('com.example.nopath', VER, {
        execFileImpl: execFile,
        sourceResolvers: {
          apkmirrorApi,
          apkmirror,
          apkeep: () => Promise.reject(new Error('apkeep: not found')),
          uptodown: stubUptodownFail,
          apkcombo: stubApkcomboFail,
        apkcube: stubApkcubeFail,
        },
      })).rejects.toThrow();

      const lines = errSpy.mock.calls.map((c) => c.join(' '));
      expect(lines.some((l) => l.includes('[parallel-resolve] Skipped APKMirror'))).toBe(false);
      expect(apkmirrorApi).toHaveBeenCalledTimes(1);
      expect(apkmirror).toHaveBeenCalledTimes(1);
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });

  test('keeps source sharding disabled by default with expected order', () => {
    expect(isSourceShardingEnabled({})).toBe(false);
    expect(DEFAULT_SHARD_ORDER).toEqual(['apkmirror', 'apkeep', 'uptodown', 'apkcombo', 'apkcube']);
  });

  test('returns the first fulfilled source by index (apkmirror-api wins when it succeeds)', async () => {
    const apiUrl = 'https://example.invalid/apkmirror/api.apk';
    const apkeep = jest.fn(() => new Promise(() => {}));

    const result = await parallelResolveSources(PKG, VER, {
      execFileImpl: execFile,
      sourceResolvers: {
        apkmirrorApi: async () => ({ url: apiUrl, source: 'apkmirror-api' }),
        apkmirror: fixtureApkmirrorResolver,
        apkeep,
        uptodown: stubUptodownFail,
        apkcombo: stubApkcomboFail,
        apkcube: stubApkcubeFail,
      },
    });
    expect(result).toEqual({ url: apiUrl, source: 'apkmirror-api' });
  });

  test('falls through to apkmirror-api when the apkeep resolver fails, without running the apkeep binary', async () => {
    global.fetch = jest.fn((url) => {
      if (url.includes('app_version')) return Promise.reject(new Error('apkpure down'));
      return Promise.resolve(fixtureApiResponse());
    });

    const result = await parallelResolveSources(PKG, VER, {
      execFileImpl: execFile,
      sourceResolvers: {
        apkmirror: fixtureApkmirrorResolver,
        uptodown: stubUptodownFail,
        apkcombo: stubApkcomboFail,
        apkcube: stubApkcubeFail,
      },
    });
    expect(result.source).toBe('apkmirror-api');
    expect(result.url).toBe(apiFixture.downloadUrl);
    expect(execFile).not.toHaveBeenCalled();
  });

  test('throws when all sources fail', async () => {
    global.fetch = jest.fn(() => Promise.reject(new Error('api down')));

    await expect(parallelResolveSources(PKG, VER, {
      execFileImpl: execFile,
      sourceResolvers: {
        apkmirror: () => Promise.reject(new Error('fixture resolver down')),
        uptodown: stubUptodownFail,
        apkcombo: stubApkcomboFail,
        apkcube: stubApkcubeFail,
      },
    })).rejects.toThrow(/All sources failed/);
    expect(execFile).not.toHaveBeenCalled();
  });

  test('does not throw when fetch returns non-OK', async () => {
    global.fetch = jest.fn(() => Promise.resolve({
      ok: false,
      status: 500,
      text: () => Promise.resolve(''),
      json: () => Promise.resolve({}),
    }));

    const result = await parallelResolveSources(PKG, VER, {
      execFileImpl: execFile,
      sourceResolvers: {
        apkmirror: async () => ({ url: 'https://example.invalid/apkmirror/last.apk', source: 'apkmirror' }),
        uptodown: stubUptodownFail,
        apkcombo: stubApkcomboFail,
        apkcube: stubApkcubeFail,
      },
    });
    expect(result).toEqual({ url: 'https://example.invalid/apkmirror/last.apk', source: 'apkmirror' });
    expect(global.fetch).toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  });

  test('fast source wins while a lower-priority source hangs (no SOURCE_TIMEOUT wait)', async () => {
    const hangingPromise = new Promise(() => {});
    const apkmirrorImpl = jest.fn(() => hangingPromise);
    const apkeepImpl = jest.fn(() => hangingPromise);
    const uptodownImpl = jest.fn(() => hangingPromise);
    const apkcomboImpl = jest.fn(() => hangingPromise);
    const apkcubeImpl = jest.fn(() => hangingPromise);
    global.fetch = jest.fn(() => hangingPromise);

    const start = Date.now();
    const result = await parallelResolveSources(PKG, VER, {
      execFileImpl: execFile,
      sourceResolvers: {
        apkmirrorApi: async () => ({ url: 'https://apkmirror-api-fast.example/foo.apk', source: 'apkmirror-api' }),
        apkmirror: apkmirrorImpl,
        apkeep: apkeepImpl,
        uptodown: uptodownImpl,
        apkcombo: apkcomboImpl,
        apkcube: apkcubeImpl,
      },
    });
    const elapsed = Date.now() - start;

    expect(result.source).toBe('apkmirror-api');
    expect(elapsed).toBeLessThan(10_000);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(apkmirrorImpl).toHaveBeenCalledTimes(1);
    expect(apkeepImpl).toHaveBeenCalledTimes(1);
  });

  test('all sources fail (the priority-ordered fall-through path)', async () => {
    global.fetch = jest.fn(() => Promise.reject(new Error('api down')));

    await expect(parallelResolveSources(PKG, VER, {
      execFileImpl: execFile,
      sourceResolvers: {
        apkmirror: () => Promise.reject(new Error('fixture resolver down')),
        uptodown: stubUptodownFail,
        apkcombo: stubApkcomboFail,
        apkcube: stubApkcubeFail,
      },
    })).rejects.toThrow(/All sources failed/);
  });

  test('a slow high-priority source beats a fast low-priority one', async () => {
    const apiUrl = 'https://example.invalid/apkmirror/slow.apk';
    const result = await parallelResolveSources(PKG, VER, {
      execFileImpl: execFile,
      sourceResolvers: {
        apkmirrorApi: () => new Promise((resolve) => setTimeout(() => resolve({ url: apiUrl, source: 'apkmirror-api' }), 200)),
        apkmirror: () => new Promise(() => {}),
        apkeep: async () => ({ url: 'https://apkeep-fast.example/foo.xapk', source: 'apkeep' }),
        uptodown: stubUptodownFail,
        apkcombo: stubApkcomboFail,
        apkcube: stubApkcubeFail,
      },
    });

    expect(result).toEqual({ url: apiUrl, source: 'apkmirror-api' });
  });
});

// ---------------------------------------------------------------------------
// Suite 2: download() Fallback Chain
// ---------------------------------------------------------------------------

describe('download() fallback chain', () => {
  const PKG = 'com.google.android.youtube';
  const VER = '20.44.38';
  let apksDir;
  let homeDir;

  beforeEach(() => {
    jest.clearAllMocks();
    apksDir = tmpDir();
    homeDir = tmpDir();
    process.env.URL_CACHE_DIR = path.join(homeDir, 'urls');
    delete global.fetch;
  });

  afterEach(() => {
    try { fs.rmSync(apksDir, { recursive: true, force: true }); } catch { /* ignore */ }
    delete process.env.URL_CACHE_DIR;
    try { fs.rmSync(homeDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  test('cache hit short-circuits the rest', async () => {
    const cacheDir = path.join(process.env.URL_CACHE_DIR, PKG);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, `${VER}.json`),
      JSON.stringify({
        url: fixtureUrl('placeholder.apk'),
        source: 'cached-source',
        downloads: 0,
        lastWorkingAt: '2025-01-01T00:00:00Z',
      }),
    );

    global.fetch = jest.fn(() => Promise.resolve({ ok: true, status: 200 }));

    const cachedFixture = path.join(fixtureRoot, 'apk-metadata', 'placeholder.apk');
    const target = path.join(apksDir, `${PKG}_${VER}.apk`);
    const resultOfCopy = childProcess.spawnSync('cp', [cachedFixture, target], { encoding: 'utf8' });
    expect(resultOfCopy.status).toBe(0);

    const cachedSpawn = jest.fn((_cmd, _args, opts) => childProcess.spawn('cat', ['--', cachedFixture], opts));

    const result = await download(PKG, VER, apksDir, {
      spawnImpl: cachedSpawn,
      execFileSyncImpl: execFileSync,
    });
    expect(result.success).toBe(true);
    expect(cachedSpawn).toHaveBeenCalledTimes(1);
    expect(execFile).not.toHaveBeenCalled();
    expect(global.fetch.mock.calls.length).toBe(1);
  });

  test('a stalled APKPure exact build still reaches the next source', async () => {
    const { EventEmitter } = require('node:events');
    const toolsDir = tmpDir();
    process.env.TOOLS_DIR = toolsDir;
    fs.writeFileSync(
      path.join(toolsDir, 'patches-list.json'),
      JSON.stringify({
        patches: [{
          compatiblePackages: [{
            packageName: PKG,
            targets: [{ version: VER, versionCodes: { ARM64_V8A: 7 } }],
          }],
        }],
      }),
    );

    const cacheDir = path.join(process.env.URL_CACHE_DIR, PKG);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, `${VER}.json`),
      JSON.stringify({
        url: fixtureUrl('placeholder.apk'),
        source: 'cached-source',
        downloads: 0,
        lastWorkingAt: '2025-01-01T00:00:00Z',
      }),
    );

    global.fetch = jest.fn(() => Promise.resolve({ ok: true, status: 200 }));
    const spawnImpl = jest.fn((_cmd, args, options) => {
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      if (args.at(-1).includes('apkpure')) {
        options.signal.addEventListener('abort', () => child.emit('error', options.signal.reason));
      } else {
        setImmediate(() => {
          fs.writeFileSync(
            options.stdio[1],
            fs.readFileSync(path.join(fixtureRoot, 'apk-metadata', 'placeholder.apk')),
          );
          child.emit('close', 0);
        });
      }
      return child;
    });

    try {
      const result = await download(PKG, VER, apksDir, {
        spawnImpl,
        execFileSyncImpl: execFileSync,
        apkpureExactBudgetMs: 20,
      });
      expect(result.success).toBe(true);
      expect(spawnImpl.mock.calls.map(([, args]) => args.at(-1))).toEqual([
        `https://d.apkpure.com/b/XAPK/${PKG}?versionCode=7`,
        fixtureUrl('placeholder.apk'),
      ]);
    } finally {
      delete process.env.TOOLS_DIR;
      fs.rmSync(toolsDir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// Suite 3: resolveApkeepVariant (arm64-v8a selection)
// ---------------------------------------------------------------------------

describe('resolveApkeepVariant (arm64-v8a pick)', () => {
  const PKG = 'com.sofascore.results';
  const VER = '26.07.27';

  const FAKE_URL_UNIV = 'https://download.pureapk.com/b/XAPK/Y29tLnNvZmFzY29yZS5yZXN1bHRzXzI2MDcyNzAwMl9BQT?_fn=other&as=other&c=1|SPORTS|ZGV2PVNvZmFzY29yZSZ0PXh4YXBrJnM9OTMwNDQwNjImdm49MjYuMDcuMjcmdmM9MjYwNzI3MDAy';
  const FAKE_URL_ARM64 = 'https://download.pureapk.com/b/XAPK/Y29tLnNvZmFzY29yZS5yZXN1bHRzXzI2MDcyNzAwMl9BQT?_fn=other&as=other&c=1|SPORTS|ZGV2PVNvZmFzY29yZSZ0PXh4YXBrJnM9NTczMDI2NDImdm49MjYuMDcuMjcmdmM9MjYwNzI3MDAy';
  const FAKE_URL_V7A = 'https://download.pureapk.com/b/XAPK/Y29tLnNvZmFzY29yZS5yZXN1bHRzXzI2MDcyNzAwMl9BQT?_fn=other&as=other&c=1|SPORTS|ZGV2PVNvZmFzY29yZSZ0PXh4YXBrJnM9ODkyMTg2NDcmdm49MjYwNzI3MDAy';
  const FAKE_URL_OTHER = 'https://download.pureapk.com/b/XAPK/OTHER?_fn=other&as=other&c=1|SPORTS|ZGV2PVNvZmFzY29yZSZ0PXh4YXBrJnM9MTAwMCZ2bj05OS45OS45OSZ2Yz05OTk5OTk5OTk=';

  const FAKE_BODY = [
    'noise before',
    FAKE_URL_UNIV,
    FAKE_URL_ARM64,
    FAKE_URL_V7A,
    FAKE_URL_OTHER,
    'noise after',
  ].join('\n');

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('returns the smallest variant URL (arm64-v8a by size ordering)', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, text: () => Promise.resolve(FAKE_BODY) }),
    );

    const variantUrl = await resolveApkeepVariant(PKG, VER);
    expect(variantUrl).toBe(FAKE_URL_ARM64);
  });

  test('hits the APKPure protobuf endpoint with the correct headers', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, text: () => Promise.resolve('') }),
    );

    await resolveApkeepVariant(PKG, VER).catch(() => { /* expected — no URLs */ });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = global.fetch.mock.calls[0];
    expect(calledUrl).toBe(`https://api.pureapk.com/m/v3/cms/app_version?hl=en-US&package_name=${PKG}`);
    expect(calledInit.headers['x-cv']).toBe('3172501');
    expect(calledInit.headers['x-sv']).toBe('29');
    expect(calledInit.headers['x-gp']).toBe('1');
  });

  test('throws when APKPure returns no XAPK URLs for the requested version', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, text: () => Promise.resolve('no urls here') }),
    );

    await expect(resolveApkeepVariant(PKG, VER)).rejects.toThrow(/No APKPure XAPK URLs/);
  });

  test('throws when APKPure returns HTTP error', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: false, status: 500, text: () => Promise.resolve('') }),
    );

    await expect(resolveApkeepVariant(PKG, VER)).rejects.toThrow(/APKPure API returned 500/);
  });

  test('resolveApkeep returns the variant URL on success', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, text: () => Promise.resolve(FAKE_BODY) }),
    );

    const result = await resolveApkeep(PKG, VER);
    expect(result.source).toBe('apkeep');
    expect(result.url).toBe(FAKE_URL_ARM64);
    expect(execFile).not.toHaveBeenCalled();
  });

  test('resolveApkeep rejects when the resolver fails instead of returning an unusable page URL', async () => {
    global.fetch = jest.fn(() => Promise.reject(new Error('network down (mocked)')));

    await expect(resolveApkeep(PKG, VER, { execFileImpl: execFile }))
      .rejects.toThrow(/apkeep resolver failed: .*network down/);
    expect(execFile).not.toHaveBeenCalled();
  });
});
