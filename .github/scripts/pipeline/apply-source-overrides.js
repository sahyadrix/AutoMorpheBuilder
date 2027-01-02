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

function main() {
  const configFile = process.env.CONFIG_FILE || 'config.json';
  const snippetDir = process.env.SNIPPET_DIR || 'source-overrides';
  if (!fs.existsSync(configFile) || !fs.existsSync(snippetDir)) return;

  const files = fs.readdirSync(snippetDir).filter((f) => f.endsWith('.json')).sort();
  if (files.length === 0) return;

  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const snippets = [];
  for (const file of files) {
    try {
      snippets.push(JSON.parse(fs.readFileSync(path.join(snippetDir, file), 'utf8')));
    } catch {
      // Ignore malformed snippet file rather than failing release publishing.
    }
  }

  const { updated, applied } = mergeSourceOverrides(config, snippets);
  if (!updated) {
    console.log('No new source URL overrides to backfill.');
    return;
  }

  fs.writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  console.log(`Backfilled ${applied.length} source override(s): ${applied.join(', ')}`);
}

if (require.main === module) {
  main();
}

module.exports = { isValidOverride, mergeSourceOverrides };
