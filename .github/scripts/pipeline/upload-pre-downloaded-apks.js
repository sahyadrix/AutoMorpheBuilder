#!/usr/bin/env node
'use strict';

/**
 * @file upload-pre-downloaded-apks.js
 * @description
 * Uploads each successfully pre-downloaded app directory under `tools/apks/<pkg>/`
 * as its own GitHub Actions artifact named `pre-downloaded-<pkg>`.
 *
 * Why per-app artifacts instead of one combined zip:
 *   `actions/download-artifact` cannot extract a single subfolder from a shared
 *   archive. Splitting into one artifact per app lets every parallel `build`
 *   matrix job pull only its own APK (~80-150 MB) instead of the entire
 *   ~1.5-2 GB archive.
 *
 * Uses `@actions/artifact` v6+ via dynamic ESM `import()` so this file stays
 * CommonJS-compatible with `.github/actions/upload-pre-downloaded-apks/action.yml`.
 * If `@actions/artifact` cannot be loaded, logs a warning and returns cleanly so
 * downstream matrix jobs fall back to downloading/caching APKs.
 *
 * Environment:
 *   TOOLS_DIR      optional  default `./tools`
 *   APK_DIR        optional  default `${TOOLS_DIR}/apks`
 *   RESULTS_DIR    optional  default `${RUNNER_TEMP:-/tmp}/download_results`
 *   RETENTION_DAYS optional  default `1`
 */

const fs = require('node:fs');
const path = require('node:path');

// ---------------------------------------------------------------------------
// 1. Configuration
// ---------------------------------------------------------------------------

const TOOLS_DIR = process.env.TOOLS_DIR || './tools';
const APK_DIR = process.env.APK_DIR || path.join(TOOLS_DIR, 'apks');
const RESULTS_DIR = process.env.RESULTS_DIR || path.join(process.env.RUNNER_TEMP || '/tmp', 'download_results');
const RETENTION_DAYS = Math.max(1, parseInt(process.env.RETENTION_DAYS || '1', 10) || 1);
const APK_EXTENSIONS = new Set(['.apk', '.xapk', '.apkm', '.apks']);

// ---------------------------------------------------------------------------
// 2. File & Output Helpers
// ---------------------------------------------------------------------------

/**
 * Recursively collect APK bundle files inside an app directory.
 *
 * @param {string} dir
 * @returns {string[]}
 */
function collectApkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectApkFiles(full));
    } else if (entry.isFile() && APK_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push(full);
    }
  }
  return files;
}

/**
 * Read successfully pre-downloaded package IDs from `downloaded.txt`.
 * Falls back to scanning subdirectories of `APK_DIR` if the manifest is absent.
 *
 * @returns {string[]}
 */
function listDownloadedApps() {
  const manifest = path.join(RESULTS_DIR, 'downloaded.txt');
  if (fs.existsSync(manifest)) {
    return fs
      .readFileSync(manifest, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }
  if (!fs.existsSync(APK_DIR)) return [];
  return fs
    .readdirSync(APK_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/**
 * Append a key=value entry to GITHUB_OUTPUT when running in GitHub Actions.
 *
 * @param {string} name
 * @param {string} value
 */
function writeGithubOutput(name, value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  fs.appendFileSync(outputPath, `${name}=${value}\n`, 'utf8');
}

// ---------------------------------------------------------------------------
// 3. ESM Artifact Client Loader
// ---------------------------------------------------------------------------

/**
 * Dynamically import `@actions/artifact` (ESM-only in v6+).
 *
 * @returns {Promise<{ DefaultArtifactClient: Function }>}
 */
async function loadArtifactModule() {
  return import('@actions/artifact');
}

// ---------------------------------------------------------------------------
// 4. Main Entrypoint
// ---------------------------------------------------------------------------

/**
 * Upload one uncompressed artifact per pre-downloaded app.
 *
 * @param {object} [opts={}]
 * @param {() => Promise<{ DefaultArtifactClient: Function }>} [opts.loadModule]
 */
async function main({ loadModule = loadArtifactModule } = {}) {
  const uploadedApps = [];

  let DefaultArtifactClient;
  try {
    ({ DefaultArtifactClient } = await loadModule());
  } catch {
    console.log('::warning::@actions/artifact is not installed; skipping per-app pre-download artifact uploads.');
    writeGithubOutput('uploaded-apps', JSON.stringify(uploadedApps));
    return;
  }

  if (typeof DefaultArtifactClient !== 'function') {
    console.log('::warning::@actions/artifact DefaultArtifactClient export missing; skipping per-app uploads.');
    writeGithubOutput('uploaded-apps', JSON.stringify(uploadedApps));
    return;
  }

  const apps = listDownloadedApps();
  if (apps.length === 0) {
    console.log('No pre-downloaded apps found; nothing to upload.');
    writeGithubOutput('uploaded-apps', JSON.stringify(uploadedApps));
    return;
  }

  const client = new DefaultArtifactClient();

  for (const pkg of apps) {
    const appDir = path.join(APK_DIR, pkg);
    const files = collectApkFiles(appDir);
    if (files.length === 0) {
      console.log(`  [${pkg}] no APK files found in ${appDir}; skipping.`);
      continue;
    }

    const artifactName = `pre-downloaded-${pkg}`;
    try {
      const { id, size } = await client.uploadArtifact(artifactName, files, appDir, {
        retentionDays: RETENTION_DAYS,
        // APK bundles are already compressed; compressionLevel 0 saves CPU.
        compressionLevel: 0,
      });
      const sizeMb = typeof size === 'number' ? (size / 1048576).toFixed(1) : '?';
      console.log(`  ✓ Uploaded ${artifactName} (${sizeMb} MB, id=${id})`);
      uploadedApps.push(pkg);
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      console.log(`  ::warning::Failed to upload ${artifactName}: ${msg}`);
    }
  }

  writeGithubOutput('uploaded-apps', JSON.stringify(uploadedApps));
  console.log(`Per-app pre-download upload complete (${uploadedApps.length}/${apps.length} uploaded).`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`::warning::Per-app artifact upload failed: ${err && err.message ? err.message : err}`);
    writeGithubOutput('uploaded-apps', '[]');
    // Do not fail check-versions — matrix jobs can still fall back to downloading/caching.
    process.exit(0);
  });
}

module.exports = { collectApkFiles, listDownloadedApps, writeGithubOutput, loadArtifactModule, main };
