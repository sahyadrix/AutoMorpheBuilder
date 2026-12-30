#!/usr/bin/env node
'use strict';

/**
 * fetch-app-icons.js — resolves app icons for custom Obtainium capsule SVG pills.
 *
 * Resolution priority (recommended order):
 *   1. Repo cache (`assets/icons/<name>.{png,webp,jpg,jpeg,svg}`)
 *      — supports manual overrides and keeps CI fast/deterministic.
 *   2. Google Play Store auto-fetch (`entry.source_package || packageId`)
 *      — uses the original stock package ID before patching so cloned/renamed
 *        apps still fetch their real official icon.
 *   3. Simple Icons vector fallback (handled offline by badge generator).
 *   4. Clean `android` vector fallback (guaranteed safe; never breaks CI).
 */

const fs = require('node:fs');
const path = require('node:path');

const CACHE_EXTS = Object.freeze(['.png', '.webp', '.jpg', '.jpeg', '.svg']);
const MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
});
const EXT_BY_MIME = Object.freeze({
  'image/png': '.png',
  'image/webp': '.webp',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/svg+xml': '.svg',
});

const MAX_ICON_BYTES = 250 * 1024;
const DEFAULT_TIMEOUT_MS = 12_000;
const PLAY_STORE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

/** Return the original stock Play Store package ID before patching/cloning. */
function originalPackageFor(packageId, entry = {}) {
  if (typeof entry.source_package === 'string' && entry.source_package.trim().length > 0) {
    return entry.source_package.trim();
  }
  return packageId;
}

/** Validate a short slug used as an icon/badge filename segment. */
function assertSafeSlug(slug) {
  if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/i.test(slug)) {
    throw new Error(`Unsafe icon slug: ${String(slug)}`);
  }
  return slug;
}

/** Look up an already-cached icon file in `iconsDir` for `slug`. */
function findCachedIcon(iconsDir, slug) {
  assertSafeSlug(slug);
  for (const ext of CACHE_EXTS) {
    const filePath = path.join(iconsDir, `${slug}${ext}`);
    let fd;
    try {
      // Open once and inspect via fstatSync to avoid existsSync/statSync races.
      fd = fs.openSync(filePath, 'r');
      const stat = fs.fstatSync(fd);
      if (stat.isFile() && stat.size > 0 && stat.size <= MAX_ICON_BYTES) {
        return {
          path: filePath,
          ext,
          mimeType: MIME_BY_EXT[ext],
          buffer: fs.readFileSync(fd),
        };
      }
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) continue;
      throw err;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  return null;
}

/**
 * Extract the Play Store app icon URL from the listing HTML `og:image` meta tag.
 * Requests a crisp 96x96 PNG/raster icon (`=s96`) rather than a giant 512px file.
 */
function extractPlayStoreIconUrl(html) {
  if (typeof html !== 'string' || html.length === 0) return null;
  const match =
    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
  if (!match) return null;
  const raw = match[1].replaceAll('&amp;', '&').trim();
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (!/(^|\.)googleusercontent\.com$/i.test(parsed.hostname)) return null;
  const base = `${parsed.origin}${parsed.pathname.split('=')[0]}`;
  return `${base}=s96`;
}

/** Remove any older cached icon extensions for `slug` before writing a new one. */
function removeOtherCachedExtensions(iconsDir, slug, keepExt) {
  for (const ext of CACHE_EXTS) {
    if (ext === keepExt) continue;
    const oldPath = path.join(iconsDir, `${slug}${ext}`);
    if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
  }
}

/**
 * Fetch the official icon from Google Play for `originalPackageId`.
 * Returns `{ buffer, mimeType, ext, url }` on success, or `null` on failure.
 */
async function fetchPlayStoreIcon(originalPackageId, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  if (typeof fetchImpl !== 'function') return null;

  const listingUrl = `https://play.google.com/store/apps/details?id=${encodeURIComponent(originalPackageId)}&hl=en&gl=US`;
  const headers = { 'User-Agent': PLAY_STORE_UA, 'Accept-Language': 'en-US,en;q=0.9' };

  try {
    const pageRes = await fetchImpl(listingUrl, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!pageRes.ok) return null;
    const html = await pageRes.text();
    const iconUrl = extractPlayStoreIconUrl(html);
    if (!iconUrl) return null;

    const imgRes = await fetchImpl(iconUrl, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!imgRes.ok) return null;
    const rawMime = (imgRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const ext = EXT_BY_MIME[rawMime];
    if (!ext) return null;
    const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    const buffer = Buffer.from(await imgRes.arrayBuffer());
    if (buffer.length === 0 || buffer.length > MAX_ICON_BYTES) return null;

    return { buffer, mimeType, ext, url: iconUrl };
  } catch {
    return null;
  }
}

/**
 * Resolve icons for all configured apps.
 * When `fetchMissing` is false (default / `--check`), stays 100% offline and reads only cache.
 * When `fetchMissing` is true, fetches uncached apps from Google Play (or all apps if `refresh`).
 * Returns a Map keyed by `entry.name` -> `{ source, mimeType, buffer, path? }`.
 */
async function ensureAppIcons(config, iconsDir, options = {}) {
  const fetchMissing = Boolean(options.fetchMissing);
  const refresh = Boolean(options.refresh);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const log = options.log || (() => {});
  const resolved = new Map();

  for (const [packageId, entry] of Object.entries(config.patch_repos || {})) {
    const slug = assertSafeSlug(entry.name);

    // 1. Repo cache first (allows custom overrides and fast deterministic CI).
    if (!refresh) {
      const cached = findCachedIcon(iconsDir, slug);
      if (cached) {
        resolved.set(slug, { source: 'cache', ...cached });
        continue;
      }
    }

    // 2. Google Play auto-fetch using original stock package ID before patching.
    if (fetchMissing || refresh) {
      const origPkg = originalPackageFor(packageId, entry);
      const fetched = await fetchPlayStoreIcon(origPkg, { fetchImpl });
      if (fetched) {
        fs.mkdirSync(iconsDir, { recursive: true });
        removeOtherCachedExtensions(iconsDir, slug, fetched.ext);
        const dest = path.join(iconsDir, `${slug}${fetched.ext}`);
        fs.writeFileSync(dest, fetched.buffer);
        resolved.set(slug, { source: 'playstore', path: dest, ...fetched });
        log(`Fetched icon for ${slug} from Google Play (${origPkg}).`);
        continue;
      }
      log(`Could not fetch icon for ${slug} (${origPkg}); falling back to cache/Simple Icons/android.`);
      // If refresh failed, keep existing cache if present.
      const existing = findCachedIcon(iconsDir, slug);
      if (existing) {
        resolved.set(slug, { source: 'cache', ...existing });
      }
    }
  }

  return resolved;
}

module.exports = {
  CACHE_EXTS,
  MIME_BY_EXT,
  EXT_BY_MIME,
  MAX_ICON_BYTES,
  originalPackageFor,
  assertSafeSlug,
  findCachedIcon,
  extractPlayStoreIconUrl,
  fetchPlayStoreIcon,
  ensureAppIcons,
};
