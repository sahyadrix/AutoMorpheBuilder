'use strict';

/**
 * .github/scripts/__tests__/create-release-parallel.test.js
 *
 * Parallel-mode integration tests for `.github/scripts/pipeline/create_release.sh`.
 *
 * Exercises `RELEASE_CONCURRENCY > 1` (the path used by `morphe-build.yml`):
 *   1. Per-app `SHA256SUMS` and `build-inputs.json` stay isolated (no overwrites).
 *   2. `PUBLISHED_TAGS_FILE` is merged in sorted deterministic order after `wait`.
 *   3. A failure in one worker does not block others and still exits non-zero.
 *   4. Invalid `RELEASE_CONCURRENCY` values fail fast with a clear error.
 */

/* ------------------------------------------------------------------ */
/* Imports and fixture setup                                           */
/* ------------------------------------------------------------------ */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.resolve(__dirname, '../pipeline/create_release.sh');

/** Write an executable bash stub inside `binDir`. */
function stub(binDir, name, body) {
  fs.writeFileSync(path.join(binDir, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
}

/* ------------------------------------------------------------------ */
/* Test suite                                                          */
/* ------------------------------------------------------------------ */

describe('create_release.sh parallel publishing', () => {
  let dir;
  let apks;
  let binDir;
  let publishedFile;
  let uploadLog;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'create-release-par-'));
    apks = path.join(dir, 'apks');
    binDir = path.join(dir, 'bin');
    publishedFile = path.join(dir, 'published.txt');
    uploadLog = path.join(dir, 'uploads.log');
    fs.mkdirSync(apks);
    fs.mkdirSync(binDir);
    fs.writeFileSync(uploadLog, '');

    // Four sample signed APKs (deliberately ordered non-alphabetically).
    for (const name of ['gamma-v3-p3', 'alpha-v1-p1', 'delta-v4-p4', 'beta-v2-p2']) {
      fs.writeFileSync(path.join(apks, `${name}.apk`), `apk-bytes-${name}`);
    }

    // Minimal build-fingerprint stub returning one digest per app.
    stub(binDir, 'node', 'echo \'{"alpha":"d1","beta":"d2","gamma":"d3","delta":"d4"}\'');

    // Stub `gh` to verify uploaded SHA256SUMS and build-inputs.json contents
    // belong strictly to the target release tag during concurrent execution.
    stub(binDir, 'gh', `
set -euo pipefail
sub="\${2:-}"
tag="\${3:-}"
if [ "$sub" = "view" ]; then
  exit 1
fi
if [ "$sub" = "upload" ]; then
  file="$4"
  base="$(basename "$file")"
  if [ "$base" = "build-inputs.json" ]; then
    actual_tag="$(jq -r '.releaseTag' "$file")"
    if [ "$actual_tag" != "$tag" ]; then
      echo "RACE: build-inputs.json for $tag had releaseTag=$actual_tag" >&2
      exit 9
    fi
  elif [ "$base" = "SHA256SUMS" ]; then
    if ! grep -q "\${tag}.apk" "$file"; then
      echo "RACE: SHA256SUMS for $tag missing \${tag}.apk" >&2
      exit 9
    fi
  fi
  printf '%s:%s\\n' "$tag" "$base" >> "$UPLOAD_LOG"
  exit 0
fi
if [ "$sub" = "edit" ] && [ -n "\${FAIL_EDIT_TAG:-}" ] && [ "$tag" = "$FAIL_EDIT_TAG" ]; then
  exit 1
fi
exit 0
`);
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Run `create_release.sh` with the supplied environment overrides. */
  function runScript(extraEnv = {}) {
    return spawnSync('bash', [script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
        APKS_DIR: apks,
        CLI_VERSION: 'v2.8.0',
        REPO_VERSIONS: '{}',
        RELEASE_PACING_SECONDS: '0',
        RELEASE_CONCURRENCY: '4',
        PUBLISHED_TAGS_FILE: publishedFile,
        UPLOAD_LOG: uploadLog,
        ...extraEnv,
      },
    });
  }

  test('publishes concurrently with isolated per-app checksums/provenance and sorted tags', () => {
    const result = runScript();
    expect(result.status).toBe(0);

    // Merged tag output must be strictly sorted regardless of worker finish order.
    expect(fs.readFileSync(publishedFile, 'utf8')).toBe(
      'alpha-v1-p1\nbeta-v2-p2\ndelta-v4-p4\ngamma-v3-p3\n',
    );

    const uploads = fs.readFileSync(uploadLog, 'utf8').trim().split('\n');
    for (const tag of ['alpha-v1-p1', 'beta-v2-p2', 'delta-v4-p4', 'gamma-v3-p3']) {
      expect(uploads).toContain(`${tag}:SHA256SUMS`);
      expect(uploads).toContain(`${tag}:build-inputs.json`);
    }
  });

  test('isolates a single worker failure and records only completed releases', () => {
    const result = runScript({ FAIL_EDIT_TAG: 'beta-v2-p2' });
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toContain('beta');
    expect(fs.readFileSync(publishedFile, 'utf8')).toBe(
      'alpha-v1-p1\ndelta-v4-p4\ngamma-v3-p3\n',
    );
  });

  test.each(['0', '-1', 'abc'])('rejects invalid RELEASE_CONCURRENCY=%s', (value) => {
    const result = runScript({ RELEASE_CONCURRENCY: value });
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toMatch(/RELEASE_CONCURRENCY/);
  });
});
