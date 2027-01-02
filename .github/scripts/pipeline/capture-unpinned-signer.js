#!/usr/bin/env node
'use strict';

/**
 * @file capture-unpinned-signer.js
 * @description
 * Extracts the verified SHA-256 signing certificate digest for an unpinned app
 * using `SignerDigests.java` (via `src/download/signer.js`'s `unlistedEntry`),
 * never by parsing `apksigner` or `keytool` stdout text (whose certificate
 * subject string is attacker-controlled).
 *
 * Flow:
 *   1. Resolve virtual build IDs (e.g. `sbrowserx`) to their Android `source_package`.
 *   2. Skip immediately if the package is already pinned in `apk-signers.json`.
 *   3. Extract verified certificate digests via `SignerDigests.java`.
 *   4. Cross-check against upstream `patches-list.json` `signatures[]` when present
 *      (hard-fails on mismatch to block tampered APKs).
 *   5. Write `out-signers/<pkgId>.json` atomically for `create-release` to commit.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { findApksignerJar, unlistedEntry, readSigners } = require('../../../src/download/signer');
const { readPatchList, verifyUnpinnedSigner } = require('./verify-unpinned-signer');

// ---------------------------------------------------------------------------
// 1. Atomic Write & Package Resolution Helpers
// ---------------------------------------------------------------------------

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function resolvePackageId(config, appId) {
  return config?.patch_repos?.[appId]?.source_package || appId;
}

// ---------------------------------------------------------------------------
// 2. Core Capture Logic (Pure / Injectable for Tests)
// ---------------------------------------------------------------------------

/**
 * Cross-check an already-extracted unpinned signer entry against upstream
 * `patches-list.json` `signatures[]` and write `out-signers/<pkgId>.json`
 * atomically. Used both pre-merge in `download-supported-apk.js` (before
 * APKEditor invalidates a bundle's original signature) and by the CLI step.
 */
function writeVerifiedSignerSnippet({
  pkgId,
  entry,
  patchList = null,
  outDir = 'out-signers',
}) {
  const sha256 = Array.isArray(entry?.sha256) ? String(entry.sha256[0] || '').toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    return {
      status: 'extract-failed',
      pkgId,
      error: 'SignerDigests returned no valid 64-hex SHA-256 digest',
    };
  }

  const verify = verifyUnpinnedSigner({ pkgId, sha256, patchList });
  if (!verify.ok) {
    return {
      status: 'mismatch',
      pkgId,
      sha256,
      message: verify.message,
    };
  }

  const snippet = { [pkgId]: entry };
  const outFile = path.join(outDir, `${pkgId}.json`);
  writeJsonAtomic(outFile, snippet);

  return {
    status: 'captured',
    pkgId,
    sha256,
    outFile,
    verifyMessage: verify.message,
  };
}

function captureUnpinnedSigner({
  appId,
  apkPath,
  apkVersion = '',
  config,
  signers,
  patchList = null,
  apksignerJar = findApksignerJar(),
  java = 'java',
  run = execFileSync,
  outDir = 'out-signers',
  extract = unlistedEntry,
}) {
  const pkgId = resolvePackageId(config, appId);

  if (signers && Object.prototype.hasOwnProperty.call(signers, pkgId)) {
    return { status: 'already-pinned', pkgId };
  }

  const existingSnippet = path.join(outDir, `${pkgId}.json`);
  if (fs.existsSync(existingSnippet)) {
    return { status: 'already-captured', pkgId, outFile: existingSnippet };
  }

  let entry;
  try {
    entry = extract(apkPath, { apksignerJar, java, run }, apkVersion);
  } catch (err) {
    return {
      status: 'extract-failed',
      pkgId,
      error: String((err && err.message) || err).split('\n')[0],
    };
  }

  return writeVerifiedSignerSnippet({ pkgId, entry, patchList, outDir });
}

// ---------------------------------------------------------------------------
// 3. CLI Entrypoint
// ---------------------------------------------------------------------------

function main() {
  const appId = String(process.env.APP_ID || '').trim();
  const apkPath = String(process.env.APK || '').trim();
  const apkVersion = String(process.env.APK_VERSION || '').trim();
  const toolsDir = process.env.TOOLS_DIR || 'tools';
  const configFile = process.env.CONFIG_FILE || 'config.json';
  const signersFile = process.env.SIGNERS_FILE || path.join('.github', 'scripts', 'apk-signers.json');
  const outDir = process.env.OUT_DIR || 'out-signers';

  if (!appId || !apkPath) {
    console.error('::error::capture-unpinned-signer requires APP_ID and APK.');
    process.exit(2);
  }

  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const signers = readSigners(signersFile);
  const patchList = readPatchList(toolsDir);

  const result = captureUnpinnedSigner({
    appId,
    apkPath,
    apkVersion,
    config,
    signers,
    patchList,
    outDir,
  });

  if (result.status === 'already-pinned') {
    console.log(`${result.pkgId} is already pinned in apk-signers.json — skipping.`);
    return;
  }
  if (result.status === 'already-captured') {
    console.log(`Pre-merge signer snippet already captured for ${result.pkgId} (${result.outFile}).`);
    return;
  }
  if (result.status === 'extract-failed') {
    console.log(`::warning::Could not extract verified SHA-256 for ${result.pkgId} (from ${apkPath}): ${result.error}`);
    return;
  }
  if (result.status === 'mismatch') {
    console.error(`::error::${result.message}`);
    process.exit(1);
  }

  console.log(`::notice::${result.verifyMessage}`);
  console.log(`::notice::Captured new signer for ${result.pkgId} (${result.sha256})`);
}

if (require.main === module) {
  main();
}

module.exports = { captureUnpinnedSigner, writeVerifiedSignerSnippet, resolvePackageId, writeJsonAtomic };
