#!/usr/bin/env node
'use strict';

/**
 * @file apkcube-downloader.js
 * @description
 * Resolves a direct download URL for a requested app version from APKCube.
 *
 * Discovery order:
 *   1. Explicit `apkcube_url` override in `config.json` (optional).
 *   2. Direct package-ID URL (`https://apkcube.com/<pkg>`).
 *   3. Alternate app URL (`https://apkcube.com/app/<pkg>`).
 *   4. Dynamic search by Android package ID (`https://apkcube.com/search?q=<pkg>`).
 *   5. Dynamic search by app name (from `config.json` `name` / `buildId`), if different.
 *
 * Fetches pages directly first, and falls back to the local CF solver
 * (`cf_get.fetchFromSolverHtml`) when challenged or blocked (HTTP 403/429/503).
 *
 * CLI usage:
 *   node apkcube-downloader.js <packageId> <version>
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

/** @constant {string} Base origin for APKCube requests. */
const APKCUBE_ORIGIN = 'https://apkcube.com';

/** @constant {string} Search endpoint for dynamic app discovery. */
const APKCUBE_SEARCH_URL = `${APKCUBE_ORIGIN}/search`;

/** @constant {number} Timeout (ms) for direct HTTP requests. */
const FETCH_TIMEOUT_MS = 20_000;

/** @constant {string} Fallback User-Agent when impersonation targets are empty. */
const FALLBACK_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Generic APKCube path prefixes that appear in site navigation/footer links
 * and must never be selected as a target app page during search discovery.
 */
const IGNORED_APKCUBE_SLUGS = new Set([
  'search',
  'category',
  'categories',
  'developer',
  'developers',
  'about',
  'contact',
  'privacy',
  'terms',
  'dmca',
  'blog',
  'news',
  'faq',
  'api',
  'cdn-cgi',
  'static',
  'assets',
  'login',
  'register',
  'android',
  'apps',
  'games',
]);

/**
 * Return the optional `apkcube_url` override configured for `packageId` in
 * `config.json`, or `null` when omitted.
 *
 * @param {string} packageId Android package name (e.g., `com.example.app`).
 * @returns {string|null}
 */
function getApkcubeUrl(packageId) {
  const cfg = loadConfig();
  const buildId = process.env.APK_BUILD_ID || packageId;
  const entry = cfg?.patch_repos?.[buildId] || cfg?.patch_repos?.[packageId];
  return typeof entry?.apkcube_url === 'string' && entry.apkcube_url.trim()
    ? entry.apkcube_url.trim()
    : null;
}

/**
 * Return the configured short app name for `packageId` from `config.json`, or `null`.
 *
 * @param {string} packageId
 * @returns {string|null}
 */
function getAppName(packageId) {
  const cfg = loadConfig();
  const buildId = process.env.APK_BUILD_ID || packageId;
  const entry = cfg?.patch_repos?.[buildId] || cfg?.patch_repos?.[packageId];
  return typeof entry?.name === 'string' && entry.name.trim()
    ? entry.name.trim()
    : null;
}

/**
 * Resolve the initial base APKCube app URL using the optional `apkcube_url`
 * override or APKCube's package-name path.
 *
 * @param {string} packageId
 * @returns {string}
 */
function buildAppBaseUrl(packageId) {
  const configured = getApkcubeUrl(packageId);
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  return `${APKCUBE_ORIGIN}/${encodeURIComponent(packageId)}`;
}

/**
 * Normalize a relative or protocol-relative href against `APKCUBE_ORIGIN`.
 *
 * @param {string} href
 * @returns {string}
 */
function toAbsoluteUrl(href) {
  if (!href) return '';
  if (/^https?:\/\//i.test(href)) return href;
  if (href.startsWith('//')) return `https:${href}`;
  return `${APKCUBE_ORIGIN}${href.startsWith('/') ? '' : '/'}${href}`;
}

// ---------------------------------------------------------------------------
// 2. HTTP Fetch with CF Solver Fallback
// ---------------------------------------------------------------------------

/**
 * Fetch HTML directly; fall back to `fetchFromSolverHtml` on challenge/403.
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
      const err = new Error(`HTTP ${res.status} for ${url}`);
      err.status = res.status;
      throw err;
    }
  } catch (err) {
    if (err && err.status === 404) throw err;
  }

  // Fall back to the local Cloudflare solver when direct HTTP is challenged.
  const solved = await fetchFromSolverHtml(url, { timeoutMs: FETCH_TIMEOUT_MS });
  if (solved && solved.html) {
    if (solved.status === 404) {
      const err = new Error(`HTTP 404 for ${url}`);
      err.status = 404;
      throw err;
    }
    return solved.html;
  }

  throw new Error(`[apkcube] Failed to fetch ${url} (blocked or CF solver unavailable)`);
}

// ---------------------------------------------------------------------------
// 3. Dynamic Search Discovery
// ---------------------------------------------------------------------------

/**
 * Extract the best matching APKCube app base URL from search result HTML.
 * Enforces strict query-token matching so unrelated trending apps are skipped.
 *
 * @param {string} html
 * @param {string} query
 * @param {object} [opts={}]
 * @param {string} [opts.excludeUrl]
 * @returns {string|null}
 */
function parseSearchBaseUrl(html, query, opts = {}) {
  const $ = htmlParser.load(String(html || ''));
  const exclude = opts.excludeUrl ? opts.excludeUrl.replace(/\/+$/, '').toLowerCase() : '';
  const rawQuery = String(query || '').trim().toLowerCase();
  const tokens = rawQuery
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !['com', 'org', 'net', 'app', 'apps', 'android', 'google'].includes(t));

  const candidates = [];
  $('a[href]').each((_, el) => {
    const href = String($(el).attr('href') || '').trim();
    if (!href) return;
    let abs;
    try {
      abs = new URL(toAbsoluteUrl(href));
    } catch {
      return;
    }
    if (abs.origin !== APKCUBE_ORIGIN) return;
    const parts = abs.pathname.split('/').filter(Boolean);
    if (parts.length === 0 || parts.length > 2) return;
    const first = parts[0].toLowerCase();
    if (IGNORED_APKCUBE_SLUGS.has(first)) return;
    if (first === 'app' && parts.length < 2) return;

    const cleanUrl = `${APKCUBE_ORIGIN}/${parts.join('/')}`;
    if (exclude && cleanUrl.toLowerCase() === exclude) return;

    const text = `${cleanUrl} ${$(el).text().replace(/\s+/g, ' ').trim()}`.toLowerCase();
    const pkgMatch = rawQuery.includes('.') && cleanUrl.toLowerCase().includes(rawQuery);
    const tokenHits = tokens.filter((t) => text.includes(t)).length;
    if (pkgMatch || (tokens.length > 0 && tokenHits > 0)) {
      candidates.push({ url: cleanUrl, score: (pkgMatch ? 100 : 0) + tokenHits });
    }
  });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].url;
}

/**
 * Search APKCube by package ID first, then app name.
 *
 * @param {string} packageId
 * @param {string|null} appName
 * @param {object} [opts={}]
 * @returns {Promise<string|null>}
 */
async function discoverApkcubeUrl(packageId, appName, opts = {}) {
  const queries = [packageId];
  if (appName && appName.toLowerCase() !== packageId.toLowerCase()) {
    queries.push(appName);
  }
  for (const q of queries) {
    const searchUrl = `${APKCUBE_SEARCH_URL}?q=${encodeURIComponent(q)}`;
    console.error(`[apkcube] Discovering app URL via search: ${searchUrl}`);
    try {
      const html = await fetchHtml(searchUrl);
      const found = parseSearchBaseUrl(html, q, opts);
      if (found) {
        recordDiscoveredOverride(process.env.APK_BUILD_ID || packageId, 'apkcube_url', found);
        return found;
      }
    } catch {
      // Continue to next discovery query.
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 4. Version Resolution
// ---------------------------------------------------------------------------

/**
 * Extract a version-page or direct archive download link matching `version`
 * from an APKCube app page or `/old-versions` listing HTML.
 *
 * Matches:
 *   1. Direct archive links (`.apk`/`.xapk`/`.apkm`/`.apks`) or `/download/` links
 *      whose text or href contains the exact version token.
 *   2. APKCube `/old-versions` links (e.g. `/<slug>/<pkg>/<ver>`, `/version/...`)
 *      where the anchor itself or its enclosing row contains the exact version.
 *
 * @param {string} html
 * @param {string} version
 * @returns {string}
 */
function findVersionDownloadUrl(html, version) {
  const escapedVersion = String(version).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const versionRegex = new RegExp(`(?:^|[^0-9.])v?${escapedVersion}(?:$|[^0-9.])`);
  const $ = htmlParser.load(String(html || ''));

  let directHit = '';
  let rowPageHit = '';

  $('a[href]').each((_, el) => {
    const href = String($(el).attr('href') || '').trim();
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return;
    const label = $(el).text().replace(/\s+/g, ' ').trim();
    const absUrl = toAbsoluteUrl(href);

    let parsed;
    try { parsed = new URL(absUrl); } catch { return; }
    const pathLower = parsed.pathname.toLowerCase();
    if (IGNORED_APKCUBE_SLUGS.has(pathLower.split('/').filter(Boolean)[0] || '')) return;
    if (/\/old-versions\/?$/.test(pathLower)) return;

    const isDirect = /\.(apk|xapk|apkm|apks)(\?|$)/i.test(href) || /\/download(\/|\?|$)/i.test(href);
    const isVersionPage = /\/versions?\//i.test(pathLower)
      || versionRegex.test(pathLower)
      || parsed.searchParams.has('version')
      || parsed.searchParams.has('versionCode');

    if (!directHit && isDirect && (versionRegex.test(label) || versionRegex.test(href))) {
      directHit = absUrl;
      return;
    }

    if (!rowPageHit && (isDirect || isVersionPage)) {
      const rowText = $(el).closest('tr, li, article, [class*="version"], [class*="row"], [class*="card"], div')
        .first().text().replace(/\s+/g, ' ').trim();
      if (versionRegex.test(label) || versionRegex.test(href) || (rowText.length < 240 && versionRegex.test(rowText))) {
        rowPageHit = absUrl;
      }
    }
  });

  return directHit || rowPageHit;
}

/**
 * Return true when `candidate` is a real APK/XAPK/APKM/APKS download URL.
 * Accepts direct archive paths (`.apk`/`.xapk`/`.apkm`/`.apks`) as well as
 * signed APKCube CDN links (`files.apkcf.com/f/...` whose extension lives in
 * the `d=` attachment filename query parameter), while rejecting non-archive
 * assets such as `https://icons.apkcube.com/...`.
 *
 * @param {string} candidate
 * @returns {boolean}
 */
function isArchiveDownloadUrl(candidate) {
  if (!candidate || typeof candidate !== 'string') return false;
  try {
    const u = new URL(candidate);
    if (!/^https?:$/i.test(u.protocol)) return false;
    if (/^icons\./i.test(u.hostname)) return false;
    if (/\.(?:xapk|apkm|apks|apk)$/i.test(u.pathname)) return true;

    const host = u.hostname.toLowerCase();
    const isApkcfCdn = (host === 'files.apkcf.com' || host.endsWith('.apkcf.com'))
      && /^\/f\/[A-Za-z0-9_-]{8,}/.test(u.pathname);
    if (isApkcfCdn) return true;

    const disposition = u.searchParams.get('d') || '';
    if (disposition && /\.(?:xapk|apkm|apks|apk)(?:["';\s]|$)/i.test(disposition)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Extract the final direct archive download URL from an APKCube version page.
 * Handles plain anchors, `files.apkcf.com/f/...` signed CDN links,
 * `data-url`/`data-href`/`data-download-url` attributes,
 * `<meta http-equiv="refresh">`, and inline script/JSON archive URLs.
 *
 * @param {string} html
 * @returns {string}
 */
function extractFinalDownloadUrl(html) {
  const raw = String(html || '');
  const $p = htmlParser.load(raw);

  // 1. Plain anchor links pointing to an archive or signed APKCube CDN link.
  let anchorHit = '';
  $p('a[href*="files.apkcf.com/"], a[href*=".xapk"], a[href*=".apk"], a[href*=".apkm"], a[href*=".apks"], a[download][href]').each((_, el) => {
    if (anchorHit) return;
    const href = String($p(el).attr('href') || '').trim();
    const abs = toAbsoluteUrl(href);
    if (isArchiveDownloadUrl(abs)) anchorHit = abs;
  });
  if (anchorHit) return anchorHit;

  // 2. Data attributes on download buttons/containers.
  let dataHit = '';
  $p('[data-download-url], [data-url], [data-href]').each((_, el) => {
    if (dataHit) return;
    const val = String(
      $p(el).attr('data-download-url') ||
      $p(el).attr('data-url') ||
      $p(el).attr('data-href') ||
      '',
    ).trim();
    const abs = toAbsoluteUrl(val);
    if (isArchiveDownloadUrl(abs)) dataHit = abs;
  });
  if (dataHit) return dataHit;

  // 3. <meta http-equiv="refresh" content="0;url=...">
  const metaContent = String($p('meta[http-equiv="refresh" i]').attr('content') || '');
  const metaMatch = metaContent.match(/url\s*=\s*['"]?([^'">\s]+)/i);
  if (metaMatch && metaMatch[1]) {
    const abs = toAbsoluteUrl(metaMatch[1].trim());
    if (isArchiveDownloadUrl(abs)) return abs;
  }

  // 4. Inline script/JSON URLs: check signed CDN links (`files.apkcf.com/f/...`)
  //    and archive extensions with strict URL boundaries so hostnames like
  //    `https://icons.apkcube.com/...` never falsely match `https://icons.apk`.
  const unescaped = raw.replace(/\\\//g, '/');
  const cdnRegex = /https?:\/\/(?:[a-z0-9-]+\.)?apkcf\.com\/f\/[^"'\s<>\\)]+/gi;
  let cdnMatch;
  while ((cdnMatch = cdnRegex.exec(unescaped)) !== null) {
    if (isArchiveDownloadUrl(cdnMatch[0])) return cdnMatch[0];
  }

  const scriptRegex = /https?:\/\/[^"'\s<>\\)]+?\.(?:xapk|apkm|apks|apk)(?:\?[^"'\s<>\\),]*)?(?=$|["'\s<>\\),])/gi;
  let scriptMatch;
  while ((scriptMatch = scriptRegex.exec(unescaped)) !== null) {
    if (isArchiveDownloadUrl(scriptMatch[0])) return scriptMatch[0];
  }

  return '';
}

// ---------------------------------------------------------------------------
// 4b. Playwright Fallback for JS-Generated Download Links
// ---------------------------------------------------------------------------

/** @constant {number} Timeout (ms) for Playwright dynamic link interception. */
const PLAYWRIGHT_TIMEOUT_MS = 25_000;

/**
 * Intercept a dynamically generated APKCube download URL (e.g. expiring
 * `files.apkcf.com/f/...` signed links) by loading the `/download?version=...`
 * page in headless Chromium and watching network requests, redirects,
 * download events, and rendered DOM.
 *
 * @param {string} downloadUrl APKCube version download page URL.
 * @param {object} [opts={}]
 * @param {object} [opts.chromiumImpl] Optional Playwright chromium override for unit tests.
 * @param {number} [opts.timeoutMs=PLAYWRIGHT_TIMEOUT_MS] Max time to wait for a signed link.
 * @returns {Promise<string>} Intercepted download URL, or `''` if none appeared.
 */
async function resolveDownloadUrlViaPlaywright(downloadUrl, opts = {}) {
  const timeoutMs = opts.timeoutMs || PLAYWRIGHT_TIMEOUT_MS;
  const chromium = opts.chromiumImpl || require('playwright').chromium;
  const ua = getImpersonateTargets()[0]?.userAgent || FALLBACK_USER_AGENT;

  let browser = null;
  let capturedUrl = '';
  const captureIfValid = (candidate) => {
    if (!capturedUrl && candidate && isArchiveDownloadUrl(String(candidate))) {
      capturedUrl = String(candidate);
    }
  };

  try {
    browser = await chromium.launch({
      headless: true,
      channel: 'chromium',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled',
      ],
    });

    const context = await browser.newContext({
      userAgent: ua,
      locale: 'en-US',
      acceptDownloads: true,
    });
    const page = await context.newPage();

    // Track non-asset external requests (origin + pathname only, never query tokens)
    // so timeouts immediately reveal any unexpected CDN or API endpoint.
    const requestHints = new Set();
    const recordRequestHint = (rawUrl) => {
      if (requestHints.size >= 6 || !rawUrl) return;
      try {
        const u = new URL(String(rawUrl));
        if (!/^https?:$/i.test(u.protocol)) return;
        if (u.origin === APKCUBE_ORIGIN) return;
        if (/^icons\.|fonts\.|googleapis\.com|gstatic\.com|cloudflareinsights\.com|doubleclick\.net|googlesyndication\.com/i.test(u.hostname)) {
          return;
        }
        requestHints.add(`${u.origin}${u.pathname}`);
      } catch { /* ignore malformed URL */ }
    };

    // Watch outgoing requests, redirect responses, and native download events.
    page.on('request', (req) => {
      const url = req?.url?.();
      captureIfValid(url);
      recordRequestHint(url);
    });
    page.on('response', (res) => {
      captureIfValid(res?.url?.());
      const loc = res?.headers?.()?.location;
      if (loc) {
        const abs = toAbsoluteUrl(String(loc));
        captureIfValid(abs);
        recordRequestHint(abs);
      }
    });
    page.on('download', (dl) => captureIfValid(dl?.url?.()));

    console.error(`[apkcube-pw] Opening version download page: ${downloadUrl}`);
    await page.goto(downloadUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });

    try {
      const title = typeof page.title === 'function' ? String(await page.title()).trim() : '';
      const rawCurrent = typeof page.url === 'function' ? String(page.url()) : downloadUrl;
      let safeCurrent = rawCurrent;
      try {
        const u = new URL(rawCurrent);
        safeCurrent = `${u.origin}${u.pathname}`;
      } catch { /* keep raw */ }
      console.error(`[apkcube-pw] Loaded "${title}" at ${safeCurrent}`);
    } catch { /* best-effort diagnostic */ }

    const deadline = Date.now() + timeoutMs;
    let clickedDownload = false;

    while (!capturedUrl && Date.now() < deadline) {
      // Check rendered DOM in case JS injected a static anchor without auto-downloading.
      try {
        const renderedHtml = await page.content();
        captureIfValid(extractFinalDownloadUrl(renderedHtml));
      } catch { /* page may be navigating */ }
      if (capturedUrl) break;

      // Retry finding a visible, enabled download control outside header/nav/footer
      // until one is actually clicked (handles delayed JS render & countdown timers).
      if (!clickedDownload) {
        const selectors = [
          'main button, main a',
          'button:not(header button):not(nav button):not(footer button), a:not(header a):not(nav a):not(footer a)',
        ];
        for (const selector of selectors) {
          if (clickedDownload) break;
          try {
            const btn = page
              .locator(selector)
              .filter({ hasText: /\b(?:start download|download (?:apk|apks|xapk|now|file)|download)\b/i })
              .first();
            if ((await btn.count()) === 0) continue;
            if (typeof btn.isVisible === 'function' && !(await btn.isVisible().catch(() => true))) continue;
            if (typeof btn.isDisabled === 'function' && (await btn.isDisabled().catch(() => false))) continue;
            const href = String((await btn.getAttribute('href').catch(() => '')) || '');
            if (/play\.google\.com|t\.me\/|x\.com\/|twitter\.com\//i.test(href)) continue;
            const label = typeof btn.innerText === 'function'
              ? String(await btn.innerText().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 60)
              : '';
            await btn.click({ timeout: 3000 });
            clickedDownload = true;
            console.error(`[apkcube-pw] Clicked download control${label ? `: "${label}"` : ''}`);
          } catch { /* wait and retry on next poll tick */ }
        }
      }

      await page.waitForTimeout(500);
    }

    if (capturedUrl) {
      console.error(`[apkcube-pw] Intercepted download URL: ${capturedUrl}`);
    } else if (requestHints.size > 0) {
      console.error(`[apkcube-pw] Timed out (clicked=${clickedDownload}); external request hints: ${[...requestHints].join(', ')}`);
    } else {
      console.error(`[apkcube-pw] Timed out (clicked=${clickedDownload}); no external download requests observed.`);
    }
    return capturedUrl;
  } catch (err) {
    console.error(`[apkcube-pw] Fallback failed: ${err?.message || err}`);
    return '';
  } finally {
    if (browser) {
      try { await browser.close(); } catch { /* ignore */ }
    }
  }
}

/**
 * Resolve a direct APKCube download URL for the exact `version` of `packageId`.
 *
 * @param {string} packageId
 * @param {string} version
 * @returns {Promise<{url: string, source: 'apkcube'}>}
 */
async function resolveApkcubeUrl(packageId, version) {
  const configured = getApkcubeUrl(packageId);
  const candidateBases = configured
    ? [configured.replace(/\/+$/, '')]
    : [
      `${APKCUBE_ORIGIN}/${encodeURIComponent(packageId)}`,
      `${APKCUBE_ORIGIN}/app/${encodeURIComponent(packageId)}`,
    ];

  let appHtml = '';
  let baseUrl = '';

  // Step 1: Load app listing page directly; fall back to search if not found.
  for (const candidate of candidateBases) {
    console.error(`[apkcube] Checking app page: ${candidate}`);
    try {
      appHtml = await fetchHtml(candidate);
      baseUrl = candidate;
      break;
    } catch (err) {
      if (!err || err.status !== 404) throw err;
    }
  }

  if (!appHtml) {
    const discovered = await discoverApkcubeUrl(packageId, getAppName(packageId), {
      excludeUrl: candidateBases[0],
    });
    if (!discovered) {
      throw new Error(`Could not locate APKCube page for ${packageId}`);
    }
    baseUrl = discovered.replace(/\/+$/, '');
    console.error(`[apkcube] Checking discovered page: ${baseUrl}`);
    appHtml = await fetchHtml(baseUrl);
  }

  // Step 2: Check for the requested version on the app page (or its old-versions page).
  let downloadUrl = findVersionDownloadUrl(appHtml, version);
  if (!downloadUrl) {
    const oldVersionsUrl = `${baseUrl}/old-versions`;
    console.error(`[apkcube] Checking older versions: ${oldVersionsUrl}`);
    try {
      const oldHtml = await fetchHtml(oldVersionsUrl);
      downloadUrl = findVersionDownloadUrl(oldHtml, version);
    } catch {
      // Keep downloadUrl empty; handled below.
    }
  }

  if (!downloadUrl) {
    throw new Error(`[apkcube] Version ${version} not found for ${packageId}`);
  }

  // If the link is already a direct archive URL, return it immediately.
  if (/\.(apk|xapk|apkm|apks)(\?|$)/i.test(downloadUrl)) {
    console.error(`[apkcube] Resolved URL: ${downloadUrl}`);
    return { url: downloadUrl, source: 'apkcube' };
  }

  // Step 3: Follow the version download page to extract the final signed archive link.
  console.error(`[apkcube] Version page: ${downloadUrl}`);
  const pageHtml = await fetchHtml(downloadUrl);
  let finalUrl = extractFinalDownloadUrl(pageHtml);

  // Step 4: If the static HTML has no archive link, APKCube likely generates
  // the signed `files.apkcf.com/f/...` URL via client-side JavaScript.
  if (!finalUrl) {
    console.error(`[apkcube] No static download link on ${downloadUrl}; trying Playwright fallback...`);
    finalUrl = await resolveDownloadUrlViaPlaywright(downloadUrl);
  }

  if (!finalUrl) {
    // Log safe anchor host/path hints (never query tokens) to speed up debugging layout shifts.
    try {
      const $dbg = htmlParser.load(pageHtml);
      const hints = [];
      $dbg('a[href]').each((_, el) => {
        if (hints.length >= 5) return;
        const h = String($dbg(el).attr('href') || '').trim();
        if (!/^https?:\/\//i.test(h)) return;
        try {
          const u = new URL(h);
          if (u.origin !== APKCUBE_ORIGIN && !/^icons\./i.test(u.hostname)) {
            hints.push(`${u.origin}${u.pathname}`);
          }
        } catch { /* skip */ }
      });
      if (hints.length) {
        console.error(`[apkcube] External link hints on ${downloadUrl}: ${hints.join(', ')}`);
      }
    } catch { /* best-effort diagnostics */ }
    throw new Error(`[apkcube] Download link not found on ${downloadUrl}`);
  }

  console.error(`[apkcube] Resolved URL: ${finalUrl}`);
  return { url: finalUrl, source: 'apkcube' };
}

// ---------------------------------------------------------------------------
// 5. CLI Entrypoint
// ---------------------------------------------------------------------------

async function main() {
  const [packageId, version] = process.argv.slice(2);
  if (!packageId || !version) {
    console.error('Usage: node apkcube-downloader.js <packageId> <version>');
    process.exit(2);
  }
  const result = await resolveApkcubeUrl(packageId, version);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}

module.exports = {
  getApkcubeUrl,
  buildAppBaseUrl,
  isArchiveDownloadUrl,
  parseSearchBaseUrl,
  findVersionDownloadUrl,
  extractFinalDownloadUrl,
  resolveDownloadUrlViaPlaywright,
  discoverApkcubeUrl,
  resolveApkcubeUrl,
};
