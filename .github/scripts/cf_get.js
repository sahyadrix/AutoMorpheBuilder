#!/usr/bin/env node
'use strict';

/**
 * cf_get.js — Cloudflare-aware HTTP client and file downloader.
 *
 * Supports two CLI modes:
 *   1. Fetch HTML:    node cf_get.js <url> [cookieFile]
 *   2. Download file: node cf_get.js download <url> <destPath> [referer] [cookieFile]
 *
 * Rotates through browser-like User-Agent profiles, persists Netscape-format
 * cookies across runs, and falls back to an external CF solver service
 * (CF_SOLVER_URL, default http://localhost:8000) when challenged.
 */

const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Substrings that indicate a Cloudflare or anti-bot challenge page. */
const CHALLENGE_PHRASES = [
  'just a moment...',
  'attention required!',
  'please wait... | cloudflare',
  'verify you are human',
  'turnstile',
  'challenges.cloudflare.com',
];

/** Browser User-Agent profiles rotated on each fetch/download attempt. */
const IMPERSONATE_TARGETS = [
  {
    name: 'chrome',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  },
  {
    name: 'safari',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  },
  {
    name: 'edge',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  },
];

// ---------------------------------------------------------------------------
// Cookie Storage & HTTP Session
// ---------------------------------------------------------------------------

/** Lightweight in-memory cookie jar with Netscape-compatible fields. */
class CookieJar {
  constructor() {
    this.cookies = [];
  }

  /** Insert or overwrite a cookie keyed by (name, domain, path). */
  set(name, value, { domain = '', cookiePath = '/', secure = false, expires = 0 } = {}) {
    if (!name) return;
    const entry = {
      name: String(name),
      value: String(value),
      domain: String(domain || ''),
      path: String(cookiePath || '/'),
      secure: Boolean(secure),
      expires: Number(expires || 0),
    };
    const idx = this.cookies.findIndex(
      (c) => c.name === entry.name && c.domain === entry.domain && c.path === entry.path
    );
    if (idx >= 0) {
      this.cookies[idx] = entry;
    } else {
      this.cookies.push(entry);
    }
  }

  /** Serialize non-expired cookies matching the target URL's host and path. */
  toHeaderString(targetUrl) {
    let hostname = '';
    let pathname = '/';
    try {
      const u = new URL(targetUrl);
      hostname = u.hostname.toLowerCase();
      pathname = u.pathname || '/';
    } catch {
      // Ignore invalid URL and fall back to matching all stored cookies.
    }

    const nowSec = Math.floor(Date.now() / 1000);
    return this.cookies
      .filter((c) => {
        if (c.expires > 0 && c.expires < nowSec) return false;
        if (!hostname || !c.domain) return true;
        const dom = c.domain.replace(/^\./, '').toLowerCase();
        const pathOk = pathname.startsWith(c.path || '/');
        return pathOk && (hostname === dom || hostname.endsWith(`.${dom}`));
      })
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
  }

  /** Serialize every cookie in the jar regardless of host/expiry. */
  toAllHeaderString() {
    return this.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  }
}

/** Minimal fetch wrapper that manages headers, timeouts, and Set-Cookie parsing. */
class HttpSession {
  constructor(userAgent = '') {
    this.jar = new CookieJar();
    this.headers = {};
    if (userAgent) {
      this.headers['User-Agent'] = userAgent;
    }
  }

  /** Perform a GET request with automatic Cookie injection and Set-Cookie capture. */
  async get(url, { headers = {}, timeoutMs = 15000, redirect = 'follow' } = {}) {
    const mergedHeaders = { ...this.headers, ...headers };
    const cookieHeader = this.jar.toHeaderString(url);
    if (cookieHeader && !mergedHeaders.Cookie && !mergedHeaders.cookie) {
      mergedHeaders.Cookie = cookieHeader;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: mergedHeaders,
        redirect,
        signal: controller.signal,
      });

      const setCookies =
        typeof res.headers.getSetCookie === 'function'
          ? res.headers.getSetCookie()
          : [];

      for (const raw of setCookies) {
        const parts = raw.split(';').map((s) => s.trim());
        const [nv, ...attrs] = parts;
        const eqIdx = nv.indexOf('=');
        if (eqIdx > 0) {
          const name = nv.slice(0, eqIdx);
          const value = nv.slice(eqIdx + 1);
          let domain = '';
          let cookiePath = '/';
          for (const attr of attrs) {
            const lower = attr.toLowerCase();
            if (lower.startsWith('domain=')) {
              domain = attr.slice('domain='.length);
            } else if (lower.startsWith('path=')) {
              cookiePath = attr.slice('path='.length) || '/';
            }
          }
          // Default to the response URL's hostname if the cookie omits Domain.
          if (!domain) {
            try {
              domain = new URL(res.url || url).hostname;
            } catch {
              domain = '';
            }
          }
          this.jar.set(name, value, { domain, cookiePath });
        }
      }

      return res;
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---------------------------------------------------------------------------
// Challenge Detection & Helpers
// ---------------------------------------------------------------------------

/** Return true if status, headers, or body look like a Cloudflare challenge. */
function isChallenge(statusCode, text = '', headers = null) {
  if (statusCode === 403 || statusCode === 503) {
    return true;
  }
  if (headers && typeof headers.get === 'function' && headers.get('cf-mitigated')) {
    return true;
  }
  const lower = String(text || '').toLowerCase();
  return CHALLENGE_PHRASES.some((phrase) => lower.includes(phrase));
}

/** Return the list of User-Agent profiles to try (capped at 8). */
function getImpersonateTargets() {
  return IMPERSONATE_TARGETS.slice(0, 8);
}

/** Return the resolved response URL, or `fallback` if unavailable. */
function effectiveUrl(resp, fallback) {
  try {
    const u = String(resp?.url || '');
    return u || fallback;
  } catch {
    return fallback;
  }
}

/** Detect when a file download actually returned an HTML/XML interstitial page. */
function htmlInterstitial(headBuf, headers) {
  let ct;
  try {
    ct = String(headers?.get('content-type') || '').toLowerCase();
  } catch {
    ct = '';
  }
  if (ct.includes('text/html') || ct.includes('application/xml')) {
    return true;
  }
  const buf = Buffer.isBuffer(headBuf) ? headBuf : Buffer.from(headBuf || '');
  const probe = buf.subarray(0, 64).toString('utf8').trimStart();
  return probe.startsWith('<');
}

/** Return the base URL of the external CF solver service (no trailing slash). */
function getSolverBaseUrl() {
  return (process.env.CF_SOLVER_URL || 'http://localhost:8000').replace(/\/+$/, '');
}

// ---------------------------------------------------------------------------
// Cookie Persistence
// ---------------------------------------------------------------------------

/** Load Netscape-format cookies (and optional cf_ua.txt) into `session`. */
function loadCookies(session, cookieFile) {
  if (!cookieFile || !fs.existsSync(cookieFile)) {
    return;
  }
  try {
    const content = fs.readFileSync(cookieFile, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const parts = trimmed.split('\t');
      if (parts.length >= 7) {
        session.jar.set(parts[5], parts[6], {
          domain: parts[0],
          cookiePath: parts[2],
          secure: parts[3].toUpperCase() === 'TRUE',
          expires: Number(parts[4] || 0),
        });
      }
    }
  } catch {
    // Ignore unreadable cookie file and proceed with an empty jar.
  }

  // Reuse the User-Agent paired with solved cookies if present.
  const tempDir = path.dirname(path.resolve(cookieFile));
  const uaPath = path.join(tempDir, 'cf_ua.txt');
  if (fs.existsSync(uaPath)) {
    try {
      const ua = fs.readFileSync(uaPath, 'utf8').trim();
      if (ua) {
        session.headers['User-Agent'] = ua;
      }
    } catch {
      // Ignore unreadable UA file.
    }
  }
}

/** Persist cookies in Netscape format alongside optional cf_ua.txt and cf_cookies.txt. */
function saveCookies(session, cookieFile, userAgent = '') {
  if (!cookieFile) return;
  try {
    const tempDir = path.dirname(path.resolve(cookieFile));
    fs.mkdirSync(tempDir, { recursive: true });

    const lines = ['# Netscape HTTP Cookie File'];
    for (const c of session.jar.cookies) {
      const secureStr = c.secure ? 'TRUE' : 'FALSE';
      const expiresInt = Number.isFinite(c.expires) ? Math.trunc(c.expires) : 0;
      lines.push(
        `${c.domain}\tTRUE\t${c.path}\t${secureStr}\t${expiresInt}\t${c.name}\t${c.value}`
      );
    }
    fs.writeFileSync(cookieFile, `${lines.join('\n')}\n`, 'utf8');

    if (userAgent) {
      fs.writeFileSync(path.join(tempDir, 'cf_ua.txt'), userAgent, 'utf8');
    }

    const cookieHeader = session.jar.toAllHeaderString();
    if (cookieHeader) {
      fs.writeFileSync(path.join(tempDir, 'cf_cookies.txt'), cookieHeader, 'utf8');
    }
  } catch {
    // Ignore write failures; cookies are an optimization, not fatal.
  }
}

/** Record which fetch path succeeded (e.g. 'http_client' or 'solver_html <url>'). */
function writeSourceNote(cookieFile, note) {
  if (!cookieFile) return;
  try {
    const tempDir = path.dirname(path.resolve(cookieFile));
    fs.writeFileSync(path.join(tempDir, 'cf_source.txt'), note, 'utf8');
  } catch {
    // Ignore write failures.
  }
}

// ---------------------------------------------------------------------------
// External Solver Integration
// ---------------------------------------------------------------------------

/** Ask the CF solver `/cookies` endpoint for clearance cookies and User-Agent. */
async function solveChallenge(targetUrl, session) {
  const solverUrl = getSolverBaseUrl();
  try {
    const endpoint = new URL(`${solverUrl}/cookies`);
    endpoint.searchParams.set('url', targetUrl);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    let resp;
    try {
      resp = await fetch(endpoint.toString(), { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }

    if (resp.status === 200) {
      const data = await resp.json();
      const cookies = data?.cookies ?? {};
      const userAgent = String(data?.user_agent || '');

      // Fall back to the parent domain (e.g. .example.com) if solver omits domain.
      let parsedHost = '';
      try {
        parsedHost = new URL(targetUrl).hostname || '';
      } catch {
        parsedHost = '';
      }
      const hostParts = parsedHost.split('.');
      const defaultDomain =
        hostParts.length >= 2 ? `.${hostParts.slice(-2).join('.')}` : parsedHost;

      if (Array.isArray(cookies)) {
        for (const c of cookies) {
          if (c && typeof c === 'object' && 'name' in c && 'value' in c) {
            session.jar.set(c.name, c.value, {
              domain: c.domain || defaultDomain,
              cookiePath: c.path || '/',
            });
          }
        }
      } else if (cookies && typeof cookies === 'object') {
        for (const [k, v] of Object.entries(cookies)) {
          session.jar.set(k, v, { domain: defaultDomain });
        }
      }

      if (userAgent) {
        session.headers['User-Agent'] = userAgent;
      }
      return { solved: true, userAgent };
    }
  } catch (err) {
    process.stderr.write(
      `[cf_get] Solver error connecting to ${solverUrl}: ${err?.message || err}\n`
    );
  }
  return { solved: false, userAgent: '' };
}

/** Fetch fully rendered HTML from the CF solver `/html` endpoint. */
async function fetchFromSolverHtml(targetUrl) {
  const solverUrl = getSolverBaseUrl();
  let resp;
  try {
    const endpoint = new URL(`${solverUrl}/html`);
    endpoint.searchParams.set('url', targetUrl);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      resp = await fetch(endpoint.toString(), { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    process.stderr.write(
      `[cf_get] solver /html failed for ${targetUrl}: ${err?.message || err}\n`
    );
    return { html: null, finalUrl: '' };
  }

  const text = await resp.text();
  if (resp.status === 200 && text && !isChallenge(resp.status, text, resp.headers)) {
    const finalUrl = String(resp.headers.get('x-cf-bypasser-final-url') || targetUrl);
    return { html: text, finalUrl };
  }

  process.stderr.write(
    `[cf_get] solver /html gave no usable page for ${targetUrl} ` +
      `(status ${resp.status}, ${text.length} chars)\n`
  );
  return { html: null, finalUrl: '' };
}

// ---------------------------------------------------------------------------
// File Download & CLI Entrypoint
// ---------------------------------------------------------------------------

/** Stream a binary file to `destPath`, rotating targets and solving challenges. */
async function downloadFile(url, destPath, referer = '', cookieFile = '') {
  fs.mkdirSync(path.dirname(path.resolve(destPath)), { recursive: true });
  const tempDest = `${destPath}.part`;
  const targets = getImpersonateTargets();

  for (const imp of targets) {
    try {
      const s = new HttpSession(imp.userAgent);
      loadCookies(s, cookieFile);

      const headers = {};
      if (referer) {
        headers.Referer = referer;
      }

      let resp = await s.get(url, {
        headers,
        timeoutMs: 300000,
        redirect: 'follow',
      });

      if (isChallenge(resp.status, '', resp.headers)) {
        // Retry once without Referer before calling the solver.
        if (referer) {
          const respNoRef = await s.get(url, {
            timeoutMs: 300000,
            redirect: 'follow',
          });
          if (!isChallenge(respNoRef.status, '', respNoRef.headers)) {
            resp = respNoRef;
          }
        }

        if (isChallenge(resp.status, '', resp.headers)) {
          let { solved, userAgent } = await solveChallenge(
            effectiveUrl(resp, url),
            s
          );
          if (!solved && referer) {
            ({ solved, userAgent } = await solveChallenge(referer, s));
          }
          if (solved) {
            saveCookies(s, cookieFile, userAgent);
            resp = await s.get(url, {
              timeoutMs: 300000,
              redirect: 'follow',
            });
          }
        }
      }

      if (resp.status === 200 && resp.body) {
        let rejected = false;
        let probing = true;

        const nodeStream = Readable.fromWeb(resp.body);
        const outStream = fs.createWriteStream(tempDest);

        // Abort early if the first chunk is an HTML/XML challenge page.
        nodeStream.on('data', (chunk) => {
          if (probing) {
            probing = false;
            if (htmlInterstitial(chunk, resp.headers)) {
              rejected = true;
              nodeStream.destroy();
              outStream.destroy();
            }
          }
        });

        try {
          await pipeline(nodeStream, outStream);
        } catch (pipeErr) {
          if (!rejected) {
            throw pipeErr;
          }
        }

        const exists = fs.existsSync(tempDest);
        const size = exists ? fs.statSync(tempDest).size : 0;
        if (rejected || !exists || size === 0) {
          if (exists) {
            try {
              fs.unlinkSync(tempDest);
            } catch {
              // Ignore cleanup error.
            }
          }
          continue;
        }

        if (fs.existsSync(destPath)) {
          fs.unlinkSync(destPath);
        }
        fs.renameSync(tempDest, destPath);
        saveCookies(s, cookieFile);
        return true;
      }
    } catch (err) {
      process.stderr.write(
        `[cf_get] Download error with target ${imp.name}: ${err?.message || err}\n`
      );
      if (fs.existsSync(tempDest)) {
        try {
          fs.unlinkSync(tempDest);
        } catch {
          // Ignore cleanup error.
        }
      }
    }
  }

  return false;
}

/** CLI dispatcher for HTML fetch and binary download modes. */
async function main() {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    process.exit(2);
  }

  // Subcommand: download <url> <dest> [referer] [cookieFile]
  if (args[0] === 'download') {
    if (args.length < 3) {
      process.exit(2);
    }
    const dlUrl = args[1];
    const dest = args[2];
    const referer = args[3] || '';
    const cookieFile = args[4] || '';
    const success = await downloadFile(dlUrl, dest, referer, cookieFile);
    process.exit(success ? 0 : 1);
  }

  // Default mode: fetch HTML <url> [cookieFile]
  const url = args[0];
  const cookieFile = args[1] || '';
  const targets = getImpersonateTargets();

  for (const imp of targets) {
    try {
      const s = new HttpSession(imp.userAgent);
      loadCookies(s, cookieFile);

      let resp = await s.get(url, { timeoutMs: 15000, redirect: 'follow' });
      let text = await resp.text();

      if (isChallenge(resp.status, text, resp.headers)) {
        const { solved, userAgent } = await solveChallenge(
          effectiveUrl(resp, url),
          s
        );
        if (solved) {
          saveCookies(s, cookieFile, userAgent);
          resp = await s.get(url, { timeoutMs: 15000, redirect: 'follow' });
          text = await resp.text();
          if (!isChallenge(resp.status, text, resp.headers) && resp.status === 200) {
            writeSourceNote(cookieFile, 'http_client');
            process.stdout.write(text);
            process.exit(0);
          }
        }

        const { html: solverHtml, finalUrl: solverFinal } =
          await fetchFromSolverHtml(effectiveUrl(resp, url));
        if (solverHtml) {
          writeSourceNote(cookieFile, `solver_html ${solverFinal}`);
          process.stdout.write(solverHtml);
          process.exit(0);
        }

        continue;
      }

      if (resp.status === 200 && text) {
        saveCookies(s, cookieFile);
        writeSourceNote(cookieFile, 'http_client');
        process.stdout.write(text);
        process.exit(0);
      }
    } catch {
      // Try next User-Agent target.
    }
  }

  // Final fallback: ask the solver directly if all targets failed.
  const { html: solverHtml, finalUrl: solverFinal } = await fetchFromSolverHtml(
    url
  );
  if (solverHtml) {
    writeSourceNote(cookieFile, `solver_html ${solverFinal}`);
    process.stdout.write(solverHtml);
    process.exit(0);
  }

  process.exit(1);
}

if (require.main === module) {
  main();
}

module.exports = {
  CHALLENGE_PHRASES,
  IMPERSONATE_TARGETS,
  CookieJar,
  HttpSession,
  isChallenge,
  getImpersonateTargets,
  loadCookies,
  saveCookies,
  effectiveUrl,
  htmlInterstitial,
  getSolverBaseUrl,
  solveChallenge,
  writeSourceNote,
  fetchFromSolverHtml,
  downloadFile,
};
```[cite: 9]

---

### 2. `.github/scripts/uptodown-downloader.js`

```javascript
'use strict';

/**
 * uptodown-downloader.js — Resolve direct APK download URLs from Uptodown.
 *
 * Uses each app's `uptodown_url` from config.json, fetches the `/versions`
 * page (falling back to the CF solver if challenged), finds the matching
 * version entry, and extracts the download token from the version page.
 */

const htmlParser = require('../../src/download/html');
const { loadConfig } = require('../../src/download/config');
const {
  isChallenge,
  fetchFromSolverHtml,
  getImpersonateTargets,
} = require('./cf_get');

/** Look up the configured Uptodown base URL for `packageId` (or `APK_BUILD_ID`). */
function getUptodownUrl(packageId) {
  const config = loadConfig();
  const buildId = process.env.APK_BUILD_ID || packageId;
  return config.patch_repos?.[buildId]?.uptodown_url || null;
}

/** Fetch HTML directly, falling back to the CF solver on challenges or network errors. */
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
    // Fall through to cf-solver on challenge/network error.
    console.error(`[uptodown] Direct fetch failed (${err.message}); trying cf-solver...`);
  }

  const { html } = await fetchFromSolverHtml(url);
  if (!html) {
    throw new Error(`Failed to fetch ${url} (both direct and cf-solver failed)`);
  }
  return html;
}

/** Resolve a direct `dw.uptodown.net` download URL for `packageId` at `version`. */
async function resolveUptodownUrl(packageId, version) {
  const baseUrl = getUptodownUrl(packageId);
  if (!baseUrl) {
    throw new Error(`No uptodown_url configured for ${packageId}`);
  }

  // Step 1: Load the /versions listing page.
  const versionsUrl = `${baseUrl.replace(/\/+$/, '')}/versions`;
  console.error(`[uptodown] Checking versions: ${versionsUrl}`);
  const versionsHtml = await fetchHtml(versionsUrl);
  const $v = htmlParser.load(versionsHtml);

  // Step 2: Match the target version via [data-url] cards first, then /download/ links.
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
          return false; // break
        }
      }
    });
  }

  if (!versionPageUrl) {
    throw new Error(`Version ${version} not found on Uptodown (${versionsUrl})`);
  }

  // Step 3: Load the version page and extract the download button's data-url token.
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
