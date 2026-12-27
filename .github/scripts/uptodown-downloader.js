'use strict';

const htmlParser = require('../../src/download/html');
const { loadConfig } = require('../../src/download/config');
const {
  HttpSession,
  isChallenge,
  fetchFromSolverHtml,
  getImpersonateTargets,
} = require('./cf_get');

function getUptodownUrl(packageId) {
  const config = loadConfig();
  const buildId = process.env.APK_BUILD_ID || packageId;
  return config.patch_repos?.[buildId]?.uptodown_url || null;
}

async function fetchHtml(url) {
  const ua = getImpersonateTargets()[0]?.userAgent
    || 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(25_000),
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
    // Fall through to cf-solver on challenge/network error
    console.error(`[uptodown] Direct fetch failed (${err.message}); trying cf-solver...`);
  }

  const { html } = await fetchFromSolverHtml(url);
  if (!html) {
    throw new Error(`Failed to fetch ${url} (both direct and cf-solver failed)`);
  }
  return html;
}

async function resolveUptodownUrl(packageId, version) {
  const baseUrl = getUptodownUrl(packageId);
  if (!baseUrl) {
    throw new Error(`No uptodown_url configured for ${packageId}`);
  }

  const versionsUrl = `${baseUrl.replace(/\/+$/, '')}/versions`;
  console.error(`[uptodown] Checking versions: ${versionsUrl}`);
  const versionsHtml = await fetchHtml(versionsUrl);
  const $v = htmlParser.load(versionsHtml);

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

  console.error(`[uptodown] Version page: ${versionPageUrl}`);
  const pageHtml = await fetchHtml(versionPageUrl);
  const $p = htmlParser.load(pageHtml);

  const dataUrl = $p('#detail-download-button').attr('data-url')
    || $p('button[data-url]').first().attr('data-url');
  if (!dataUrl) {
    throw new Error(`Download token/URL not found on Uptodown page ${versionPageUrl}`);
  }

  const finalUrl = dataUrl.startsWith('http')
    ? dataUrl
    : `https://dw.uptodown.net/dwn/${dataUrl}`;
  console.error(`[uptodown] Resolved URL: ${finalUrl}`);
  return { url: finalUrl, source: 'uptodown' };
}

module.exports = { getUptodownUrl, resolveUptodownUrl };
