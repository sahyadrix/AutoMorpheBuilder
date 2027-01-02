'use strict';

/**
 * @file uptodown-downloader.js
 * @description
 * Resolves a direct download URL for a requested app version from Uptodown.
 *
 * Discovery order:
 *   1. Explicit `uptodown_url` override in `config.json` (optional).
 *   2. Dynamic search by Android package ID (`https://en.uptodown.com/android/search`).
 *   3. Dynamic search by app name (from `config.json` `name` / `buildId`), if different.
 *
 * Fetches pages directly first, and falls back to the local CF solver
 * (`cf_get.fetchFromSolverHtml`) when challenged or unreachable.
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

const UPTODOWN_SEARCH_URL = 'https://en.uptodown.com/android/search';
const FETCH_TIMEOUT_MS = 25_000;
const FALLBACK_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/**
 * Generic Uptodown store/utility subdomains that appear in nav/footer links
 * on search pages and should never be selected as a target app.
 */
const IGNORED_UPTODOWN_HOSTS = new Set([
  'uptodown-android.en.uptodown.com',
  'uptodown-app-store.en.uptodown.com',
  'www.en.uptodown.com',
  'en.uptodown.com',
]);

/**
 * Return the configured Uptodown base URL override for `packageId`, or `null`.
 * Keeping this optional lets apps work without manually maintaining URLs in `config.json`.
 *
 * @param {string} packageId
 * @returns {string|null}
 */
function getUptodownUrl(packageId) {
  const config = loadConfig();
  const buildId = process.env.APK_BUILD_ID || packageId;
  return config.patch_repos?.[buildId]?.uptodown_url || null;
}

/**
 * Return the display name for `packageId` from `config.json`, or `null`.
 *
 * @param {string} packageId
 * @returns {string|null}
 */
function getAppName(packageId) {
  const config = loadConfig();
  const buildId = process.env.APK_BUILD_ID || packageId;
  return config.patch_repos?.[buildId]?.name || null;
}

// ---------------------------------------------------------------------------
// 2. HTTP Fetch with CF Solver Fallback
// ---------------------------------------------------------------------------

/**
 * Fetch HTML directly; fall back to `fetchFromSolverHtml` on challenge/failure.
 *
 * @param {string} url
 * @returns {Promise<string>}
 */
async function fetchHtml(url) {
  const ua = getImpersonateTargets()[0]?.userAgent || FALLBACK_USER_AGENT;

  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        'User-Agent': ua,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    const text = await res.text();
    if (res.ok && !isChallenge(res.status, text, res.headers)) {
      return text;
    }
    if (!isChallenge(res.status, text, res.headers)) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
  } catch (err) {
    // Fall through to cf-solver on challenge/network error.
    console.error(`[uptodown] Direct fetch failed (${err.message}); trying cf-solver...`);
  }

  const { html } = await fetchFromSolverHtml(url);
  if (!html) {
    throw new Error(`Failed to fetch ${url} (both direct and cf-solver failed)`);
  }
  return html;
}

// ---------------------------------------------------------------------------
// 3. Dynamic App Discovery (No config.json URL Required)
// ---------------------------------------------------------------------------

/** Common filler words ignored when scoring Uptodown search result slugs. */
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
 * Extract the best Uptodown app base URL (`https://<slug>.en.uptodown.com/android`)
 * from an Uptodown search results HTML page, ignoring Uptodown's own store links
 * and unrelated trending banners (e.g. `capcut.en.uptodown.com`).
 *
 * When `query` is provided, non-exact candidates must match at least one
 * significant query token in the subdomain slug or link text.
 *
 * @param {string} html
 * @param {string} packageId
 * @param {string|null} [query=null]
 * @returns {string|null}
 */
function parseSearchBaseUrl(html, packageId, query = null) {
  const $ = htmlParser.load(html);
  const pkgLower = String(packageId || '').toLowerCase();
  const tokens = queryTokens(query);
  const candidates = [];

  $('a[href*=".en.uptodown.com/android"]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href) return;
    const match = href.match(/^(https:\/\/([a-z0-9-]+)\.en\.uptodown\.com\/android)(?:\/|$)/i);
    if (!match) return;

    const baseUrl = match[1];
    const slug = match[2].toLowerCase();
    const host = `${slug}.en.uptodown.com`;

    // Skip Uptodown's own store/header links that appear on every search page.
    if (IGNORED_UPTODOWN_HOSTS.has(host)) return;

    const linkText = $(el).text().toLowerCase();
    const cardText = $(el).closest('.item, .card, li, div').text().toLowerCase();
    const isExactPkg = Boolean(pkgLower && (href.toLowerCase().includes(pkgLower) || cardText.includes(pkgLower)));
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
 * Search Uptodown dynamically using `packageId` first, then optional `appName`.
 *
 * @param {string} packageId
 * @param {string|null} [appName]
 * @returns {Promise<string|null>}
 */
/**
 * Build the Uptodown Android search URL using the current `?query=` parameter.
 *
 * @param {string} query
 * @returns {string}
 */
function buildSearchUrl(query) {
  return `${UPTODOWN_SEARCH_URL}?query=${encodeURIComponent(String(query || '').trim())}`;
}

async function discoverUptodownUrl(packageId, appName = getAppName(packageId)) {
  const queries = [packageId];
  if (appName && appName.toLowerCase() !== String(packageId || '').toLowerCase()) {
    queries.push(appName);
  }

  for (const query of queries) {
    if (!query) continue;
    const searchUrl = buildSearchUrl(query);
    console.error(`[uptodown] Discovering app URL via search: ${searchUrl}`);
    try {
      const html = await fetchHtml(searchUrl);
      const found = parseSearchBaseUrl(html, packageId, query);
      if (found) {
        console.error(`[uptodown] Discovered base URL for ${packageId}: ${found}`);
        recordDiscoveredOverride(process.env.APK_BUILD_ID || packageId, 'uptodown_url', found);
        return found;
      }
    } catch (err) {
      console.error(`[uptodown] Search failed for "${query}" (${err.message})`);
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// 4. Version & Download URL Resolution
// ---------------------------------------------------------------------------

/**
 * Resolve `{ url, source: 'uptodown' }` for the given package and version.
 * Uses `config.json` `uptodown_url` if present; otherwise discovers the app
 * dynamically by searching Uptodown with `packageId` / app name.
 *
 * @param {string} packageId
 * @param {string} version
 * @returns {Promise<{ url: string, source: 'uptodown' }>}
 */
async function resolveUptodownUrl(packageId, version) {
  let baseUrl = getUptodownUrl(packageId);
  if (!baseUrl) {
    baseUrl = await discoverUptodownUrl(packageId);
  }
  if (!baseUrl) {
    throw new Error(`Could not locate Uptodown page for ${packageId}`);
  }

  // Step 1: Load the versions listing page.
  const versionsUrl = `${baseUrl.replace(/\/+$/, '')}/versions`;
  console.error(`[uptodown] Checking versions: ${versionsUrl}`);
  const versionsHtml = await fetchHtml(versionsUrl);
  const $v = htmlParser.load(versionsHtml);

  // Step 2: Match the requested version (preferring `data-url` cards over links).
  let versionPageUrl = null;
  $v('[data-url]').each((_, el) => {
    const verText = $v(el).find('.version').first().text().trim() || $v(el).text();
    if (verText.includes(version)) {
      const href = $v(el).attr('data-url');
      if (href && href.startsWith('http')) {
        versionPageUrl = href;
        return false; // break
      }
    }
  });

  if (!versionPageUrl) {
    $v('a[href*="/download/"]').each((_, el) => {
      const text = $v(el).text().trim();
      if (text.includes(version)) {
        const href = $v(el).attr('href');
        if (href && href.startsWith('http')) {
          versionPageUrl = href;
          return false;
        }
      }
    });
  }

  if (!versionPageUrl) {
    throw new Error(`Version ${version} not found on Uptodown (${versionsUrl})`);
  }

  // Step 3: Load the version detail page and extract the download token/URL.
  console.error(`[uptodown] Version page: ${versionPageUrl}`);
  const pageHtml = await fetchHtml(versionPageUrl);
  const $p = htmlParser.load(pageHtml);

  const finalUrl = extractUptodownDownloadUrl($p);
  if (!finalUrl) {
    throw new Error(`Download token/URL not found on Uptodown page ${versionPageUrl}`);
  }

  console.error(`[uptodown] Resolved URL: ${finalUrl}`);
  return { url: finalUrl, source: 'uptodown' };
}

/**
 * Return true when a `data-url` token looks like a real Uptodown download
 * token (not a generic navigation segment such as `apps`, `games`, or `android`).
 *
 * @param {string} dataUrl
 * @returns {boolean}
 */
function isValidUptodownDownloadToken(dataUrl) {
  const token = String(dataUrl || '').trim();
  if (!token) return false;
  if (/^https?:\/\//i.test(token)) {
    try {
      const parsed = new URL(token);
      // Reject truncated `dw.uptodown.net/dwn/apps`-style placeholders.
      if (/^dw\.uptodown\.net$/i.test(parsed.hostname)) {
        const seg = parsed.pathname.replace(/^\/dwn\/?/i, '').replace(/\/+$/, '');
        return seg.length >= 8 && !/^(apps|games|android)$/i.test(seg);
      }
      return true;
    } catch {
      return false;
    }
  }
  const clean = token.replace(/^\/+/, '').replace(/\/+$/, '');
  return clean.length >= 8 && !/^(apps|games|android)$/i.test(clean);
}

/**
 * Extract a validated direct download URL from an Uptodown version detail DOM.
 *
 * @param {Function} $p Cheerio-like parser instance.
 * @returns {string}
 */
function extractUptodownDownloadUrl($p) {
  const candidates = [];
  const primary = $p('#detail-download-button').attr('data-url');
  if (primary) candidates.push(primary);
  $p('button[data-url]').each((_, el) => {
    const val = $p(el).attr('data-url');
    if (val) candidates.push(val);
  });

  for (const dataUrl of candidates) {
    if (!isValidUptodownDownloadToken(dataUrl)) continue;
    const trimmed = String(dataUrl).trim();
    return /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://dw.uptodown.net/dwn/${trimmed.replace(/^\/+/, '')}`;
  }
  return '';
}

module.exports = {
  getUptodownUrl,
  buildSearchUrl,
  isValidUptodownDownloadToken,
  extractUptodownDownloadUrl,
  discoverUptodownUrl,
  parseSearchBaseUrl,
  resolveUptodownUrl,
};
