'use strict';

/**
 * .github/scripts/__tests__/prune-old-releases-cli.test.js
 *
 * Validation and execution tests for `main()` in
 * `.github/scripts/prune-old-releases.js`.
 *
 * Covers:
 *   1. Failing fast when `GH_TOKEN`, `KEEP_COUNT`, `CONFIG_FILE`, or
 *      `patch_repos` is invalid/missing.
 *   2. Deleting only tags beyond `KEEP_COUNT` when `gh` returns releases.
 *   3. Exiting cleanly (warning only) when a single delete call fails.
 */

/* ------------------------------------------------------------------ */
/* Imports                                                             */
/* ------------------------------------------------------------------ */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const ORIGINAL_ENV = { ...process.env };

/** Load a fresh module copy with updated environment variables. */
function loadPruner(env = {}) {
  jest.resetModules();
  Object.assign(process.env, env);
  return require('../prune-old-releases');
}

/* ------------------------------------------------------------------ */
/* Test suite                                                          */
/* ------------------------------------------------------------------ */

describe('prune-old-releases main()', () => {
  let dir;
  let configPath;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prune-cli-'));
    configPath = path.join(dir, 'config.json');
    fs.writeFileSync(
      configPath,
      JSON.stringify({ patch_repos: { 'com.example.app': { name: 'demo' } } }),
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.resetModules();
    for (const key of Object.keys(process.env)) {
      if (!(key in ORIGINAL_ENV)) delete process.env[key];
    }
    Object.assign(process.env, ORIGINAL_ENV);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('exits 1 when GH_TOKEN is missing', () => {
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`EXIT:${code}`);
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const { main } = loadPruner({ GH_TOKEN: '', CONFIG_FILE: configPath, KEEP_COUNT: '2' });
    expect(() => main()).toThrow('EXIT:1');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  test.each(['-1', 'abc'])('exits 1 for invalid KEEP_COUNT=%s', (badCount) => {
    jest.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`EXIT:${code}`);
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const { main } = loadPruner({ GH_TOKEN: 'tok', CONFIG_FILE: configPath, KEEP_COUNT: badCount });
    expect(() => main()).toThrow('EXIT:1');
  });

  test('exits 1 when CONFIG_FILE cannot be read', () => {
    jest.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`EXIT:${code}`);
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const { main } = loadPruner({
      GH_TOKEN: 'tok',
      CONFIG_FILE: path.join(dir, 'missing.json'),
      KEEP_COUNT: '2',
    });
    expect(() => main()).toThrow('EXIT:1');
  });

  test('exits 1 when patch_repos is empty', () => {
    fs.writeFileSync(configPath, JSON.stringify({ patch_repos: {} }));
    jest.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`EXIT:${code}`);
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const { main } = loadPruner({ GH_TOKEN: 'tok', CONFIG_FILE: configPath, KEEP_COUNT: '2' });
    expect(() => main()).toThrow('EXIT:1');
  });

  test('exits 1 when listing releases fails', () => {
    jest.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`EXIT:${code}`);
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(childProcess, 'execFileSync').mockImplementation(() => {
      throw new Error('api unavailable');
    });

    const { main } = loadPruner({ GH_TOKEN: 'tok', CONFIG_FILE: configPath, KEEP_COUNT: '2' });
    expect(() => main()).toThrow('EXIT:1');
  });

  test('prunes only releases beyond KEEP_COUNT and tolerates a single delete error', () => {
    const releases = [
      { tagName: 'demo-v3.0-v1', publishedAt: '2026-12-03T00:00:00Z', assets: [] },
      { tagName: 'demo-v2.0-v1', publishedAt: '2026-12-02T00:00:00Z', assets: [] },
      { tagName: 'demo-v1.0-v1', publishedAt: '2026-12-01T00:00:00Z', assets: [] },
    ];
    const execSpy = jest.spyOn(childProcess, 'execFileSync').mockImplementation((cmd, args) => {
      if (args[0] === 'api') return `${releases.map((r) => JSON.stringify(r)).join('\n')}\n`;
      if (args[0] === 'release' && args[1] === 'delete' && args[2] === 'demo-v1.0-v1') {
        throw new Error('release already deleted');
      }
      return '';
    });
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    const { main } = loadPruner({ GH_TOKEN: 'tok', CONFIG_FILE: configPath, KEEP_COUNT: '1' });
    main();

    const deleted = execSpy.mock.calls
      .filter(([, args]) => args[0] === 'release' && args[1] === 'delete')
      .map(([, args]) => args[2]);
    expect(deleted).toEqual(['demo-v1.0-v1', 'demo-v2.0-v1']);
    expect(logSpy.mock.calls.flat().join('\n')).toMatch(/demo-v1\.0-v1/);
  });

  test('logs a no-op notice when no releases exceed KEEP_COUNT', () => {
    const releases = [
      { tagName: 'demo-v1.0-v1', publishedAt: '2026-12-01T00:00:00Z', assets: [] },
    ];
    const execSpy = jest.spyOn(childProcess, 'execFileSync').mockReturnValue(
      `${JSON.stringify(releases[0])}\n`,
    );
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    const { main } = loadPruner({ GH_TOKEN: 'tok', CONFIG_FILE: configPath, KEEP_COUNT: '2' });
    main();

    expect(execSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalled();
  });
});
