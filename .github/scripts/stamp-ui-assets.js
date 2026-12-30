'use strict';

/**
 * Stamps a cache-busting `?v=<version>` query parameter onto local CSS, JS,
 * image, and ES-module import references inside the built GitHub Pages copy of
 * `ui/` so visitors receive updated UI assets immediately after every deploy
 * without manual hard refreshes (`Ctrl+Shift+R`).
 *
 * Usage:
 *   ASSET_VERSION=abc1234 node .github/scripts/stamp-ui-assets.js ui
 */

const fs = require('node:fs');
const path = require('node:path');

const HTML_ASSET_RE = /((?:href|src)=")(assets\/[^"?#]+\.(?:css|js|png|svg))(?:\?v=[^"#]*)?(")/g;
const ESM_IMPORT_RE = /(from\s+['"])(\.\/[^'"?#]+\.js)(?:\?v=[^'"#]*)?(['"])/g;

/**
 * Rewrite local asset references in HTML content to include `?v=<version>`.
 *
 * @param {string} html
 * @param {string} version Short commit SHA or version token.
 * @returns {string}
 */
function stampHtml(html, version) {
  const v = encodeURIComponent(version);
  return html.replace(HTML_ASSET_RE, `$1$2?v=${v}$3`);
}

/**
 * Rewrite relative ES-module imports in JS content to include `?v=<version>`.
 *
 * @param {string} js
 * @param {string} version Short commit SHA or version token.
 * @returns {string}
 */
function stampJsImports(js, version) {
  const v = encodeURIComponent(version);
  return js.replace(ESM_IMPORT_RE, `$1$2?v=${v}$3`);
}

/**
 * Read a regular file atomically via file descriptor (avoids check-then-use races).
 * Returns `null` when the path does not exist or is not a regular file.
 *
 * @param {string} filePath
 * @returns {string|null}
 */
function readRegularFileIfExists(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return null;
    return fs.readFileSync(fd, 'utf8');
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'EISDIR')) return null;
    throw err;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Stamp `index.html` and all top-level ES module files under `assets/`.
 *
 * @param {object} params
 * @param {string} params.uiDir Path to the `ui/` directory copy to stamp.
 * @param {string} params.version Version token (e.g. short commit SHA).
 * @returns {{ htmlUpdated: boolean, jsFilesUpdated: string[] }}
 */
function stampUiAssets({ uiDir, version }) {
  const cleanVersion = String(version || '').trim();
  if (!cleanVersion) {
    throw new Error('stampUiAssets requires a non-empty version token');
  }

  let htmlUpdated = false;
  const indexPath = path.join(uiDir, 'index.html');
  const indexOriginal = readRegularFileIfExists(indexPath);
  if (indexOriginal !== null) {
    const stamped = stampHtml(indexOriginal, cleanVersion);
    if (stamped !== indexOriginal) {
      fs.writeFileSync(indexPath, stamped, 'utf8');
      htmlUpdated = true;
    }
  }

  const jsFilesUpdated = [];
  const assetsDir = path.join(uiDir, 'assets');
  let entries = [];
  try {
    entries = fs.readdirSync(assetsDir);
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err;
  }
  for (const entry of entries) {
    if (!entry.endsWith('.js')) continue;
    const fullPath = path.join(assetsDir, entry);
    const original = readRegularFileIfExists(fullPath);
    if (original === null) continue;
    const stamped = stampJsImports(original, cleanVersion);
    if (stamped !== original) {
      fs.writeFileSync(fullPath, stamped, 'utf8');
      jsFilesUpdated.push(entry);
    }
  }

  return { htmlUpdated, jsFilesUpdated };
}

if (require.main === module) {
  const uiDir = path.resolve(process.argv[2] || 'ui');
  const rawSha = process.env.ASSET_VERSION || process.env.GITHUB_SHA || '';
  const version = rawSha.slice(0, 7);
  if (!version) {
    console.error('Error: set ASSET_VERSION or GITHUB_SHA before running stamp-ui-assets.js');
    process.exit(1);
  }
  const result = stampUiAssets({ uiDir, version });
  console.log(`Stamped UI assets with ?v=${version} (index.html=${result.htmlUpdated}, js=${result.jsFilesUpdated.join(', ') || 'none'})`);
}

module.exports = { stampHtml, stampJsImports, stampUiAssets };
