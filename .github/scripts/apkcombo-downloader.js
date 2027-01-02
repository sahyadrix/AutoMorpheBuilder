#!/usr/bin/env node
'use strict';

/**
 * @file apkcombo-downloader.js
 * @description
 * Resolves a direct download URL for a requested app version from APKCombo.
 *
 * Discovery order:
 *   1. Explicit `apkcombo_url` override in `config.json` (optional).
 *   2. Direct package-ID URL (`https://apkcombo.com/<pkg>/<pkg>/old-versions/`).
 *   3. Dynamic search by Android package ID (`https://apkcombo.com/search?q=<pkg>`).
 *   4. Dynamic search by app name (from `config.json` `name` / `buildId`), if different.
 *
 * Fetches pages directly first, and falls back to the local CF solver
 * (`cf_get.fetchFromSolverHtml`) when challenged or unreachable.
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
const { recordDiscoveredOverride } = require('./pipeline/apply-source-overrides');

// ---------------------------------------------------------------------------
// 1. Constants & Config Lookup
// ---------------------------------------------------------------------------

/** @constant {string} Base origin for APKCombo requests. */
const APKCOMBO_ORIGIN = 'https://apkcombo.com';

/** @constant {string} Search endpoint for dynamic app discovery. */
const APKCOMBO_SEARCH_URL = `${APKCOMBO_ORIGIN}/search`;

/** @constant {number} Timeout (ms) for direct HTTP requests. */
const FETCH_TIMEOUT_MS = 20_000;

/** @constant {string} Fallback User-Agent when impersonation targets are empty. */
const FALLBACK_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Generic APKCombo path prefixes that appear in store navigation, footer,
 * locale, or utility links on search pages and should never be picked as apps.
 */
const IGNORED_APKCOMBO_SLUGS = new Set([
  'search',
  'category',
  'categories',
  'downloader',
  'how-to-install',
  'developer',
  'developers',
  'faq',
  'about',
  'contact',
  'privacy',
  'terms',
  'dmca',
  'blog',
  'news',
  'login',
  'register',
  'android',
  'apps',
  'games',
  'top',
  'new',
  'hot',
  'trending',
  'cdn-cgi',
  'r2',
  'static',
  'assets',
  'en',
  'es',
  'pt',
  'fr',
  'de',
  'it',
  'ru',
  'ja',
  'ko',
  'zh',
  'ar',
  'hi',
  'id',
  'vi',
  'th',
  'tr',
  'pl',
  'nl',
]);

/**
 * Return the optional `apkcombo_url` override configured for `packageId` in
 * `config.json`, or `null` when not specified.
 *
 * @param {string} packageId Android package name (e.g., `com.example.app`).
 * @returns {string|null}
 */
function getApkcomboUrl(packageId) {
  const cfg = loadConfig();
  const buildId = process.env.APK_BUILD_ID || packageId;
  const entry =
    cfg?.patch_repos?.[buildId] ||
    cfg?.patch_repos?.[packageId];
  const url = entry?.apkcombo_url;
  return typeof url === 'string' && url.trim() ? url.trim() : null;
}

/**
 * Return the configured app slug `name` for `packageId` from `config.json`, or `null`.
 *
 * @param {string} packageId
 * @returns {string|null}
 */
function getAppName(packageId) {
  const cfg = loadConfig();
  const buildId = process.env.APK_BUILD_ID || packageId;
  const entry =
    cfg?.patch_repos?.[buildId] ||
    cfg?.patch_repos?.[packageId];
  return typeof entry?.name === 'string' && entry.name.trim() ? entry.name.trim() : null;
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

/**
 * Resolve the initial base APKCombo app URL using optional `apkcombo_url`
 * override or APKCombo's package-name URL path.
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

// ---------------------------------------------------------------------------
// 2. HTTP Fetch with CF Solver Fallback
// ---------------------------------------------------------------------------

/**
 * Fetch HTML from `url`, falling back to `cf_get.fetchFromSolverHtml()` if the
 * direct request fails or returns a Cloudflare challenge page.
 * Preserves clean non-challenge HTTP 404 errors so callers can trigger dynamic
 * discovery without wasting a solver call.
 *
 * @param {string} url
 * @returns {Promise<string>}
 */
async function fetchHtml(url) {
  const ua = getImpersonateTargets()[0]?.userAgent || FALLBACK_USER_AGENT;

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

    // Preserve genuine 404s so resolveApkcomboUrl can fall back to search immediately.
    if (resp.status === 404 && !isChallenge(resp.status, text, resp.headers)) {
      const notFoundErr = new Error(`HTTP 404 for ${url}`);
      notFoundErr.status = 404;
      throw notFoundErr;
    }

    console.error(
      `[apkcombo] Direct fetch challenged/failed (${resp.status}) for ${url}; trying cf-solver /html`,
    );
  } catch (err) {
    if (err && err.status === 404) {
      throw err;
    }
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
// 3. Dynamic App Discovery (No config.json URL Required)
// ---------------------------------------------------------------------------

/** Common filler words ignored when scoring APKCombo search result slugs. */
const GENERIC_QUERY_TOKENS = new Set([
  'android', 'app', 'apps', 'com', 'org', 'net', 'the', 'and', 'for', 'free', 'apk',
]);

/**
 * Extract significant lowercase alphanumeric tokens from a query string.
 *
 * @param {string|null|undefined} query
 * @returns {string[]}
 */
function queryTokens(query) {
  return String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !GENERIC_QUERY_TOKENS.has(t));
}

/**
 * Extract the best APKCombo app base URL (`https://apkcombo.com/<slug>/<pkg>`)
 * from an APKCombo search results HTML page, ignoring generic store/nav links
 * and unrelated trending banners when `opts.query` is provided.
 *
 * @param {string} html
 * @param {string} packageId
 * @param {object} [opts={}]
 * @param {string|null} [opts.excludeUrl=null] App base URL to ignore (e.g. after 404).
 * @param {string|null} [opts.query=null] Active search query used to score non-exact matches.
 * @returns {string|null}
 */
function parseSearchBaseUrl(html, packageId, opts = {}) {
  const $ = htmlParser.load(html);
  const pkgLower = String(packageId || '').toLowerCase();
  const tokens = queryTokens(opts.query);
  const excluded = opts.excludeUrl
    ? String(opts.excludeUrl).trim().replace(/\/+$/, '').toLowerCase()
    : '';
  const seen = new Set();
  const candidates = [];

  $('a[href]').each((_, el) => {
    const rawHref = String($(el).attr('href') || '').trim();
    if (!rawHref) return;
    // Skip global nav/header/footer chrome links present on every search page.
    if ($(el).closest('header, footer, nav').length > 0) return;

    const match = rawHref.match(
      /^(?:https?:\/\/(?:www\.)?apkcombo\.com)?\/([a-z0-9][a-z0-9-]*)\/([a-z0-9_]+(?:\.[a-z0-9_]+)+)(?:\/|$)/i,
    );
    if (!match) return;

    const slug = match[1].toLowerCase();
    const pkg = match[2];
    if (IGNORED_APKCOMBO_SLUGS.has(slug)) return;

    const baseUrl = `${APKCOMBO_ORIGIN}/${match[1]}/${pkg}`;
    const baseLower = baseUrl.toLowerCase();
    if (excluded && baseLower === excluded) return;
    if (seen.has(baseLower)) return;
    seen.add(baseLower);

    const row = $(el).closest('.l_item, .item, .card, li');
    const cardText = (row.length ? row : $(el).parent()).text().toLowerCase();
    const linkText = $(el).text().toLowerCase();
    const isExactPkg = Boolean(pkgLower) && (
      pkg.toLowerCase() === pkgLower
      || cardText.includes(pkgLower)
    );
    const tokenHits = tokens.filter((t) => slug.includes(t) || linkText.includes(t)).length;
    candidates.push({ baseUrl, isExactPkg, tokenHits });
  });

  const exact = candidates.find((c) => c.isExactPkg);
  if (exact) return exact.baseUrl;

  if (tokens.length > 0) {
    const matching = candidates
      .filter((c) => c.tokenHits > 0)
      .sort((a, b) => b.tokenHits - a.tokenHits);
    return matching[0]?.baseUrl || null;
  }

  return candidates[0]?.baseUrl || null;
}

/**
 * Search APKCombo dynamically using `packageId` first, then optional `appName`.
 *
 * @param {string} packageId
 * @param {string|null} [appName]
 * @param {object} [opts={}]
 * @param {string|null} [opts.excludeUrl=null] App base URL to skip (e.g. after 404).
 * @returns {Promise<string|null>}
 */
async function discoverApkcomboUrl(packageId, appName = getAppName(packageId), opts = {}) {
  const queries = [];
  if (packageId) queries.push(packageId);
  if (appName && String(appName).toLowerCase() !== String(packageId || '').toLowerCase()) {
    queries.push(appName);
  }

  for (const query of queries) {
    const searchUrl = `${APKCOMBO_SEARCH_URL}?q=${encodeURIComponent(query)}`;
    console.error(`[apkcombo] Discovering app URL via search: ${searchUrl}`);
    try {
      const html = await fetchHtml(searchUrl);
      const found = parseSearchBaseUrl(html, packageId, { ...opts, query });
      if (found) {
        console.error(`[apkcombo] Discovered base URL for ${packageId}: ${found}`);
        recordDiscoveredOverride(process.env.APK_BUILD_ID || packageId, 'apkcombo_url', found);
        return found;
      }
    } catch (err) {
      console.error(`[apkcombo] Search failed for "${query}" (${err.message})`);
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// 4. Version & Download URL Resolution
// ---------------------------------------------------------------------------

/**
 * Resolve a direct APKCombo download URL for the exact `version` of `packageId`.
 * Tries the optional `apkcombo_url` override (or direct `/<pkg>/<pkg>/old-versions/`)
 * first, and falls back to dynamic search discovery on HTTP 404.
 *
 * @param {string} packageId Android package name.
 * @param {string} version Target version string (e.g., `1.2.3`).
 * @returns {Promise<{url: string, source: 'apkcombo'}>}
 */
async function resolveApkcomboUrl(packageId, version) {
  let baseUrl = buildAppBaseUrl(packageId);
  let versionsUrl = `${baseUrl}/old-versions/`;

  // Step 1: Load the older-versions listing page; fall back to search on 404.
  console.error(`[apkcombo] Checking versions: ${versionsUrl}`);
  let versionsHtml;
  try {
    versionsHtml = await fetchHtml(versionsUrl);
  } catch (err) {
    if (!err || err.status !== 404) {
      throw err;
    }
    console.error(`[apkcombo] ${versionsUrl} returned 404; trying dynamic discovery...`);
    const discovered = await discoverApkcomboUrl(packageId, getAppName(packageId), {
      excludeUrl: baseUrl,
    });
    if (!discovered) {
      throw new Error(`Could not locate APKCombo page for ${packageId}`, { cause: err });
    }
    baseUrl = discovered.replace(/\/+$/, '');
    versionsUrl = `${baseUrl}/old-versions/`;
    console.error(`[apkcombo] Checking discovered versions: ${versionsUrl}`);
    versionsHtml = await fetchHtml(versionsUrl);
  }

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

  const candidateHrefs = [];
  $p('a.variant[href*="/r2?"], a[href*="/r2?"], a[href*=".apk"], a[href*=".xapk"]').each((_, el) => {
    const href = String($p(el).attr('href') || '').trim();
    if (href) candidateHrefs.push(toAbsoluteUrl(href));
  });

  const finalUrl = candidateHrefs.find(isValidApkcomboDownloadUrl) || '';
  if (!finalUrl) {
    throw new Error(`[apkcombo] Download link not found on ${downloadPageUrl}`);
  }

  console.error(`[apkcombo] Resolved URL: ${finalUrl}`);
  return { url: finalUrl, source: 'apkcombo' };
}

/**
 * Return true when `url` is a real APKCombo app download URL rather than the
 * generic APKCombo Installer stub (`/apkcombo-installer/get/...`).
 *
 * @param {string} url
 * @returns {boolean}
 */
function isValidApkcomboDownloadUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    if (!/^https?:$/i.test(parsed.protocol)) return false;
    if (/\/apkcombo-installer\//i.test(parsed.pathname)) return false;
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 5. CLI Entrypoint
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
  isValidApkcomboDownloadUrl,
  parseSearchBaseUrl,
  discoverApkcomboUrl,
  resolveApkcomboUrl,
};
