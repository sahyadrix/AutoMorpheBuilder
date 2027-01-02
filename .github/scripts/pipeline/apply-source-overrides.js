#!/usr/bin/env node
'use strict';

/**
 * @file apply-source-overrides.js
 * @description
 * Merges discovered per-source base URL/path overrides (emitted as JSON snippets
 * by build jobs) into `config.json` in a single atomic commit during
 * `create-release` (no parallel git conflicts).
 *
 * Respects `config.auto_update_urls === true` and never overwrites an override
 * that the user already configured.
 *
 * Snippet schema (one or more apps per JSON file):
 *   {
 *     "com.example.app": {
 *       "apkmirror_path": "publisher/slug",
 *       "uptodown_url": "https://slug.en.uptodown.com/android",
 *       "apkcombo_url": "https://apkcombo.com/slug/com.example.app",
 *       "apkcube_url": "https://apkcube.com/com.example.app"
 *     }
 *   }
 */

const fs = require('node:fs');
const path = require('node:path');

const URL_FIELDS = ['apkpure_url', 'uptodown_url', 'apkcombo_url', 'apkcube_url'];
const APKMIRROR_PATH_RE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/i;

function isValidOverride(field, value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (field === 'apkmirror_path') return APKMIRROR_PATH_RE.test(trimmed);
  if (URL_FIELDS.includes(field)) return trimmed.startsWith('https://');
  return false;
}

function mergeSourceOverrides(config, snippets) {
  if (!config || config.auto_update_urls !== true || !config.patch_repos) {
    return { updated: false, applied: [] };
  }
  const applied = [];
  for (const snippet of snippets) {
    if (!snippet || typeof snippet !== 'object') continue;
    for (const [buildId, fields] of Object.entries(snippet)) {
      const target = config.patch_repos[buildId];
      if (!target || !fields || typeof fields !== 'object') continue;
      for (const field of ['apkmirror_path', ...URL_FIELDS]) {
        if (target[field]) continue; // Never overwrite user-configured override
        const raw = fields[field];
        if (!isValidOverride(field, raw)) continue;
        target[field] = raw.trim();
        applied.push(`${buildId}.${field}`);
      }
    }
  }
  return { updated: applied.length > 0, applied };
}

/**
 * Read a JSON file without a prior `existsSync` check (avoids TOCTOU races).
 * Returns `null` when missing or malformed.
 *
 * @param {string} filePath
 * @returns {object|null}
 */
function readJsonOrNull(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    return null;
  }
}

/**
 * Write JSON atomically using a sibling temp file + rename so `config.json`
 * is never left truncated or half-written.
 *
 * @param {string} filePath
 * @param {object} data
 */
function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.tmp`);
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore cleanup error */ }
    throw err;
  }
}

function main() {
  const configFile = process.env.CONFIG_FILE || 'config.json';
  const snippetDir = process.env.SNIPPET_DIR || 'source-overrides';

  let files;
  try {
    files = fs.readdirSync(snippetDir).filter((f) => f.endsWith('.json')).sort();
  } catch (err) {
    if (err && err.code === 'ENOENT') return;
    throw err;
  }
  if (files.length === 0) return;

  const config = readJsonOrNull(configFile);
  if (!config) return;

  const snippets = files
    .map((file) => readJsonOrNull(path.join(snippetDir, file)))
    .filter(Boolean);

  const { updated, applied } = mergeSourceOverrides(config, snippets);
  if (!updated) {
    console.log('No new source URL overrides to backfill.');
    return;
  }

  writeJsonAtomic(configFile, config);
  console.log(`Backfilled ${applied.length} source override(s): ${applied.join(', ')}`);
}

/**
 * Record a dynamically discovered base source override (e.g. `uptodown_url`,
 * `apkcombo_url`, `apkcube_url`, `apkmirror_path`) into `SOURCE_OVERRIDE_FILE`
 * so `create-release` can backfill `config.json` atomically after the build.
 * No-op when `filePath` (or `process.env.SOURCE_OVERRIDE_FILE`) is unset.
 *
 * @param {string} buildId
 * @param {string} field
 * @param {string} value
 * @param {string} [filePath=process.env.SOURCE_OVERRIDE_FILE]
 * @returns {boolean}
 */
function recordDiscoveredOverride(buildId, field, value, filePath = process.env.SOURCE_OVERRIDE_FILE) {
  if (!filePath || !buildId || !isValidOverride(field, value)) return false;
  const existing = readJsonOrNull(filePath) || {};
  if (!existing[buildId] || typeof existing[buildId] !== 'object') {
    existing[buildId] = {};
  }
  existing[buildId][field] = value.trim();
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    writeJsonAtomic(filePath, existing);
    return true;
  } catch {
    return false;
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  isValidOverride,
  mergeSourceOverrides,
  readJsonOrNull,
  writeJsonAtomic,
  recordDiscoveredOverride,
};
