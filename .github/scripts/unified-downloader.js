#!/usr/bin/env node
'use strict';

/**
 * @file unified-downloader.js
 * @description
 * Unified APK Downloader for AutoMorpheBuilder.
 *
 * Discovery order (consistent across all four fallback sources):
 *   1. Explicit optional `config.json` override (`apkmirror_path`,
 *      `apkpure_url`, `uptodown_url`, `apkcombo_url`, `apkcube_url`).
 *   2. Dynamic discovery by Android `packageId`.
 *   3. Dynamic discovery by app `name` (from `config.json` / `APK_BUILD_ID`).
 *
 * Default fallback chain (when source sharding is OFF):
 *   1. goopdl (Google Play, when enabled)
 *   2. apkpure-exact (exact build code listed in patch metadata)
 *   3. URL cache (~/.cache/auto-morphe-builder/urls/)
 *   4. config.json download_urls (auto-managed)
 *   5. APKMirror (API, then scraper/Playwright; dynamic search when omitted or 404)
 *   6. APKPure (optional `apkpure_url`, otherwise dynamic `app_version` API / `apkeep`)
 *   7. Uptodown (optional `uptodown_url`, otherwise dynamic search)
 *   8. APKCombo (optional `apkcombo_url`, otherwise direct pkg URL / dynamic search)
 *   9. APKCube (optional `apkcube_url`, otherwise direct pkg URL / dynamic search)
 *
 * Source sharding (OFF by default):
 *   When `SOURCE_SHARDING=on` (or `SOURCE_SHARDING_DEFAULT = true`), the
 *   order of `[apkmirror, apkeep, uptodown, apkcombo, apkcube]` is rotated per app
 *   using a deterministic hash of `packageId` to spread load across sources.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('child_process');
const { chromium } = require('playwright');
const htmlParser = require('../../src/download/html');
const { withApkmirrorPacing } = require('./apkmirror-pacing');
const { downloadWithGoopdl } = require('./goopdl-downloader');
const { resolveUptodownUrl } = require('./uptodown-downloader');
const { resolveApkcomboUrl } = require('./apkcombo-downloader');
const { resolveApkcubeUrl } = require('./apkcube-downloader');
const { recordDiscoveredOverride } = require('./pipeline/apply-source-overrides');
const { isChallenge, fetchFromSolverHtml } = require('./cf_get');
const { openApkmirror, navigateApkmirror, extractVersionCode } = require('./apkmirror-browser');
const { ABI_MISMATCH, validateDownloadedApkAbi } = require('./apk-abi-validator');
const { detectApkShape } = require('./apk-selection');
const {
  buildReleasePageUrl,
  apkmirrorReleaseTailCandidates,
  apkMirrorAuthHeader,
} = require('../../src/download/url');
const {
  buildVariantPriorities,
  selectVariant,
} = require('../../src/download/variant');
const { collectCookies } = require('../../src/download/cookies');
const {
  getCachedUrl,
  saveCachedUrl,
  removeCachedUrl,
  cleanupOldUrls,
} = require('../../src/download/cache');
const { loadConfig, loadExistingUrl } = require('../../src/download/config');
const { parseArgs } = require('../../src/download/cli-args');
const { validateApkVersion } = require('../../src/download/aapt');
const { findApkFile } = require('../../src/download/scan');
const {
  listMatchingVariants,
  pickSmallestMatchingVariant,
  remainingMatchingVariants,
  zipCentralDirNames,
  hasArchSplit,
  rankVariantsByArch,
  variantKey,
  buildCodeOf,
  exactBuildOf,
  versionCodeOf,
} = require('../../src/download/apkeep-variant');
const { inferReleaseUrl } = require('../../src/download/release-slug');
const apkpureExact = require('../../src/download/apkpure-exact');
const minSdkLib = require('../../src/download/min-sdk');

// ---------------------------------------------------------------------------
// 1. Source Priority, Sharding Toggle & Timeouts
// ---------------------------------------------------------------------------

/**
 * Source priority for the resolver fallback chain. Higher = preferred.
 * Sequence: goopdl (if enabled) -> APKMirror -> APKPure -> Uptodown -> APKCombo.
 */
const SOURCE_PRIORITY = {
  local: 500,
  cache: 400,
  configured: 300,
  apkmirrorApi: 250,
  apkmirrorHtml: 200,
  apkeep: 150,
  uptodown: 100,
  apkcombo: 50,
};

/**
 * Default toggle for round-robin source sharding across apps.
 * Keep `false` for small app counts; flip to `true` (or set env
 * `SOURCE_SHARDING=on`) when scaling to ~50-100 apps.
 */
const SOURCE_SHARDING_DEFAULT = false;

/** @constant {string[]} Default rotation pool order when sharding is enabled. */
const DEFAULT_SHARD_ORDER = ['apkmirror', 'apkeep', 'uptodown', 'apkcombo', 'apkcube'];

/**
 * Return `true` when source sharding is enabled via env or default constant.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {boolean}
 */
function isSourceShardingEnabled(env = process.env) {
  if (env.SOURCE_SHARDING !== undefined && env.SOURCE_SHARDING !== '') {
    return /^(1|true|on|yes)$/i.test(String(env.SOURCE_SHARDING).trim());
  }
  return SOURCE_SHARDING_DEFAULT;
}

/**
 * Compute a simple deterministic unsigned hash for a string.
 *
 * @param {string} str
 * @returns {number}
 */
function hashPackageId(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return hash;
}

/**
 * Return the ordered source list for `packageId`.
 * - Sharding OFF: returns `order` unchanged.
 * - Sharding ON: rotates `order` deterministically by `packageId` hash.
 *
 * @param {string} packageId
 * @param {string[]} [order=DEFAULT_SHARD_ORDER]
 * @param {boolean} [enabled=isSourceShardingEnabled()]
 * @returns {string[]}
 */
function getShardedOrder(
  packageId,
  order = DEFAULT_SHARD_ORDER,
  enabled = isSourceShardingEnabled(),
) {
  if (!enabled || order.length <= 1) {
    return [...order];
  }
  const start = hashPackageId(String(packageId || '')) % order.length;
  return [...order.slice(start), ...order.slice(0, start)];
}

/**
 * Centralized timeout knobs (ms). Each entry is named after its call site.
 */
const TIMEOUTS = {
  urlVerify:            5_000,   // HEAD probe for a cached URL.
  apkeepResolve:       30_000,   // apkeep source resolution (tightened for 180s pre-download).
  apkeepDownload:      90_000,   // apkeep APK download.
  sourceResolve:       30_000,   // per-source timeout for parallelResolveSources.
  sourceAttempt:       60_000,   // hard cap per sequential source attempt (prevents one source starving the rest).
  commandDefault:     120_000,   // runCommand fallback when no override given.
  playwrightDownload:  60_000,   // page.waitForEvent('download') ceiling.
  apkpureVariants:     60_000,   // all of APKPure's other variants of one version, together.
  totalDownload:      300_000,   // download(): best effort ceiling (5 sources x 60s max; caller kills at 600s).
  minStepRemaining:    30_000,   // do not start a new step with less than this left.
};

/**
 * Race a single source attempt against a hard deadline so a stalled or
 * rate-limited source aborts cleanly and hands off to the next source.
 *
 * @template T
 * @param {Promise<T>} promise
 * @param {number} timeoutMs
 * @param {string} label
 * @returns {Promise<T>}
 */
function withSourceTimeout(promise, timeoutMs, label) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  // Prevent unhandled rejection if the losing promise rejects after timeout.
  promise.catch(() => {});
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const ZIP_TAIL_BYTES = 65558;

// ---------------------------------------------------------------------------
// 2. Config & General Helpers
// ---------------------------------------------------------------------------

/**
 * Get optional APKMirror path override for a package from `config.json`.
 *
 * @param {string} packageId
 * @returns {string|null}
 */
function getApkmirrorPath(packageId) {
  const config = loadConfig();
  const buildId = process.env.APK_BUILD_ID || packageId;
  const raw = config?.patch_repos?.[buildId]?.apkmirror_path
    || config?.patch_repos?.[packageId]?.apkmirror_path;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

/**
 * Return the configured app slug `name` for `packageId` from `config.json`, or `null`.
 *
 * @param {string} packageId
 * @returns {string|null}
 */
function getAppName(packageId) {
  const config = loadConfig();
  const buildId = process.env.APK_BUILD_ID || packageId;
  const entry = config?.patch_repos?.[buildId] || config?.patch_repos?.[packageId];
  return typeof entry?.name === 'string' && entry.name.trim() ? entry.name.trim() : null;
}

/**
 * Return the optional `apkpure_url` override configured for `packageId` in
 * `config.json`, or `null` when not specified.
 *
 * @param {string} packageId
 * @returns {string|null}
 */
function getApkpureUrl(packageId) {
  const config = loadConfig();
  const buildId = process.env.APK_BUILD_ID || packageId;
  const entry = config?.patch_repos?.[buildId] || config?.patch_repos?.[packageId];
  return typeof entry?.apkpure_url === 'string' && entry.apkpure_url.trim()
    ? entry.apkpure_url.trim()
    : null;
}

/**
 * Extract an Android package ID from an optional `apkpure_url` page override
 * (e.g. `https://apkpure.com/youtube/com.google.android.youtube`).
 *
 * @param {string|null} apkpureUrl
 * @returns {string|null}
 */
function extractPackageIdFromApkpureUrl(apkpureUrl) {
  if (!apkpureUrl) return null;
  try {
    const parsed = new URL(apkpureUrl);
    if (parsed.protocol !== 'https:') return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    return [...segments].reverse().find((seg) =>
      /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(seg),
    ) || null;
  } catch {
    return null;
  }
}

function wantedArch() {
  try { return loadConfig().preferred_arch || 'arm64-v8a'; } catch { return 'arm64-v8a'; }
}

function hasApkmirrorApiCreds(env = process.env) {
  return Boolean(env.APKMIRROR_API_USER && env.APKMIRROR_API_PASS);
}

// ---------------------------------------------------------------------------
// 3. APKMirror Slug, Dynamic Discovery & HTTP Fetch
// ---------------------------------------------------------------------------

const APKMIRROR_ORIGIN = 'https://www.apkmirror.com';

/**
 * Generic APKMirror first-level segments under `/apk/` that appear in nav,
 * category, or footer links and should never be selected as a target app.
 */
const IGNORED_APKMIRROR_DEVS = new Set([
  'apkmirror',
  'category',
  'categories',
  'developer',
  'developers',
  'android-version',
  'android-versions',
  'upload',
  'uploads',
  'popular',
  'latest',
  'new',
  'recent',
  'trending',
  'search',
  'tag',
  'tags',
  'page',
  'feed',
  'rss',
  'faq',
  'about',
  'contact',
  'privacy',
  'terms',
  'dmca',
  'donate',
  'submit',
  'login',
  'register',
  'settings',
  'compare',
  'wp-admin',
  'wp-content',
  'wp-json',
]);

/**
 * Generic second-level segments under `/apk/<dev>/<slug>/` that are not app slugs.
 */
const IGNORED_APKMIRROR_SLUGS = new Set([
  'all-versions',
  'page',
  'feed',
  'rss',
  'upload',
  'uploads',
  'latest',
  'popular',
  'trending',
  'variant',
  'download',
]);

/**
 * Extract the best APKMirror `<developer>/<app-slug>` path from an APKMirror
 * search results HTML page, ignoring generic/non-app links and any
 * `opts.excludePath` (e.g. a configured slug whose `/all-versions/` 404'd).
 *
 * @param {string} html
 * @param {string} packageId
 * @param {object} [opts={}]
 * @param {string|null} [opts.appName=null]
 * @param {string|null} [opts.excludePath=null]
 * @param {object} [opts.cheerioImpl]
 * @returns {string|null}
 */
function parseApkmirrorSearchPath(html, packageId, opts = {}) {
  const cheerioImpl = opts.cheerioImpl || htmlParser;
  const $ = cheerioImpl.load(html);
  const pkgLower = String(packageId || '').toLowerCase();
  const nameLower = String(opts.appName || '').toLowerCase();
  const excluded = opts.excludePath
    ? String(opts.excludePath).trim().replace(/^\/+|\/+$/g, '').toLowerCase()
    : '';
  const seen = new Set();
  const candidates = [];

  $('a[href*="/apk/"]').each((_, el) => {
    const href = String($(el).attr('href') || '').trim();
    if (!href) return;
    // Ignore global header/footer/nav links present on every search page.
    if ($(el).closest('header, footer, nav').length > 0) return;

    const match = href.match(
      /^(?:https?:\/\/(?:www\.)?apkmirror\.com)?\/apk\/([a-z0-9][a-z0-9._-]*)\/([a-z0-9][a-z0-9._-]*)(?:\/|$)/i,
    );
    if (!match) return;

    const dev = match[1].toLowerCase();
    const slug = match[2].toLowerCase();
    if (IGNORED_APKMIRROR_DEVS.has(dev) || IGNORED_APKMIRROR_SLUGS.has(slug)) return;
    if (/\.(?:php|xml|json|css|js|png|jpg|jpeg|svg|ico)$/i.test(slug)) return;

    const candidate = `${dev}/${slug}`;
    if (excluded && candidate === excluded) return;
    if (seen.has(candidate)) return;
    seen.add(candidate);

    // Scope card text to the nearest result row (not a page-wide wrapper div).
    const row = $(el).closest('.appRow, .listWidget, .infoSlide, li');
    const cardText = (row.length ? row : $(el).parent()).text().toLowerCase();
    const linkText = $(el).text().toLowerCase();
    const isExactPkg = Boolean(pkgLower) && (href.toLowerCase().includes(pkgLower) || cardText.includes(pkgLower));
    const isNameMatch = Boolean(nameLower) && (
      slug.includes(nameLower)
      || linkText.includes(nameLower)
      || cardText.includes(nameLower)
    );
    const tokens = String(opts.query || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !['android', 'app', 'apps', 'com', 'org', 'net', 'the', 'and', 'for', 'free', 'apk'].includes(t));
    const tokenHits = tokens.filter((t) => slug.includes(t) || linkText.includes(t)).length;
    candidates.push({ candidate, isExactPkg, isNameMatch, tokenHits });
  });

  const exact = candidates.find((c) => c.isExactPkg);
  if (exact) return exact.candidate;
  const byName = candidates.find((c) => c.isNameMatch);
  if (byName) return byName.candidate;
  if (opts.query) {
    const matching = candidates
      .filter((c) => c.tokenHits > 0)
      .sort((a, b) => b.tokenHits - a.tokenHits);
    return matching[0]?.candidate || null;
  }
  return candidates[0]?.candidate || null;
}

/**
 * Search APKMirror dynamically using `packageId` first, then optional `appName`.
 * Routes direct requests through `apkmirrorFetch` (keeping `withApkmirrorPacing`
 * active) and falls back to `cf_get.fetchFromSolverHtml` on 403/challenge.
 *
 * @param {string} packageId
 * @param {string|null} [appName]
 * @param {object} [opts={}]
 * @param {string|null} [opts.excludePath=null] Configured path to skip (e.g. after 404).
 * @param {Function} [opts.fetchImpl] Optional fetch override for tests.
 * @param {Function} [opts.solverFetchImpl] Optional CF solver override for tests.
 * @param {object} [opts.cheerioImpl] Optional HTML parser override for tests.
 * @returns {Promise<string|null>}
 */
async function discoverApkmirrorPath(packageId, appName = getAppName(packageId), opts = {}) {
  const fetchImpl = opts.fetchImpl || apkmirrorFetch;
  const solverFetchImpl = opts.solverFetchImpl || fetchFromSolverHtml;
  const queries = [];
  if (packageId) queries.push(packageId);
  if (appName && String(appName).toLowerCase() !== String(packageId || '').toLowerCase()) {
    queries.push(appName);
  }

  for (const query of queries) {
    const searchUrl = `${APKMIRROR_ORIGIN}/?post_type=app_release&searchtype=app&s=${encodeURIComponent(query)}`;
    console.error(`[apkmirror] Discovering app path via search: ${searchUrl}`);

    let html = null;
    let skipSolver = false;
    try {
      // Only pass fetch-style options to a custom fetchImpl; apkmirrorFetch expects (url, cookies, referer).
      const response = opts.fetchImpl
        ? await fetchImpl(searchUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:124.0) Gecko/20100101 Firefox/124.0',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        })
        : await apkmirrorFetch(searchUrl);
      const text = await response.text();
      if (response.ok && !isChallenge(response.status, text, response.headers)) {
        html = text;
      } else if (response.status === 429) {
        throw Object.assign(new Error(`HTTP 429 for ${searchUrl}`), { status: 429 });
      } else if (response.status === 404 && !isChallenge(response.status, text, response.headers)) {
        console.error(`[apkmirror] Search returned 404 for "${query}"`);
        skipSolver = true;
      } else {
        console.error(`[apkmirror] Search challenged/blocked (${response.status}); trying cf-solver...`);
      }
    } catch (err) {
      if (err && err.status === 429) throw err;
      if (err && err.status === 404) {
        console.error(`[apkmirror] Search returned 404 for "${query}"`);
        skipSolver = true;
      } else {
        console.error(`[apkmirror] Direct search failed for "${query}" (${err.message}); trying cf-solver...`);
      }
    }

    if (!html && !skipSolver) {
      try {
        const solverRes = await solverFetchImpl(searchUrl);
        html = solverRes?.html || null;
      } catch (solverErr) {
        console.error(`[apkmirror] cf-solver search failed for "${query}" (${solverErr.message})`);
      }
    }

    if (!html) continue;

    const found = parseApkmirrorSearchPath(html, packageId, {
      appName,
      query,
      excludePath: opts.excludePath,
      cheerioImpl: opts.cheerioImpl,
    });
    if (found) {
      console.error(`[apkmirror] Discovered path for ${packageId}: ${found}`);
      recordDiscoveredOverride(process.env.APK_BUILD_ID || packageId, 'apkmirror_path', found);
      return found;
    }
  }

  return null;
}

async function resolveApkmirrorReleaseSlug(apkmirrorPath, version, opts = {}) {
  const page = opts.page;
  const fetchImpl = opts.fetchImpl || apkmirrorFetch;
  const cheerioImpl = opts.cheerioImpl || htmlParser;

  const listUrl = `https://www.apkmirror.com/apk/${apkmirrorPath}/all-versions/`;
  const tailCandidates = apkmirrorReleaseTailCandidates(version);
  const fallback = buildReleasePageUrl(apkmirrorPath, version);
  let inferred;

  try {
    let html;
    if (page) {
      await navigateApkmirror(page, listUrl);
      html = await page.content();
    } else {
      const response = await fetchImpl(listUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:124.0) Gecko/20100101 Firefox/124.0',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      if (!response.ok) {
        throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
      }
      html = await response.text();
    }
    const $ = cheerioImpl.load(html);

    let matchedTail = null;
    let matchedHref = null;
    for (const tail of tailCandidates) {
      const href = $(`a[href$="${tail}"]`).first().attr('href');
      if (href) {
        matchedTail = tail;
        matchedHref = href;
        break;
      }
    }
    if (matchedHref) {
      const abs = matchedHref.startsWith('http')
        ? matchedHref
        : `https://www.apkmirror.com${matchedHref}`;
      const suffixNote = matchedTail === tailCandidates[0] ? '' : ` (matched via fallback tail ${matchedTail})`;
      console.error(`[apkmirror-slug-resolve] ${apkmirrorPath} v${version} → ${abs}${suffixNote}`);
      return abs;
    }
    inferred = inferReleaseUrl($('a[href$="-release/"]').map((_, a) => $(a).attr('href')).get(), apkmirrorPath, version);
    if (!inferred) throw new Error(`No release link found ending in any of: ${tailCandidates.join(', ')}`);
  } catch (err) {
    if (err.status === 429) throw err;
    // On a genuine 404 (e.g. slug renamed from samsung-browser to
    // samsung-internet-for-android), try dynamic search once before falling back.
    if (err.status === 404 && !opts._isRediscovery && !/Cloudflare block/.test(err.message)) {
      const pkg = opts.packageId || null;
      const appName = opts.appName !== undefined ? opts.appName : (pkg ? getAppName(pkg) : null);
      const fallbackQuery = apkmirrorPath.split('/').pop() || null;
      const discoverImpl = opts.discoverImpl || discoverApkmirrorPath;
      if (pkg || fallbackQuery) {
        console.error(`[apkmirror-slug-resolve] ${apkmirrorPath}/all-versions/ returned 404; trying dynamic discovery...`);
        try {
          const discovered = await discoverImpl(pkg || fallbackQuery, appName, {
            excludePath: apkmirrorPath,
            fetchImpl: opts.fetchImpl,
            solverFetchImpl: opts.solverFetchImpl,
            cheerioImpl,
          });
          if (discovered && discovered !== apkmirrorPath) {
            console.error(`[apkmirror-slug-resolve] Rediscovered slug ${apkmirrorPath} → ${discovered}`);
            return await resolveApkmirrorReleaseSlug(discovered, version, {
              ...opts,
              _isRediscovery: true,
            });
          }
        } catch (discoverErr) {
          if (discoverErr && discoverErr.status === 429) throw discoverErr;
          console.error(`[apkmirror-slug-resolve] Dynamic discovery failed (${discoverErr.message})`);
        }
      }
    }
    console.error(`[apkmirror-slug-resolve] ${apkmirrorPath} v${version} → fallback (${err.message})`);
    return fallback;
  }

  if (inferred !== fallback) {
    try {
      if (page) {
        await navigateApkmirror(page, inferred);
      } else {
        const response = await fetchImpl(inferred);
        if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status} for inferred release`), { status: response.status });
      }
    } catch (err) {
      if (err.status !== 404 || /Cloudflare block/.test(err.message)) throw err;
      console.error(`[apkmirror-slug-resolve] inferred release not found → ${fallback}`);
      return fallback;
    }
  }
  console.error(`[apkmirror-slug-resolve] ${apkmirrorPath} v${version} → ${inferred} (not listed; name inferred from listed releases)`);
  return inferred;
}

async function apkmirrorFetch(url, cookies = {}, referer = null) {
  return withApkmirrorPacing(async (gate) => {
    const execAsync = require('node:util').promisify(require('node:child_process').execFile);
    const args = [
      '-s', '-L', '--proto', '=https', '--proto-redir', '=https', '--max-time', '30', '-D', '-',
      '-A', 'Mozilla/5.0 (X11; Linux x86_64; rv:124.0) Gecko/20100101 Firefox/124.0',
      '-H', 'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
      '-H', 'Accept-Language: en-US,en;q=0.9',
      '-H', 'DNT: 1',
      '-w', '\n%{http_code}',
    ];
    if (referer) args.push('-H', `Referer: ${referer}`);
    if (Object.keys(cookies).length > 0) {
      args.push('-H', `Cookie: ${Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ')}`);
    }
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.hostname !== 'www.apkmirror.com' || target.username || target.password || target.port) {
      throw new Error('Invalid APKMirror URL');
    }
    args.push('--', target.href);

    const { stdout: output } = await execAsync('curl', args, { timeout: 35000, maxBuffer: 10 * 1024 * 1024, encoding: 'utf8' });
    const lastNewline = output.lastIndexOf('\n');
    const statusCode = parseInt(output.slice(lastNewline + 1).trim(), 10);
    let body = output.slice(0, lastNewline);
    let retryAfter;
    while (/^HTTP\/\S+ \d{3}/.test(body)) {
      const end = body.search(/\r?\n\r?\n/);
      if (end < 0) break;
      retryAfter = body.slice(0, end).match(/^retry-after:\s*(.+)$/im)?.[1]?.trim();
      body = body.slice(end).replace(/^\r?\n\r?\n/, '');
    }
    if (statusCode === 429) await gate.cooldown(retryAfter);
    if (statusCode >= 400) throw Object.assign(new Error(`HTTP ${statusCode} for ${url}`), { status: statusCode });

    return {
      text: async () => body,
      headers: { getSetCookie: () => [] },
      ok: statusCode < 400,
      status: statusCode,
    };
  });
}

// ---------------------------------------------------------------------------
// 4. URL Verification & APKPure Variant Probing
// ---------------------------------------------------------------------------

async function verifyUrl(url) {
  if (!url) {
    throw new Error('URL is required');
  }

  let safeUrl;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') {
      console.error(`[url-cache] URL verify rejected: non-https scheme "${parsed.protocol}"`);
      return false;
    }
    safeUrl = parsed.toString();
  } catch (e) {
    console.error(`[url-cache] URL verify rejected: unparseable URL (${e.message})`);
    return false;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUTS.urlVerify);
  try {
    const response = await fetch(safeUrl, {
      method: 'HEAD',
      signal: controller.signal,
      redirect: 'follow',
    });

    const isValid = response.ok;
    console.error(`[url-cache] URL verify: ${isValid ? 'valid' : 'invalid'} (${response.status})`);
    return isValid;
  } catch (e) {
    console.error(`[url-cache] URL verify failed: ${e.message}`);
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchApkpureVersionListing(packageId, fetchImpl = fetch, signal) {
  if (typeof packageId !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageId)) {
    throw new Error('Invalid APKPure package ID');
  }
  const apiUrl = new URL('https://api.pureapk.com/m/v3/cms/app_version?hl=en-US');
  apiUrl.searchParams.set('package_name', packageId);
  const response = await fetchImpl(apiUrl.href, {
    redirect: 'error',
    signal: signal ? AbortSignal.any([AbortSignal.timeout(TIMEOUTS.sourceResolve), signal]) : AbortSignal.timeout(TIMEOUTS.sourceResolve),
    headers: {
      'User-Agent': 'Mozilla/5.0',
      'x-cv': '3172501',
      'x-sv': '29',
      'x-gp': '1',
    },
  });

  if (!response.ok) {
    throw new Error(`APKPure API returned ${response.status}`);
  }

  return response.text();
}

async function probeZipTail(url, signal, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(url, { headers: { Range: `bytes=-${ZIP_TAIL_BYTES}`, 'User-Agent': 'Mozilla/5.0' }, signal });
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec((res.headers.get('content-range') || '').trim());
    const [start, end, total] = range ? range.slice(1).map(Number) : [];
    if (
      res.status !== 206 || !range || !res.body || ![start, end, total].every(Number.isSafeInteger)
      || total <= 0 || start < 0 || start > end || end !== total - 1 || start !== Math.max(0, total - ZIP_TAIL_BYTES)
    ) {
      return null;
    }
    const length = end - start + 1;
    const body = await readAtMost(res.body, length);
    return body && body.length === length ? zipCentralDirNames(body, total) : null;
  } catch {
    return null;
  } finally {
    try { await res?.body?.cancel(); } catch { /* already closed */ }
  }
}

async function readAtMost(stream, limit) {
  if (!Number.isSafeInteger(limit) || limit < 0) return null;
  const cap = Math.min(limit, ZIP_TAIL_BYTES);
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.length;
      if (size > cap) return null;
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

async function rankApkpureVariants(urls, arch, deadline, fetchImpl) {
  if (urls.length < 2) return urls;
  const probeSignal = () => (deadline ? AbortSignal.any([AbortSignal.timeout(10_000), deadline]) : AbortSignal.timeout(10_000));
  const names = await Promise.all(urls.map((u) => probeZipTail(u, probeSignal(), fetchImpl)));
  console.error(`[apkpure-variants] ${names.filter((n) => hasArchSplit(n, arch)).length} of ${urls.length} variants have config.${String(arch).replace(/-/g, '_')}.apk`);
  return rankVariantsByArch(urls, new Map(urls.map((u, i) => [u, names[i]])), arch);
}

// ---------------------------------------------------------------------------
// 5. Source Resolvers
// ---------------------------------------------------------------------------

async function resolveApkeepVariant(packageId, version) {
  const body = await fetchApkpureVersionListing(packageId);
  const chosenUrl = (await rankApkpureVariants(listMatchingVariants(body, version), wantedArch()))[0];
  if (!chosenUrl) {
    throw new Error(`No APKPure XAPK URLs found for ${packageId}@${version}`);
  }

  try {
    const parsed = new URL(chosenUrl);
    const c = parsed.searchParams.get('c');
    if (c) {
      const parts = c.split('|');
      if (parts.length >= 3) {
        const decoded = Buffer.from(parts[2], 'base64').toString('utf8');
        const inner = new URLSearchParams(decoded);
        const size = inner.get('s') || '0';
        console.error(`[apkeep-resolve] APKPure variant for ${packageId}@${version}: ${size} bytes`);
      }
    }
  } catch {
    /* size logging is best-effort */
  }

  return chosenUrl;
}

async function resolveApkeep(packageId, version, _opts = {}) {
  if (!packageId || !packageId.includes('.')) {
    throw new Error('Invalid packageId format');
  }
  if (!version) {
    throw new Error('Version is required');
  }

  console.error(`[apkeep-resolve] Resolving ${packageId} v${version}`);

  // Honor optional `apkpure_url` override when present in config.json.
  const apkpureUrl = getApkpureUrl(packageId);
  if (apkpureUrl) {
    try {
      const parsed = new URL(apkpureUrl);
      const isDirectBinary = parsed.protocol === 'https:' && (
        parsed.hostname === 'd.apkpure.com'
        || parsed.hostname === 'download.pureapk.com'
        || /\.(?:apk|xapk)$/i.test(parsed.pathname)
      );
      if (isDirectBinary) {
        console.error(`[apkeep-resolve] Using configured apkpure_url override: ${apkpureUrl}`);
        return { url: apkpureUrl, source: 'apkeep' };
      }
      const overridePkg = extractPackageIdFromApkpureUrl(apkpureUrl);
      if (overridePkg && overridePkg !== packageId) {
        console.error(`[apkeep-resolve] Trying packageId from apkpure_url override: ${overridePkg}`);
        const overrideUrl = await resolveApkeepVariant(overridePkg, version);
        return { url: overrideUrl, source: 'apkeep' };
      }
    } catch (overrideErr) {
      // Fall back to standard dynamic resolution by packageId.
      console.error(`[apkeep-resolve] apkpure_url override failed (${overrideErr.message}); falling back to ${packageId}`);
    }
  }

  try {
    const arm64Url = await resolveApkeepVariant(packageId, version);
    return { url: arm64Url, source: 'apkeep' };
  } catch (variantErr) {
    console.error(`[apkeep-resolve] Custom resolver failed (${variantErr.message})`);
    throw new Error(`apkeep resolver failed: ${variantErr.message}`, { cause: variantErr });
  }
}

async function resolveApkmirrorApi(packageId, version, opts = {}) {
  console.error(`[apkmirror-api-resolve] Resolving ${packageId} v${version}`);

  const discoverImpl = opts.discoverImpl || discoverApkmirrorPath;
  const fetchImpl = opts.fetchImpl || fetch;
  const configuredPath = getApkmirrorPath(packageId);
  let apkmirrorPath = configuredPath;
  if (!apkmirrorPath) {
    apkmirrorPath = await discoverImpl(packageId, getAppName(packageId), opts);
  }
  if (!apkmirrorPath) {
    throw new Error(`Could not locate APKMirror path for ${packageId}`);
  }

  const fetchApi = async (slugPath) => {
    const apiUrl = `https://www.apkmirror.com/wp-json/apkm/v1/${slugPath}/${version}`;
    const response = await fetchImpl(apiUrl, {
      signal: AbortSignal.timeout(TIMEOUTS.sourceResolve),
      headers: {
        Authorization: apkMirrorAuthHeader(),
        Accept: 'application/json',
      },
    });
    if (!response.ok) {
      throw Object.assign(new Error(`API returned ${response.status}`), { status: response.status });
    }
    const data = await response.json();
    if (!data.downloadUrl) {
      throw new Error('No download URL in API response');
    }
    return data.downloadUrl;
  };

  try {
    let downloadUrl;
    try {
      downloadUrl = await fetchApi(apkmirrorPath);
    } catch (firstErr) {
      // Retry once with dynamic discovery if a configured slug returns 404.
      if (configuredPath && firstErr.status === 404) {
        console.error(`[apkmirror-api-resolve] ${apkmirrorPath} returned 404; trying dynamic discovery...`);
        const rediscovered = await discoverImpl(packageId, getAppName(packageId), {
          ...opts,
          excludePath: apkmirrorPath,
        });
        if (rediscovered && rediscovered !== apkmirrorPath) {
          downloadUrl = await fetchApi(rediscovered);
        } else {
          throw firstErr;
        }
      } else {
        throw firstErr;
      }
    }

    console.error(`[apkmirror-api-resolve] Got URL: ${downloadUrl}`);
    return { url: downloadUrl, source: 'apkmirror-api' };
  } catch (e) {
    console.error(`[apkmirror-api-resolve] Failed: ${e.message}`);
    throw e;
  }
}

async function resolveApkmirror(packageId, version, opts = {}) {
  console.error(`[apkmirror-resolve] Resolving ${packageId} v${version}`);

  const discoverImpl = opts.discoverImpl || discoverApkmirrorPath;
  let apkmirrorPath = getApkmirrorPath(packageId);
  if (!apkmirrorPath) {
    apkmirrorPath = await discoverImpl(packageId, getAppName(packageId), opts);
  }
  if (!apkmirrorPath) {
    throw new Error(`Could not locate APKMirror path for ${packageId}`);
  }

  const url = await resolveApkmirrorUrl(apkmirrorPath, version, { ...opts, packageId });
  console.error(`[apkmirror-resolve] Got URL: ${url}`);

  return { url, source: 'apkmirror' };
}

// ---------------------------------------------------------------------------
// 6. Direct URL Download & Parallel Source Resolver
// ---------------------------------------------------------------------------

async function downloadWithUrl(url, outputDir, packageId, version, opts = {}) {
  const parsedUrl = new URL(url);
  if (parsedUrl.protocol !== 'https:') throw new Error('Download URL must use HTTPS');
  if (parsedUrl.username || parsedUrl.password) throw new Error('Download URL must not contain credentials');
  const safeUrl = parsedUrl.toString();
  const spawnImpl = opts.spawnImpl || spawn;
  let preferredArchForUrl = '';
  try {
    preferredArchForUrl = loadConfig().preferred_arch || '';
  } catch { /* missing/invalid config */ }

  console.error(`[download-url] Downloading from: ${url}`);

  const filename = `${packageId}_${version}.apk`;
  const outputPath = path.join(outputDir, filename);
  const sleep = opts.sleepImpl || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const MAX_RETRIES = 3;
  const limits = { timeoutMs: opts.timeoutMs, expired: opts.expired };

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    if (attempt > 1) {
      console.error(`[download-url] Retry attempt ${attempt}/${MAX_RETRIES}...`);
      await sleep((attempt - 1) * 2000);
    }
    opts.signal?.throwIfAborted();

    try {
      const fd = fs.openSync(outputPath, 'w');
      try {
        await new Promise((resolve, reject) => {
          const userAgentArgs = opts.userAgent ? ['-A', opts.userAgent] : [];
          const curl = spawnImpl(
            'curl',
            [
              '-q', '-sS', ...userAgentArgs, '-L', '--globoff',
              '--proto', '=https', '--proto-redir', '=https',
              '--connect-timeout', '15', '--max-time', '120', '--fail', '--', safeUrl,
            ],
            { stdio: ['ignore', fd, 'pipe'], signal: opts.signal },
          );
          curl.on('error', reject);
          let stderr = '';
          curl.stderr.on('data', (data) => { stderr += data.toString(); });
          curl.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`curl failed: ${stderr.trim()}`));
          });
        });
      } catch (error) {
        try { fs.unlinkSync(outputPath); } catch { /* best-effort */ }
        throw error;
      } finally {
        fs.closeSync(fd);
      }

      try {
        const stats = fs.statSync(outputPath);
        if (stats.size < 10000) throw new Error(`Downloaded file too small: ${stats.size} bytes`);

        let actualVersion = version;
        if (detectApkShape(outputPath, limits) === 'bundle') {
          console.error('[download-url] Split package detected — skipping aapt version check (caller validates inner base.apk)');
        } else {
          const validation = validateApkVersion(outputPath, version, {
            expectedPackage: packageId,
            execFileSyncImpl: opts.execFileSyncImpl,
            timeoutMs: opts.timeoutMs,
          });
          if (!validation.valid) {
            throw new Error(`VERSION MISMATCH: expected ${version}, got ${validation.actualVersion}${validation.error ? ` (${validation.error})` : ''}`);
          }
          actualVersion = validation.actualVersion;
        }
        validateDownloadedApkAbi(outputPath, preferredArchForUrl, limits);
        console.error(`[download-url] Downloaded and validated: ${outputPath} (${stats.size} bytes)`);
        return { success: true, path: outputPath, filename, version: actualVersion, source: 'direct-url', url };
      } catch (error) {
        try { fs.unlinkSync(outputPath); } catch { /* best-effort */ }
        throw error;
      }
    } catch (err) {
      if (
        (err.message && err.message.includes('VERSION MISMATCH'))
        || err.code === ABI_MISMATCH
        || /returned error:\s*(?:403|404|410|429)\b/i.test(err.message || '')
      ) {
        throw err;
      }
      if (attempt === MAX_RETRIES || opts.signal?.aborted || opts.expired?.()) {
        throw err;
      }
      console.error(`[download-url] Attempt ${attempt} failed: ${err.message}`);
    }
  }
}

/**
 * Parse deterministic-absence source hints so build jobs skip re-probing sources
 * that pre-download already confirmed lack the requested version.
 *
 * Reads (in priority order):
 *   1. `opts.skipSources` (Set, array, or comma-separated string)
 *   2. `process.env.SKIP_SOURCES` (comma-separated string)
 *   3. `process.env.PRE_DOWNLOAD_HINTS` JSON map (`{ [buildId|packageId]: [...] }`)
 *
 * Invalid/missing values fail open to an empty `Set`.
 *
 * @param {string} packageId
 * @param {object} [opts={}]
 * @returns {Set<string>}
 */
function parseSkipSources(packageId, opts = {}) {
  const out = new Set();
  const add = (item) => {
    const key = String(item || '').trim().toLowerCase();
    if (key) out.add(key);
  };

  const explicit = opts.skipSources;
  if (explicit instanceof Set || Array.isArray(explicit)) {
    for (const item of explicit) add(item);
    return out;
  }
  if (typeof explicit === 'string') {
    for (const item of explicit.split(',')) add(item);
    return out;
  }

  if (process.env.SKIP_SOURCES) {
    for (const item of process.env.SKIP_SOURCES.split(',')) add(item);
    return out;
  }

  const rawHints = process.env.PRE_DOWNLOAD_HINTS;
  if (rawHints) {
    try {
      const hints = JSON.parse(rawHints);
      const buildId = process.env.APK_BUILD_ID || packageId;
      const list = hints?.[buildId] ?? hints?.[packageId];
      if (Array.isArray(list)) {
        for (const item of list) add(item);
      }
    } catch {
      // Malformed hint JSON must never block downloads.
    }
  }
  return out;
}

/**
 * Race all eligible APK sources in parallel and return the first winning URL
 * according to the configured order (or sharded order when enabled).
 *
 * @param {string} packageId
 * @param {string} version
 * @param {object} [opts={}]
 * @returns {Promise<{url: string, source: string}>}
 */
async function parallelResolveSources(packageId, version, opts = {}) {
  const skipSources = parseSkipSources(packageId, opts);
  const sourceResolvers = opts.sourceResolvers || {};
  const apiConfigured = Boolean(sourceResolvers.apkmirrorApi) || hasApkmirrorApiCreds();
  if (!apiConfigured) {
    console.error('[apkmirror-api-resolve] Skipped: APKMIRROR_API_USER/PASS not set');
  }
  // All five sources now support optional config overrides with dynamic discovery.
  const scraperConfigured = true;
  const uptodownConfigured = true;
  const apkcomboConfigured = true;
  const apkcubeConfigured = true;

  const sourceBuckets = {
    apkmirror: [
      ...(apiConfigured ? [{
        name: 'apkmirror-api',
        fn: () => (sourceResolvers.apkmirrorApi
          ? sourceResolvers.apkmirrorApi(packageId, version)
          : resolveApkmirrorApi(packageId, version, opts)),
      }] : []),
      ...(scraperConfigured ? [{
        name: 'apkmirror',
        fn: () => (sourceResolvers.apkmirror
          ? sourceResolvers.apkmirror(packageId, version)
          : resolveApkmirror(packageId, version, opts)),
      }] : []),
    ],
    apkeep: [{
      name: 'apkeep',
      fn: () => (sourceResolvers.apkeep
        ? sourceResolvers.apkeep(packageId, version)
        : resolveApkeep(packageId, version, opts)),
    }],
    uptodown: uptodownConfigured ? [{
      name: 'uptodown',
      fn: () => (sourceResolvers.uptodown
        ? sourceResolvers.uptodown(packageId, version)
        : resolveUptodownUrl(packageId, version)),
    }] : [],
    apkcombo: apkcomboConfigured ? [{
      name: 'apkcombo',
      fn: () => (sourceResolvers.apkcombo
        ? sourceResolvers.apkcombo(packageId, version)
        : resolveApkcomboUrl(packageId, version)),
    }] : [],
    apkcube: apkcubeConfigured ? [{
      name: 'apkcube',
      fn: () => (sourceResolvers.apkcube
        ? sourceResolvers.apkcube(packageId, version)
        : resolveApkcubeUrl(packageId, version)),
    }] : [],
  };

  const shardingOn = opts.sourceSharding !== undefined
    ? Boolean(opts.sourceSharding)
    : isSourceShardingEnabled();
  const orderedKeys = getShardedOrder(packageId, DEFAULT_SHARD_ORDER, shardingOn);
  const allSources = orderedKeys.flatMap((key) => sourceBuckets[key] || []);
  const filteredSources = skipSources.size
    ? allSources.filter((s) => !skipSources.has(s.name))
    : allSources;

  // Fail-open guard: never let hint filtering drop the entire source chain.
  const sources = filteredSources.length ? filteredSources : allSources;
  if (skipSources.size && filteredSources.length && filteredSources.length < allSources.length) {
    const skipped = allSources.filter((s) => skipSources.has(s.name)).map((s) => s.name);
    console.error(`[parallel-resolve] Skipping source(s) marked absent by pre-download: ${skipped.join(', ')}`);
  } else if (skipSources.size && !filteredSources.length) {
    console.error('[parallel-resolve] Ignoring pre-download skip hints (would exclude all sources)');
  }

  const SOURCE_TIMEOUT = TIMEOUTS.sourceResolve;
  console.error(
    `[parallel-resolve] Starting parallel resolution for ${packageId} v${version} `
    + `(order: ${sources.map((s) => s.name).join(' -> ')}, sharding: ${shardingOn ? 'on' : 'off'})`,
  );
  const startTime = Date.now();

  const promises = sources.map((source, index) => {
    let timer;
    return (async () => {
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${source.name} timeout`)),
          SOURCE_TIMEOUT,
        );
      });
      try {
        return await Promise.race([source.fn(), timeoutPromise]);
      } finally {
        clearTimeout(timer);
      }
    })().catch((reason) => ({
      __rejected: true,
      index,
      name: source.name,
      reason,
    }));
  });

  for (let i = 0; i < sources.length; i += 1) {
    const sourceName = sources[i].name;
    const result = await promises[i];
    if (result && result.__rejected) {
      const error = result.reason?.message || 'Unknown error';
      console.error(`[parallel-resolve] ${sourceName} failed: ${error}`);
      continue;
    }
    if (result && result.url) {
      const elapsed = Date.now() - startTime;
      console.error(`[parallel-resolve] Winner: ${sourceName} (after ${elapsed}ms)`);
      return { ...result, source: result.source || sourceName };
    }
    console.error(`[parallel-resolve] ${sourceName} failed: returned no URL`);
  }

  throw new Error('All sources failed to resolve URL');
}

// ---------------------------------------------------------------------------
// 7. Command Runner & Source-Specific Downloaders
// ---------------------------------------------------------------------------

function runCommand(cmd, args, options = {}) {
  const { execFileImpl = execFile, ...commandOptions } = options;
  const timeout = commandOptions.timeout || TIMEOUTS.commandDefault;

  return new Promise((resolve, reject) => {
    const proc = execFileImpl(cmd, args, {
      timeout,
      stdio: commandOptions.stdio || ['pipe', 'pipe', 'pipe'],
      ...commandOptions,
    });

    let stdout = '';
    let stderr = '';

    if (proc.stdout) {
      proc.stdout.on('data', (data) => { stdout += data; });
    }
    if (proc.stderr) {
      proc.stderr.on('data', (data) => { stderr += data; });
    }

    let settled = false;
    const settle = (fn) => {
      if (settled) return;
      settled = true;
      fn();
    };

    proc.on('close', (code, signal) => {
      if (signal === 'SIGTERM' && code === null) {
        settle(() => reject(new Error(`Command timed out after ${timeout}ms: ${cmd}`)));
        return;
      }
      if (code === 0) {
        settle(() => resolve({ stdout, stderr, code }));
      } else {
        settle(() => reject(new Error(`Command failed with code ${code}: ${stderr || cmd}`)));
      }
    });

    proc.on('error', (err) => {
      settle(() => reject(err));
    });
  });
}

async function downloadWithApkeep(packageId, version, outputDir, opts = {}) {
  console.error(`[apkeep] Attempting download for ${packageId} v${version}`);

  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const versionArg = version;
  let downloadedVersion = version;

  if (fs.existsSync(outputDir)) {
    const files = fs.readdirSync(outputDir);
    for (const file of files) {
      if (file !== '.playwright-temp') {
        try {
          fs.unlinkSync(path.join(outputDir, file));
        } catch { /* ignore */ }
      }
    }
  }

  console.error(`[apkeep] Requesting specific version ${version}...`);
  let apkeepSucceeded = false;
  let apkPath = null;
  let abiMismatchError = null;
  try {
    await runCommand('apkeep', ['-a', `${packageId}@${versionArg}`, '-d', 'apk-pure', outputDir], {
      timeout: TIMEOUTS.apkeepDownload,
      execFileImpl: opts.execFileImpl,
    });

    apkPath = findApkFile(outputDir);
    if (apkPath) {
      const stats = fs.statSync(apkPath);
      if (stats.size > 1000) {
        console.error(`[apkeep] Downloaded: ${apkPath} (${stats.size} bytes)`);

        const isSplitPackage = /\.(xapk|apkm|apks)$/i.test(apkPath);
        if (!isSplitPackage) {
          const validation = validateApkVersion(apkPath, version, {
            expectedPackage: packageId,
            execFileSyncImpl: opts.execFileSyncImpl,
          });
          if (!validation.valid) {
            try { fs.unlinkSync(apkPath); } catch { /* best-effort */ }
            throw new Error(`VERSION MISMATCH: Downloaded APK v${validation.actualVersion} but wanted v${version}. ${validation.error || 'The requested version is not available from APKPure.'}`);
          }
        } else {
          console.error('[apkeep] Split package detected — skipping aapt version check (aapt can\'t parse zip-of-zips; caller validates inner base.apk)');
        }

        let preferredArchForApkeep = '';
        try {
          preferredArchForApkeep = loadConfig().preferred_arch || '';
        } catch { /* missing/invalid config */ }
        try {
          validateDownloadedApkAbi(apkPath, preferredArchForApkeep);
        } catch (abiErr) {
          try { fs.unlinkSync(apkPath); } catch { /* best-effort */ }
          if (abiErr && abiErr.code === ABI_MISMATCH) {
            abiErr.fileSize = stats.size;
            abiMismatchError = abiErr;
          }
          throw abiErr;
        }

        downloadedVersion = version;
        console.error(`[apkeep] Version validated: ${downloadedVersion}`);
        apkeepSucceeded = true;
      }
    }
  } catch (e) {
    console.error(`[apkeep] Failed: ${e.message}`);
  }

  if (!apkeepSucceeded) {
    // Preserve ABI_MISMATCH so callers know the version exists on APKPure
    // and can probe remaining variants instead of treating it as absent.
    if (abiMismatchError) throw abiMismatchError;
    throw new Error(`APKPure does not have ${packageId}@${version} - version not available`);
  }

  return {
    success: true,
    filepath: apkPath,
    version: downloadedVersion,
    source: 'apkeep',
    url: `apkeep:${packageId}@${downloadedVersion}`,
  };
}

async function downloadWithApkmirrorApi(packageId, version, outputDir) {
  console.error(`[apkmirror-api] Attempting download for ${packageId} v${version} via API`);

  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const { url: downloadUrl } = await resolveApkmirrorApi(packageId, version);
  const result = await downloadWithUrl(downloadUrl, outputDir, packageId, version);
  console.error(`[apkmirror-api] Downloaded via downloadWithUrl: ${result.path}`);

  return {
    ...result,
    source: 'apkmirror-api',
    url: downloadUrl,
  };
}

async function downloadViaPlaywright(apkmirrorPath, version, outputDir, opts = {}) {
  const config = loadConfig();
  const preferredArch = config.preferred_arch || 'arm64-v8a';
  const priorities = buildVariantPriorities(preferredArch);

  console.error(`[apkmirror-pw] Starting browser download for ${apkmirrorPath} v${version}`);

  const { browser, page } = await openApkmirror(chromium);

  try {
    const page1Url = await resolveApkmirrorReleaseSlug(apkmirrorPath, version, {
      page,
      packageId: opts.packageId,
    });
    console.error(`[apkmirror-pw] Page 1: ${page1Url}`);
    await navigateApkmirror(page, page1Url);
    const $1 = htmlParser.load(await page.content());
    const variantHref = selectVariant($1, priorities);

    const page2Url = `https://www.apkmirror.com${variantHref}`;
    console.error(`[apkmirror-pw] Page 2: ${page2Url}`);
    await navigateApkmirror(page, page2Url);
    const $2 = htmlParser.load(await page.content());
    const dlButtonHref = $2('a.downloadButton[href]').attr('href');
    if (!dlButtonHref) throw new Error('Download button not found on APKMirror variant page');

    const page3Url = `https://www.apkmirror.com${dlButtonHref}`;
    console.error(`[apkmirror-pw] Page 3: ${page3Url}`);
    await navigateApkmirror(page, page3Url);
    try {
      const agreeClicked = await page.evaluate(() => {
        for (const btn of document.querySelectorAll('button')) {
          if (/^AGREE$/i.test(btn.textContent.trim())) {
            btn.click();
            return true;
          }
        }
        return false;
      });
      if (agreeClicked) console.error('[apkmirror-pw] Dismissed consent popup');
      await page.waitForTimeout(1500);
    } catch {
      // Best-effort
    }

    const $3 = htmlParser.load(await page.content());
    const finalHref = $3('#download-link[href]').attr('href');
    if (!finalHref) {
      throw new Error('Final #download-link not found on APKMirror download page');
    }
    const finalUrl = finalHref.startsWith('http') ? finalHref : `https://www.apkmirror.com${finalHref}`;
    console.error(`[apkmirror-pw] Resolved URL: ${finalUrl}`);

    const fallbackFilename = `${apkmirrorPath.split('/').pop()}_${version}.apk`;
    let suggestedFilename = fallbackFilename;
    let destPath = path.join(outputDir, suggestedFilename);
    try {
      const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
      await page.click('#download-link', { force: true });
      const dl = await downloadPromise;

      suggestedFilename = dl.suggestedFilename() || fallbackFilename;
      destPath = path.join(outputDir, suggestedFilename);
      console.error(`[apkmirror-pw] Saving download to: ${destPath}`);
      await dl.saveAs(destPath);
    } catch (pwDownloadErr) {
      console.error(`[apkmirror-pw] Browser download event failed (${pwDownloadErr.message}); trying curl with cookies...`);
      const cookieFile = process.env.APKMIRROR_COOKIE_FILE
        || path.join(process.env.APKMIRROR_PACING_DIR || process.env.RUNNER_TEMP || require('node:os').tmpdir(), 'apkmirror_cookies.txt');
      const curlArgs = ['-fSL', '--proto', '=https', '--proto-redir', '=https', '--max-time', '180', '-o', destPath, '-e', page3Url];
      if (fs.existsSync(cookieFile)) {
        curlArgs.push('-b', cookieFile);
      }
      curlArgs.push('--', finalUrl);
      await runCommand('curl', curlArgs, { timeout: 190_000 });
    }

    if (!fs.existsSync(destPath)) throw new Error(`File not found after download: ${destPath}`);
    const stats = fs.statSync(destPath);
    if (stats.size < 10000) throw new Error(`Downloaded file too small: ${stats.size} bytes`);

    console.error(`[apkmirror-pw] Download complete: ${destPath} (${stats.size} bytes)`);
    try {
      validateDownloadedApkAbi(destPath, preferredArch);
    } catch (abiErr) {
      try { fs.unlinkSync(destPath); } catch { /* best-effort */ }
      throw abiErr;
    }
    return { success: true, path: destPath, filename: suggestedFilename, url: finalUrl };
  } finally {
    await browser.close();
  }
}

async function downloadWithApkmirror(packageId, version, outputDir) {
  console.error(`[apkmirror] Attempting download for ${packageId} v${version}`);

  let apkmirrorPath = getApkmirrorPath(packageId);
  if (!apkmirrorPath) {
    apkmirrorPath = await discoverApkmirrorPath(packageId);
  }
  if (!apkmirrorPath) {
    throw new Error(`Could not locate APKMirror path for ${packageId}`);
  }

  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  console.error('[apkmirror] Starting APKMirror Playwright fallback...');
  const result = await downloadViaPlaywright(apkmirrorPath, version, outputDir, { packageId });

  if (!result.success) {
    throw new Error('Playwright download failed');
  }

  return {
    success: true,
    filepath: result.path,
    version,
    source: 'apkmirror',
    url: result.url,
  };
}

// ---------------------------------------------------------------------------
// 8. Google Play Version Discovery & APKMirror Scrapers
// ---------------------------------------------------------------------------

async function resolveGooglePlayVersionCode(packageId, version, arch, opts = {}) {
  let apkmirrorError;
  try {
    return await resolveGooglePlayVersionCodeViaApkmirror(packageId, version, arch);
  } catch (error) {
    apkmirrorError = error;
  }
  try {
    const code = await resolveGooglePlayVersionCodeViaApkpure(packageId, version, arch, opts);
    console.error(`[goopdl] APKMirror couldn't give the build number (${apkmirrorError.message}); using APKPure's: ${code}`);
    return code;
  } catch (error) {
    throw new Error(`${apkmirrorError.message}; APKPure: ${error.message}`, { cause: error });
  }
}

async function resolveGooglePlayVersionCodeViaApkpure(packageId, version, arch, { fetchImpl = fetch } = {}) {
  if (arch !== 'arm64-v8a') throw new Error(`no ${arch} build numbers`);
  const code = versionCodeOf(pickSmallestMatchingVariant(await fetchApkpureVersionListing(packageId, fetchImpl), version));
  if (!code) throw new Error(`no build number listed for ${packageId}@${version}`);
  return code;
}

async function resolveGooglePlayVersionCodeViaApkmirror(packageId, version, arch) {
  const apkmirrorPath = getApkmirrorPath(packageId);
  if (!apkmirrorPath) throw new Error('No APKMirror mapping for version discovery');
  const { browser, page } = await openApkmirror(chromium);
  try {
    const releaseUrl = await resolveApkmirrorReleaseSlug(apkmirrorPath, version, { page, packageId });
    await navigateApkmirror(page, releaseUrl);
    const priorities = buildVariantPriorities(arch).filter((p) => p.arch === arch);
    const variant = selectVariant(htmlParser.load(await page.content()), priorities);
    await navigateApkmirror(page, new URL(variant, 'https://www.apkmirror.com').href);
    return extractVersionCode(htmlParser.load(await page.content()), packageId, version);
  } finally {
    await browser.close();
  }
}

async function resolveApkmirrorReleaseSlugViaChromium(apkmirrorPath, version, opts = {}) {
  const { browser, page } = await openApkmirror(chromium);
  try {
    return await resolveApkmirrorReleaseSlug(apkmirrorPath, version, { ...opts, page });
  } finally {
    await browser.close();
  }
}

async function resolveApkmirrorUrlViaCurl(apkmirrorPath, version, priorities, opts = {}) {
  let page1Url;
  try {
    page1Url = await resolveApkmirrorReleaseSlug(apkmirrorPath, version, { packageId: opts.packageId });
  } catch (slugErr) {
    if (!slugErr.message.includes('403')) throw slugErr;
    console.error('[apkmirror-scraper] /all-versions/ blocked by Cloudflare; retrying with Chromium');
    page1Url = await resolveApkmirrorReleaseSlugViaChromium(apkmirrorPath, version, { packageId: opts.packageId });
  }
  console.error(`[apkmirror-scraper] Page 1 (curl): ${page1Url}`);
  const resp1 = await apkmirrorFetch(page1Url);
  let cookies = collectCookies(resp1);
  const $1 = htmlParser.load(await resp1.text());

  const variantHref = selectVariant($1, priorities);
  const page2Url = `https://www.apkmirror.com${variantHref}`;
  console.error(`[apkmirror-scraper] Page 2 (curl): ${page2Url}`);
  const resp2 = await apkmirrorFetch(page2Url, cookies, page1Url);
  cookies = collectCookies(resp2, cookies);
  const $2 = htmlParser.load(await resp2.text());

  const downloadButtonHref = $2('a.downloadButton[href]').attr('href');
  if (!downloadButtonHref) {
    throw new Error('Download button not found on APKMirror variant page');
  }

  const page3Url = `https://www.apkmirror.com${downloadButtonHref}`;
  console.error(`[apkmirror-scraper] Page 3 (curl): ${page3Url}`);
  const resp3 = await apkmirrorFetch(page3Url, cookies, page2Url);
  collectCookies(resp3, cookies);
  const $3 = htmlParser.load(await resp3.text());

  const finalHref =
    $3('a[data-google-interstitial="false"][href]').attr('href') ||
    $3('a[rel=nofollow][href*=".apk"]').attr('href');

  if (!finalHref) {
    throw new Error('Final APK download link not found on APKMirror download page');
  }

  const finalUrl = finalHref.startsWith('http')
    ? finalHref
    : `https://www.apkmirror.com${finalHref}`;

  console.error(`[apkmirror-scraper] Resolved (curl): ${finalUrl}`);
  return finalUrl;
}

async function resolveApkmirrorUrlViaPlaywright(apkmirrorPath, version, priorities, opts = {}) {
  console.error(`[apkmirror-scraper] Using Playwright fallback for ${apkmirrorPath} v${version}`);

  const { browser, page } = await openApkmirror(chromium);

  try {
    const page1Url = await resolveApkmirrorReleaseSlug(apkmirrorPath, version, {
      page,
      packageId: opts.packageId,
    });
    console.error(`[apkmirror-scraper] Page 1 (PW): ${page1Url}`);
    await navigateApkmirror(page, page1Url);
    const $1 = htmlParser.load(await page.content());
    const variantHref = selectVariant($1, priorities);

    const page2Url = `https://www.apkmirror.com${variantHref}`;
    console.error(`[apkmirror-scraper] Page 2 (PW): ${page2Url}`);
    await navigateApkmirror(page, page2Url);
    const $2 = htmlParser.load(await page.content());
    const downloadButtonHref = $2('a.downloadButton[href]').attr('href');
    if (!downloadButtonHref) throw new Error('Download button not found on APKMirror variant page');

    const page3Url = `https://www.apkmirror.com${downloadButtonHref}`;
    console.error(`[apkmirror-scraper] Page 3 (PW): ${page3Url}`);
    await navigateApkmirror(page, page3Url);
    const $3 = htmlParser.load(await page.content());
    const finalHref =
      $3('#download-link[href]').attr('href') ||
      $3('a[rel=nofollow][href*="download.php"]').attr('href');
    if (!finalHref) throw new Error('Final APK download link not found on APKMirror download page');

    const finalUrl = finalHref.startsWith('http')
      ? finalHref
      : `https://www.apkmirror.com${finalHref}`;
    console.error(`[apkmirror-scraper] Resolved (PW): ${finalUrl}`);
    return finalUrl;
  } finally {
    await browser.close();
  }
}

async function resolveApkmirrorUrl(apkmirrorPath, version, opts = {}) {
  const config = loadConfig();
  const preferredArch = config.preferred_arch || 'arm64-v8a';
  const priorities = buildVariantPriorities(preferredArch);

  try {
    return await resolveApkmirrorUrlViaCurl(apkmirrorPath, version, priorities, opts);
  } catch (e) {
    if (e.message.includes('403')) {
      console.error('[apkmirror-scraper] curl blocked by Cloudflare, switching to Playwright');
      return resolveApkmirrorUrlViaPlaywright(apkmirrorPath, version, priorities, opts);
    }
    throw e;
  }
}

async function tryOtherApkpureVariants(packageId, version, outputDir, tried, opts, accept, remainingMs = Infinity) {
  const deadline = apkpureExact.createDeadline(Math.max(1, Math.min(opts.apkpureVariantsBudgetMs || TIMEOUTS.apkpureVariants, remainingMs)));
  let urls;
  try {
    urls = remainingMatchingVariants(await fetchApkpureVersionListing(packageId, opts.fetchImpl, deadline.signal), version, tried);
    urls = await rankApkpureVariants(urls, wantedArch(), deadline.signal, opts.fetchImpl);
  } catch (e) {
    console.error(`[apkpure-variants] Could not list other variants: ${e.message}`);
    return null;
  }
  const skipSizes = opts.skipSizes instanceof Set ? opts.skipSizes : new Set();
  if (skipSizes.size > 0) {
    urls = urls.filter((u) => {
      try {
        const c = new URL(u).searchParams.get('c') || '';
        const parts = c.split('|');
        if (parts.length < 3) return true;
        const inner = new URLSearchParams(Buffer.from(parts[2], 'base64').toString('utf8'));
        const size = Number(inner.get('s') || '0');
        if (size > 0 && skipSizes.has(size)) {
          console.error(`[apkpure-variants] Skipping duplicate-size variant (${size} bytes) already rejected by apkeep`);
          return false;
        }
      } catch { /* keep candidate if metadata cannot be parsed */ }
      return true;
    });
  }
  console.error(`[apkpure-variants] ${urls.length} other variant(s) of ${packageId}@${version} to try`);
  for (const url of urls) {
    if (deadline.expired()) break;
    try {
      const result = await downloadWithUrl(url, outputDir, packageId, version, {
        ...opts, signal: deadline.signal, timeoutMs: deadline.timeoutMs, expired: deadline.expired,
      });
      if (accept(result, 'apkeep', { url, deadline })) {
        if (deadline.expired()) {
          console.error('[apkpure-variants] Time limit reached while checking the file; discarding it');
          try { fs.rmSync(path.join(outputDir, `${packageId}_${version}.apk`), { force: true }); } catch { /* best-effort */ }
          return null;
        }
        return { url, result };
      }
    } catch (e) {
      console.error(`[apkpure-variants] ${e.message}`);
      try { fs.rmSync(path.join(outputDir, `${packageId}_${version}.apk`), { force: true }); } catch { /* best-effort */ }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 9. Main Download Orchestrator
// ---------------------------------------------------------------------------

async function download(packageId, version, outputDir, opts = {}) {
  const cacheDir = opts.cacheDir || process.env.URL_CACHE_DIR
    || path.join(require('node:os').homedir(), '.cache', 'auto-morphe-builder', 'urls');
  const fresh = opts.fresh !== undefined ? opts.fresh : /^(1|true)$/i.test(process.env.FRESH_DOWNLOAD || '');

  function remember(url, source) {
    try { saveCachedUrl(packageId, version, url, source, cacheDir); }
    catch (error) { console.error(`[url-cache] Could not persist URL: ${error.message}`); }
  }

  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  let config = {};
  try { config = loadConfig() || {}; } catch { /* default */ }
  const minSdk = opts.minSdk !== undefined ? opts.minSdk : minSdkLib.minSdkFromConfig(config, process.env.APK_BUILD_ID || packageId);
  const rejectedSdks = [];
  const rejectedUrls = new Set();
  const wasRejected = (url) => rejectedUrls.has(variantKey(url)) || rejectedUrls.has(`build:${buildCodeOf(url)}`);
  const startedAt = Date.now();
  const totalBudgetMs = opts.totalBudgetMs !== undefined ? opts.totalBudgetMs : TIMEOUTS.totalDownload;
  const remainingMs = () => Math.max(0, totalBudgetMs - (Date.now() - startedAt));

  function acceptMinSdk(result, source, { url, fromCache = false, deadline } = {}) {
    if (!minSdk) return true;
    const file = result && (result.path || result.filepath || result.file);
    if (!file) return true;
    let sdk = null;
    try {
      sdk = opts.readMinSdkImpl
        ? opts.readMinSdkImpl(file)
        : minSdkLib.readMinSdk(file, {
          isBundle: detectApkShape(file) === 'bundle',
          execFileSyncImpl: opts.execFileSyncImpl,
          deadline,
        });
    } catch (e) {
      console.error(`[min-sdk] ${source}: could not read the minimum Android (${e.message})`);
    }
    if (sdk == null) {
      console.error(`[min-sdk] ${source}: minimum Android unknown; keeping the file (the patcher will judge it)`);
      return true;
    }
    if (minSdkLib.checkMinSdk(sdk, minSdk).ok) return true;
    console.error(`[min-sdk] ${source}: build is for Android API ${sdk}+, the patches need API ${minSdk}+`);
    rejectedSdks.push(sdk);
    const rejectedUrl = url || result.url;
    if (rejectedUrl) {
      rejectedUrls.add(variantKey(rejectedUrl));
      const code = exactBuildOf(rejectedUrl);
      if (code) rejectedUrls.add(`build:${code}`);
    }
    try { fs.rmSync(file, { force: true }); } catch { /* best-effort */ }
    if (fromCache && url) removeCachedUrl(packageId, version, url, cacheDir);
    return false;
  }

  function finalError(lastError) {
    if (!rejectedSdks.length) return lastError;
    try { fs.rmSync(path.join(outputDir, `${packageId}_${version}.apk`), { force: true }); } catch { /* best-effort */ }
    return new Error(minSdkLib.wrongBuildMessage({
      appId: packageId,
      version,
      rejectedSdks,
      floor: minSdk,
      arch: config.preferred_arch || 'arm64-v8a',
    }));
  }

  function checkBudget(needMs = TIMEOUTS.minStepRemaining) {
    if (rejectedSdks.length && remainingMs() <= needMs) {
      console.error('[min-sdk] Time limit reached after rejecting older builds; stopping');
      throw finalError();
    }
  }

  // 1. Google Play (goopdl) first when enabled.
  try {
    const played = await downloadWithGoopdl(packageId, version, outputDir, { resolveVersionCode: resolveGooglePlayVersionCode, ...opts });
    if (acceptMinSdk(played, 'goopdl')) return played;
  } catch (error) {
    console.error(`[goopdl] ${error.message}; trying existing sources`);
  }

  // 2. Exact build listed by patch metadata.
  const exactArch = config.preferred_arch || 'arm64-v8a';
  const exactCodes = apkpureExact.patchListCodes(packageId, version, exactArch);
  checkBudget();
  if (exactCodes.length) {
    const exact = await apkpureExact.downloadExactBuild({
      appId: packageId,
      version,
      codes: exactCodes,
      partialPath: path.join(outputDir, `${packageId}_${version}.apk`),
      budgetMs: opts.apkpureExactBudgetMs,
      execFileSyncImpl: opts.execFileSyncImpl,
      isBundle: (file, timeoutMs) => detectApkShape(file, { timeoutMs }) === 'bundle',
      download: (url, extra) => downloadWithUrl(url, outputDir, packageId, version, { ...opts, ...extra }),
      verify: (result, deadline) => {
        if (!acceptMinSdk(result, 'apkpure-exact', { deadline })) throw new Error('built for an older Android than the patches support');
      },
    });
    if (exact) {
      remember(exact.url, 'apkpure-exact');
      return { ...exact.result, source: 'apkpure-exact' };
    }
  }

  // 3. URL cache.
  checkBudget();
  const cachedUrl = fresh ? null : getCachedUrl(packageId, version, cacheDir);
  if (cachedUrl && !wasRejected(cachedUrl.url)) {
    console.error(`[download] Trying cache for ${packageId} v${version}`);
    try {
      const isValid = await verifyUrl(cachedUrl.url);
      if (isValid) {
        const result = await downloadWithUrl(cachedUrl.url, outputDir, packageId, version, opts);
        if (acceptMinSdk(result, 'url-cache', { url: cachedUrl.url, fromCache: true })) {
          remember(cachedUrl.url, cachedUrl.source);
          return result;
        }
      }
    } catch (e) {
      console.error(`[download] Cache URL invalid: ${e.message}`);
      if (e.code === ABI_MISMATCH) {
        rejectedUrls.add(variantKey(cachedUrl.url));
        removeCachedUrl(packageId, version, cachedUrl.url, cacheDir);
      }
    }
  }

  // 4. Existing URL in config.json / patches.json.
  checkBudget();
  const existingUrl = fresh ? null : loadExistingUrl(process.env.APK_BUILD_ID || packageId, version);
  if (existingUrl && !wasRejected(existingUrl)) {
    console.error(`[download] Trying patches.json URL for ${packageId} v${version}`);
    try {
      const isValid = await verifyUrl(existingUrl);
      if (isValid) {
        const result = await downloadWithUrl(existingUrl, outputDir, packageId, version, opts);
        if (acceptMinSdk(result, 'patches.json', { url: existingUrl })) {
          remember(existingUrl, 'patches.json');
          return result;
        }
      }
    } catch (e) {
      console.error(`[download] patches.json URL invalid: ${e.message}`);
      if (e.code === ABI_MISMATCH) rejectedUrls.add(variantKey(existingUrl));
    }
  }

  // 5. Parallel resolution across configured sources.
  checkBudget();
  console.error(`[download] Starting parallel resolution for ${packageId} v${version}`);
  let triedApkpureVariants = false;
  try {
    const resolved = await parallelResolveSources(packageId, version, opts);
    if (!wasRejected(resolved.url)) {
      let result = null;
      try {
        const dlBudget = Math.max(10_000, Math.min(TIMEOUTS.sourceAttempt, remainingMs()));
        result = await withSourceTimeout(
          downloadWithUrl(resolved.url, outputDir, packageId, version, opts),
          dlBudget,
          resolved.source,
        );
      } catch (e) {
        if (e.code !== ABI_MISMATCH || resolved.source !== 'apkeep') throw e;
        console.error(`[download] ${e.message}`);
        rejectedUrls.add(variantKey(resolved.url));
      }
      if (result && acceptMinSdk(result, resolved.source, { url: resolved.url })) {
        remember(resolved.url, resolved.source);
        return result;
      }
    } else {
      console.error(`[download] ${resolved.source} gave a URL that was already rejected; not downloading it again`);
    }
    if (resolved.source === 'apkeep') {
      triedApkpureVariants = true;
      const other = await tryOtherApkpureVariants(packageId, version, outputDir, [...rejectedUrls], opts, acceptMinSdk, remainingMs());
      if (other) {
        remember(other.url, 'apkeep');
        return other.result;
      }
    }
  } catch (e) {
    console.error(`[download] Parallel resolution failed: ${e.message}`);
  }

  // 6. Sequential fallback: APKMirror -> APKPure -> Uptodown -> APKCombo
  //    (rotated per packageId when source sharding is enabled).
  const shardingOn = opts.sourceSharding !== undefined
    ? Boolean(opts.sourceSharding)
    : isSourceShardingEnabled();
  const seqOrder = getShardedOrder(packageId, DEFAULT_SHARD_ORDER, shardingOn);
  const rawSkipSources = parseSkipSources(packageId, opts);
  const activeCount = seqOrder.filter((k) => !rawSkipSources.has(k)).length;
  const seqSkipSources = activeCount > 0 ? rawSkipSources : new Set();
  console.error(`[download] Falling back to sequential resolution (${seqOrder.join(' -> ')})`);

  let lastError;

  for (const sourceKey of seqOrder) {
    checkBudget();

    if (seqSkipSources.has(sourceKey)) {
      console.error(`[${sourceKey}] Skipped: marked absent by pre-download`);
      continue;
    }

    const attemptBudget = () => Math.max(10_000, Math.min(TIMEOUTS.sourceAttempt, remainingMs()));

    if (sourceKey === 'apkmirror') {
      if (hasApkmirrorApiCreds()) {
        try {
          const result = await withSourceTimeout(
            downloadWithApkmirrorApi(packageId, version, outputDir),
            attemptBudget(),
            'apkmirror-api',
          );
          if (acceptMinSdk(result, 'apkmirror-api')) {
            remember(result.url, 'apkmirror-api');
            return result;
          }
        } catch (e) {
          console.error(`[apkmirror-api] Failed: ${e.message}`);
        }
      } else {
        console.error('[apkmirror-api] Skipped: APKMIRROR_API_USER/PASS not set');
      }

      checkBudget();
      console.error('[apkmirror] Starting APKMirror Playwright fallback...');
      try {
        const result = await withSourceTimeout(
          downloadWithApkmirror(packageId, version, outputDir),
          attemptBudget(),
          'apkmirror',
        );
        if (acceptMinSdk(result, 'apkmirror')) {
          remember(result.url, 'apkmirror');
          return result;
        }
      } catch (e) {
        console.error(`[apkmirror] Failed: ${e.message}`);
        lastError = e;
      }
    } else if (sourceKey === 'apkeep') {
      if (triedApkpureVariants) {
        console.error('[apkeep] Skipped: APKPure\'s variants were already tried');
        continue;
      }
      console.error(`[apkeep] Attempting download for ${packageId} v${version}`);
      try {
        const result = await withSourceTimeout(
          downloadWithApkeep(packageId, version, outputDir, opts),
          attemptBudget(),
          'apkeep',
        );
        const url = result.url || `apkeep:${packageId}@${version}`;
        if (acceptMinSdk(result, 'apkeep')) {
          remember(url, 'apkeep');
          return result;
        }
      } catch (e) {
        console.error(`[apkeep] Failed: ${e.message}`);
        lastError = e;
        if (e.code === ABI_MISMATCH && !triedApkpureVariants) {
          triedApkpureVariants = true;
          const skipSizes = e.fileSize > 0 ? new Set([e.fileSize]) : new Set();
          const other = await tryOtherApkpureVariants(
            packageId,
            version,
            outputDir,
            [...rejectedUrls],
            { ...opts, skipSizes },
            acceptMinSdk,
            remainingMs(),
          );
          if (other) {
            remember(other.url, 'apkeep');
            return other.result;
          }
        }
      }
    } else if (sourceKey === 'uptodown') {
      console.error(`[uptodown] Attempting fallback download for ${packageId} v${version}`);
      try {
        const result = await withSourceTimeout(
          (async () => {
            const { url: uptodownUrl } = await resolveUptodownUrl(packageId, version);
            const dl = await downloadWithUrl(uptodownUrl, outputDir, packageId, version, opts);
            return { uptodownUrl, dl };
          })(),
          attemptBudget(),
          'uptodown',
        );
        if (acceptMinSdk(result.dl, 'uptodown', { url: result.uptodownUrl })) {
          remember(result.uptodownUrl, 'uptodown');
          return { ...result.dl, source: 'uptodown', url: result.uptodownUrl };
        }
      } catch (e) {
        console.error(`[uptodown] Failed: ${e.message}`);
        lastError = e;
      }
    } else if (sourceKey === 'apkcombo') {
      console.error(`[apkcombo] Attempting fallback download for ${packageId} v${version}`);
      try {
        const result = await withSourceTimeout(
          (async () => {
            const { url: apkcomboUrl } = await resolveApkcomboUrl(packageId, version);
            const dl = await downloadWithUrl(apkcomboUrl, outputDir, packageId, version, opts);
            return { apkcomboUrl, dl };
          })(),
          attemptBudget(),
          'apkcombo',
        );
        if (acceptMinSdk(result.dl, 'apkcombo', { url: result.apkcomboUrl })) {
          remember(result.apkcomboUrl, 'apkcombo');
          return { ...result.dl, source: 'apkcombo', url: result.apkcomboUrl };
        }
      } catch (e) {
        console.error(`[apkcombo] Failed: ${e.message}`);
        lastError = e;
      }
    } else if (sourceKey === 'apkcube') {
      console.error(`[apkcube] Attempting fallback download for ${packageId} v${version}`);
      try {
        const result = await withSourceTimeout(
          (async () => {
            const { url: apkcubeUrl } = await resolveApkcubeUrl(packageId, version);
            const dl = await downloadWithUrl(apkcubeUrl, outputDir, packageId, version, opts);
            return { apkcubeUrl, dl };
          })(),
          attemptBudget(),
          'apkcube',
        );
        if (acceptMinSdk(result.dl, 'apkcube', { url: result.apkcubeUrl })) {
          remember(result.apkcubeUrl, 'apkcube');
          return { ...result.dl, source: 'apkcube', url: result.apkcubeUrl };
        }
      } catch (e) {
        console.error(`[apkcube] Failed: ${e.message}`);
        lastError = e;
      }
    }
  }

  throw finalError(lastError || new Error(`No source produced a usable ${packageId} ${version}`));
}

// ---------------------------------------------------------------------------
// 10. CLI Entrypoint
// ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs();
  if (args.error) {
    console.error(args.error);
    if (args.example) {
      console.error(args.example);
    }
    process.exit(2);
  }

  const { packageId: buildId, version, outputDir } = args;
  const packageId = loadConfig().patch_repos?.[buildId]?.source_package || buildId;
  if (packageId !== buildId) process.env.APK_BUILD_ID = buildId;

  console.error(`Starting unified download for ${packageId} v${version}`);
  console.error(`Output directory: ${outputDir}`);

  try {
    const result = await download(packageId, version, outputDir);
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  } catch (e) {
    const errorResult = { success: false, error: e.message };
    console.error(`Download failed: ${e.message}`);
    console.log(JSON.stringify(errorResult));
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  buildReleasePageUrl,
  buildVariantPriorities,
  apkmirrorReleaseTailCandidates,
  selectVariant,
  collectCookies,
  resolveApkmirrorReleaseSlug,
  resolveApkmirrorReleaseSlugViaChromium,
  resolveGooglePlayVersionCode,
  resolveGooglePlayVersionCodeViaApkpure,
  fetchApkpureVersionListing,
  getApkmirrorPath,
  getApkpureUrl,
  parseApkmirrorSearchPath,
  discoverApkmirrorPath,
  resolveApkmirrorApi,
  resolveApkmirror,
  resolveApkmirrorUrl,
  resolveApkeep,
  resolveApkeepVariant,
  tryOtherApkpureVariants,
  cleanupOldUrls,
  parallelResolveSources,
  download,
  runCommand,
  verifyUrl,
  downloadWithUrl,
  downloadWithApkeep,
  downloadViaPlaywright,
  isSourceShardingEnabled,
  getShardedOrder,
  parseSkipSources,
  withSourceTimeout,
  TIMEOUTS,
  SOURCE_PRIORITY,
  DEFAULT_SHARD_ORDER,
};
