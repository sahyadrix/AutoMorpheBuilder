'use strict';

/**
 * aapt version-validation helpers extracted from
 * `.github/scripts/unified-downloader.js`.
 *
 * The downloader calls `validateApkVersion` after a download to
 * confirm the APK actually matches the requested version — APK
 * caches can be stale, upstream CDNs can serve a different build,
 * and the merge step needs the right version regardless of how
 * the file got there.
 *
 * Two pieces:
 *   - `parseVersionFromBadging(stdout)` — extract `versionName='X'`
 *     from the badging dump. Pure regex on the captured aapt
 *     output. No I/O, no shell.
 *   - `validateApkVersion(apkPath, expectedVersion, opts)` —
 *     shell out to aapt (or aapt2), parse the badging output,
 *     compare against the expected version. Returns the same
 *     `{ valid, actualVersion, error? }` shape callers already
 *     destructure.
 *
 * The `execFileSyncImpl` injection lets tests pin the aapt
 * subprocess without standing up the real Android SDK build
 * tools; production callers omit it and get the standard
 * `child_process.execFileSync`. The argv-form invocation avoids
 * any shell interpolation of `apkPath` (defense-in-depth for an
 * untrusted download whose filename originates upstream).
 */

const { versionMatches } = require('./version-match');

const VERSION_NAME_RE = /versionName='([^']+)'/;
const PACKAGE_NAME_RE = /package:\s*name='([^']+)'/;

/**
 * Extract `package: name='X'` from an aapt/aapt2 badging dump.
 *
 * @param {string} badgingStdout
 * @returns {string|null}
 */
function parsePackageNameFromBadging(badgingStdout) {
  if (typeof badgingStdout !== 'string') return null;
  const match = badgingStdout.match(PACKAGE_NAME_RE);
  return match ? match[1] : null;
}

/**
 * Extract `versionName='X'` from an aapt/aapt2 badging dump.
 *
 * @param {string} badgingStdout Raw stdout from
 *   `aapt[aapt2] dump badging <apkPath>`.
 * @returns {string|null} The captured version, or null when the
 *   badging dump doesn't carry a versionName line (rare — only
 *   happens for malformed APKs or non-Android zip inputs).
 */
function parseVersionFromBadging(badgingStdout) {
  if (typeof badgingStdout !== 'string') return null;
  const match = badgingStdout.match(VERSION_NAME_RE);
  return match ? match[1] : null;
}

/**
 * Validate APK version matches expected version using aapt.
 *
 * Tries `aapt` first, then falls back to `aapt2` (the modern
 * build-tool) if `aapt` is missing or fails on the input. Both
 * invocations use argv arrays so `apkPath` is never interpolated
 * into a shell string. The split here means the test surface
 * only has to stub one execFileSyncImpl to drive both branches.
 *
 * @param {string} apkPath Absolute path to the downloaded APK.
 * @param {string} expectedVersion The version the resolver
 *   targeted — typically the packageId's version pulled from
 *   config.json / patches-list.json.
 * @param {object} [opts]
 * @param {() => number} [opts.timeoutMs] Time left for each aapt call.
 * @param {(cmd: string, args: string[], options?: object) => string|Buffer} [opts.execFileSyncImpl]
 *   Override for the aapt subprocess. Tests pass a stub that
 *   returns canned badging output. Production callers omit it.
 * @returns {{ valid: boolean, actualVersion: string, error?: string }}
 *   `valid: true` means the captured version matched
 *   `expectedVersion`. `valid: false` carries `error` with the
 *   reason (no aapt, no versionName, mismatch).
 */
/**
 * Return candidate `aapt` / `aapt2` executable paths, preferring `PATH`
 * entries and falling back to `$ANDROID_HOME/build-tools/<ver>/` when the
 * binary was restored without updating `PATH`.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {string[]}
 */
function findAaptCandidates(env = process.env) {
  const fs = require('node:fs');
  const path = require('node:path');
  const candidates = ['aapt', 'aapt2'];
  const sdkHome = env.ANDROID_HOME || '/tmp/android-sdk';
  const btRoot = path.join(sdkHome, 'build-tools');
  try {
    const versions = fs.readdirSync(btRoot).sort().reverse();
    for (const ver of versions) {
      for (const bin of ['aapt', 'aapt2']) {
        const full = path.join(btRoot, ver, bin);
        if (fs.existsSync(full)) candidates.push(full);
      }
    }
  } catch { /* ANDROID_HOME/build-tools not present */ }
  return candidates;
}

/**
 * Return false only when `apkPath` exists on disk, has at least 4 bytes, and
 * does not start with the ZIP local-file-header magic (`PK\x03\x04`).
 * Avoids noisy repeated `aapt dump badging` failures on HTML/error payloads.
 *
 * @param {string} apkPath
 * @returns {boolean}
 */
function hasZipMagicOrUnreadable(apkPath) {
  const fs = require('node:fs');
  let fd;
  try {
    fd = fs.openSync(apkPath, 'r');
    const buf = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, buf, 0, 4, 0);
    if (bytesRead < 4) return false;
    return buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  } catch {
    return true;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function validateApkVersion(apkPath, expectedVersion, opts = {}) {
  // Fast-fail on HTML/error payloads before invoking aapt/aapt2 repeatedly.
  if (!hasZipMagicOrUnreadable(apkPath)) {
    return {
      valid: false,
      actualVersion: 'unknown',
      error: 'downloaded file is not a valid APK/ZIP archive',
    };
  }

  // Lazy require so the module-load cost only hits the
  // validateApkVersion path (it's not used by the URL-only
  // resolver paths).
  const { execFileSync } = require('node:child_process');
  const execFileSyncImpl = opts.execFileSyncImpl || execFileSync;
  const candidates = opts.execFileSyncImpl ? ['aapt', 'aapt2'] : findAaptCandidates();

  let output;
  let lastExecError = null;
  let foundBinary = false;

  for (const bin of candidates) {
    try {
      output = execFileSyncImpl(bin, ['dump', 'badging', apkPath], {
        encoding: 'utf8',
        timeout: opts.timeoutMs?.(),
      });
      foundBinary = true;
      lastExecError = null;
      break;
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      foundBinary = true;
      lastExecError = err;
    }
  }

  if (lastExecError || !foundBinary) {
    if (!foundBinary) {
      return {
        valid: false,
        actualVersion: 'unknown',
        error: 'aapt not available - cannot validate version',
      };
    }
    const detail = (lastExecError.stderr || lastExecError.message || 'failed to read APK metadata')
      .toString()
      .split('\n')[0]
      .trim()
      .slice(0, 140);
    return {
      valid: false,
      actualVersion: 'unknown',
      error: `aapt dump failed: ${detail}`,
    };
  }

  const actualVersion = parseVersionFromBadging(output);
  const actualPackage = parsePackageNameFromBadging(output);

  if (opts.expectedPackage && actualPackage && actualPackage !== opts.expectedPackage) {
    return {
      valid: false,
      actualVersion: actualVersion || 'unknown',
      actualPackage,
      error: `package mismatch: got ${actualPackage}, wanted ${opts.expectedPackage}`,
    };
  }

  if (!actualVersion) {
    return {
      valid: false,
      actualVersion: 'unknown',
      error: 'could not extract version from APK',
    };
  }

  if (!versionMatches(actualVersion, expectedVersion)) {
    return {
      valid: false,
      actualVersion,
      error: `version mismatch: got ${actualVersion}, wanted ${expectedVersion}`,
    };
  }

  return { valid: true, actualVersion };
}

module.exports = {
  parseVersionFromBadging,
  parsePackageNameFromBadging,
  findAaptCandidates,
  validateApkVersion,
};
