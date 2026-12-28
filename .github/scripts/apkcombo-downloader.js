#!/usr/bin/env node
'use strict';

/**
 * @file apkcombo-downloader.js
 * @description
 * Lightweight APKCombo downloader/resolver for AutoMorpheBuilder.
 *
 * Uses `cf_get.js` helpers (`getImpersonateTargets`, `isChallenge`,
 * `fetchFromSolverHtml`) to fetch APKCombo pages directly and fall back to the
 * local CF solver `/html` endpoint when challenged or unreachable.
 *
 * No mandatory `config.json` tag is required: it can resolve from `packageId`
 * via APKCombo's slug/package lookup, with optional `apkcombo_url` override if
 * configured for a specific app.
 *
 * CLI usage:
 *   node apkcombo-downloader.js <packageId> <version>
 */

const htmlParser = require('../../src/download/html');
const { loadConfig } = require('../../src/download/config');
const {
  isChallenge,
  fetchFromSolverHtml,
  getImpersonateTargets,
} = require('./cf_get');

// ---------------------------------------------------------------------------
// Constants & Config Lookup
// ---------------------------------------------------------------------------

/** @constant {string} Base origin for APKCombo requests. */
const APKCOMBO_ORIGIN = 'https://apkcombo.com';

/** @constant {number} Timeout (ms) for direct HTTP requests. */
const FETCH_TIMEOUT_MS = 20_000;

/**
 * Return the optional `apkcombo_url` configured for `packageId` in `config.json`,
 * or `null` when not specified (which is the expected default).
 *
 * @param {string} packageId Android package name (e.g., `com.example.app`).
 * @returns {string|null}
 */
function getApkcomboUrl(packageId) {
  const cfg = loadConfig();
  const entry =
    cfg?.patch_repos?.[packageId] ||
    (process.env.APK_BUILD_ID ? cfg?.patch_repos?.[process.env.APK_BUILD_ID] : null);
  const url = entry?.apkcombo_url;
  return typeof url === 'string' && url.trim() ? url.trim() : null;
}

/**
 * Normalize a relative or protocol-relative APKCombo href into an absolute URL.
 *
 * @param {string} href
 * @returns {string}
 */
function toAbsoluteUrl(href) {
  if (!href) return '';
  if (href.startsWith('http://') || href.startsWith('https://')) return href;
  if (href.startsWith('//')) return `https:${href}`;
  return `${APKCOMBO_ORIGIN}${href.startsWith('/') ? '' : '/'}${href}`;
}

// ---------------------------------------------------------------------------
// HTTP + Cloudflare Fallback
// ---------------------------------------------------------------------------

/**
 * Fetch HTML from `url`, falling back to `cf_get.fetchFromSolverHtml()` if the
 * direct request fails or returns a Cloudflare challenge page.
 *
 * @param {string} url
 * @returns {Promise<string>}
 */
async function fetchHtml(url) {
  const ua =
    getImpersonateTargets()[0]?.userAgent ||
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': ua,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    const text = await resp.text();
    if (resp.ok && text && !isChallenge(resp.status, text, resp.headers)) {
      return text;
    }

    console.error(
      `[apkcombo] Direct fetch challenged/failed (${resp.status}) for ${url}; trying cf-solver /html`,
    );
  } catch (err) {
    console.error(
      `[apkcombo] Direct fetch error for ${url}: ${err?.message || err}; trying cf-solver /html`,
    );
  }

  const { html } = await fetchFromSolverHtml(url);
  if (!html) {
    throw new Error(`APKCombo fetch failed (direct and cf-solver /html) for ${url}`);
  }
  return html;
}

// ---------------------------------------------------------------------------
// Version & Download URL Resolution
// ---------------------------------------------------------------------------

/**
 * Resolve the base APKCombo app URL using optional `apkcombo_url` override or
 * APKCombo's package-name URL path.
 *
 * @param {string} packageId
 * @returns {string}
 */
function buildAppBaseUrl(packageId) {
  const configured = getApkcomboUrl(packageId);
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  // Fallback slugless form; APKCombo redirects `/<pkg>/<pkg>/` or matches by package id.
  return `${APKCOMBO_ORIGIN}/${encodeURIComponent(packageId)}/${encodeURIComponent(packageId)}`;
}

/**
 * Resolve a direct APKCombo download URL for the exact `version` of `packageId`.
 *
 * @param {string} packageId Android package name.
 * @param {string} version Target version string (e.g., `1.2.3`).
 * @returns {Promise<{url: string, source: 'apkcombo'}>}
 */
async function resolveApkcomboUrl(packageId, version) {
  const baseUrl = buildAppBaseUrl(packageId);
  const versionsUrl = `${baseUrl}/old-versions/`;

  // Step 1: Load the older-versions listing page.
  console.error(`[apkcombo] Checking versions: ${versionsUrl}`);
  const versionsHtml = await fetchHtml(versionsUrl);
  const $v = htmlParser.load(versionsHtml);

  // Step 2: Match the exact version entry link on the listing page.
  let downloadPageUrl = '';
  const escapedVersion = String(version).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const versionRegex = new RegExp(`(?:^|[^0-9.])v?${escapedVersion}(?:$|[^0-9.])`);

  $v('a[href]').each((_, el) => {
    if (downloadPageUrl) return;
    const $el = $v(el);
    const href = String($el.attr('href') || '').trim();
    const label = $el.text().replace(/\s+/g, ' ').trim();
    if (!href || !versionRegex.test(label)) return;
    if (href.includes('/download/') || href.includes('/r2?')) {
      downloadPageUrl = toAbsoluteUrl(href);
    }
  });

  if (!downloadPageUrl) {
    throw new Error(`[apkcombo] Version ${version} not found for ${packageId}`);
  }

  // If the listing already linked straight to the signed download redirect, use it directly.
  if (downloadPageUrl.includes('/r2?')) {
    console.error(`[apkcombo] Resolved URL: ${downloadPageUrl}`);
    return { url: downloadPageUrl, source: 'apkcombo' };
  }

  // Step 3: Otherwise load the version download page and extract the final `/r2?` link.
  console.error(`[apkcombo] Version page: ${downloadPageUrl}`);
  const pageHtml = await fetchHtml(downloadPageUrl);
  const $p = htmlParser.load(pageHtml);

  const rawFinalHref =
    $p('a.variant[href*="/r2?"]').first().attr('href') ||
    $p('a[href*="/r2?"]').first().attr('href') ||
    $p('a[href*=".apk"], a[href*=".xapk"]').first().attr('href') ||
    '';

  const finalUrl = toAbsoluteUrl(rawFinalHref.trim());
  if (!finalUrl) {
    throw new Error(`[apkcombo] Download link not found on ${downloadPageUrl}`);
  }

  console.error(`[apkcombo] Resolved URL: ${finalUrl}`);
  return { url: finalUrl, source: 'apkcombo' };
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------

async function main() {
  const [packageId, version] = process.argv.slice(2);
  if (!packageId || !version) {
    console.error('Usage: node apkcombo-downloader.js <packageId> <version>');
    process.exit(2);
  }
  const result = await resolveApkcomboUrl(packageId, version);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}

module.exports = {
  getApkcomboUrl,
  buildAppBaseUrl,
  resolveApkcomboUrl,
};
