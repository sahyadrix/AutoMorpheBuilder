#!/usr/bin/env node
'use strict';

/**
 * @file cf_get.js
 * @description
 * Lightweight HTTP client and downloader with Cloudflare challenge detection,
 * Netscape-format cookie persistence, browser User-Agent rotation, and
 * fallback integration with a local CF solver service (`CF_SOLVER_URL`).
 *
 * CLI usage:
 *   node cf_get.js <url> [cookieFile]
 *   node cf_get.js download <url> <destPath> [referer] [cookieFile]
 */

const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');

// ---------------------------------------------------------------------------
// Constants & Browser Profiles
// ---------------------------------------------------------------------------

/** @constant {string[]} Case-insensitive substrings indicating a CF challenge page. */
const CHALLENGE_PHRASES = [
  'just a moment...',
  'attention required!',
  'please wait... | cloudflare',
  'verify you are human',
  'turnstile',
  'challenges.cloudflare.com',
];

/** @constant {Array<{name: string, userAgent: string}>} Browser UA rotation list. */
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

/** @constant {number} Default timeout (ms) for local CF solver requests. */
const SOLVER_TIMEOUT_MS = 60_000;

// ---------------------------------------------------------------------------
// Cookie Storage
// ---------------------------------------------------------------------------

/**
 * In-memory cookie jar with Netscape-compatible domain/path/expiry filtering.
 */
class CookieJar {
  constructor() {
    /** @type {Array<{name: string, value: string, domain: string, path: string, secure: boolean, expires: number}>} */
    this.cookies = [];
  }

  /**
   * Insert or update a cookie entry keyed by `(name, domain, path)`.
   *
   * @param {string} name
   * @param {string} value
   * @param {object} [opts]
   * @param {string} [opts.domain='']
   * @param {string} [opts.cookiePath='/']
   * @param {boolean} [opts.secure=false]
   * @param {number} [opts.expires=0] Unix epoch seconds (`0` = session cookie).
   */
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

  /**
   * Build a `Cookie` request header filtered to cookies valid for `targetUrl`.
   *
   * @param {string} targetUrl
   * @returns {string}
   */
  toHeaderString(targetUrl) {
    let hostname = '';
    let pathname = '/';
    let isHttps = false;
    try {
      const u = new URL(targetUrl);
      hostname = u.hostname.toLowerCase();
      pathname = u.pathname || '/';
      isHttps = u.protocol === 'https:';
    } catch {
      // Ignore invalid URL
    }

    const nowSec = Math.floor(Date.now() / 1000);
    return this.cookies
      .filter((c) => {
        if (c.expires > 0 && c.expires < nowSec) return false;
        if (c.secure && hostname && !isHttps) return false;
        if (!hostname || !c.domain) return true;
        const dom = c.domain.replace(/^\./, '').toLowerCase();
        const pathOk = pathname.startsWith(c.path || '/');
        return pathOk && (hostname === dom || hostname.endsWith(`.${dom}`));
      })
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
  }

  /**
   * Serialize every stored cookie regardless of domain, scheme, or expiry.
   *
   * @returns {string}
   */
  toAllHeaderString() {
    return this.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  }
}

// ---------------------------------------------------------------------------
// HTTP Session Wrapper
// ---------------------------------------------------------------------------

/**
 * Lightweight session wrapper around global `fetch` with cookie persistence.
 */
class HttpSession {
  /**
   * @param {string} [userAgent=''] Default `User-Agent` header for requests.
   */
  constructor(userAgent = '') {
    this.jar = new CookieJar();
    this.headers = {};
    if (userAgent) {
      this.headers['User-Agent'] = userAgent;
    }
  }

  /**
   * Perform a GET request, attaching matching cookies and persisting `Set-Cookie`
   * attributes (`domain`, `path`, `secure`, `max-age`, and `expires`).
   *
   * @param {string} url
   * @param {object} [opts]
   * @param {Record<string, string>} [opts.headers={}]
   * @param {number} [opts.timeoutMs=15000]
   * @param {RequestRedirect} [opts.redirect='follow']
   * @returns {Promise<Response>}
   */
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

      const nowSec = Math.floor(Date.now() / 1000);

      // Parse each Set-Cookie header into the jar.
      for (const raw of setCookies) {
        const parts = raw.split(';').map((s) => s.trim());
        const [nv, ...attrs] = parts;
        const eqIdx = nv.indexOf('=');
        if (eqIdx <= 0) continue;

        const name = nv.slice(0, eqIdx);
        const value = nv.slice(eqIdx + 1);
        let domain = '';
        let cookiePath = '/';
        let secure = false;
        let expires = 0;
        let hasMaxAge = false;

        for (const attr of attrs) {
          const lower = attr.toLowerCase();
          if (lower === 'secure') {
            secure = true;
          } else if (lower.startsWith('domain=')) {
            domain = attr.slice('domain='.length);
          } else if (lower.startsWith('path=')) {
            cookiePath = attr.slice('path='.length) || '/';
          } else if (lower.startsWith('max-age=')) {
            const maxAge = Number(attr.slice('max-age='.length));
            if (Number.isFinite(maxAge)) {
              expires = Math.max(0, nowSec + Math.trunc(maxAge));
              hasMaxAge = true;
            }
          } else if (lower.startsWith('expires=') && !hasMaxAge) {
            const parsedMs = Date.parse(attr.slice('expires='.length));
            if (!Number.isNaN(parsedMs)) {
              expires = Math.max(0, Math.floor(parsedMs / 1000));
            }
          }
        }

        if (!domain) {
          try {
            domain = new URL(res.url || url).hostname;
          } catch {
            domain = '';
          }
        }

        this.jar.set(name, value, { domain, cookiePath, secure, expires });
      }

      return res;
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---------------------------------------------------------------------------
// Challenge Detection & Cookie Persistence Helpers
// ---------------------------------------------------------------------------

/**
 * Return `true` if status, headers, or body indicate a Cloudflare challenge.
 *
 * @param {number} statusCode
 * @param {string} [text='']
 * @param {Headers|null} [headers=null]
 * @returns {boolean}
 */
function isChallenge(statusCode, text = '', headers = null) {
  if (statusCode === 403 || statusCode === 503) {
    return true;
  }
  if (headers && typeof headers.get === 'function' && headers.get('cf-mitigated')) {
    return true;
  }
  const raw = String(text || '');
  const lower = raw.toLowerCase();
  const titleMatch = lower.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1] : '';
  if (title.includes('just a moment') || title.includes('attention required')) {
    return true;
  }
  // Real full HTTP 200 pages (e.g. APKCube download pages) can embed a
  // Turnstile widget/script; only match loose phrases on compact pages.
  if (statusCode === 200 && raw.length >= 50_000) {
    return false;
  }
  return CHALLENGE_PHRASES.some((phrase) => lower.includes(phrase));
}

/**
 * Return a shallow copy of the configured browser impersonation targets.
 *
 * @returns {Array<{name: string, userAgent: string}>}
 */
function getImpersonateTargets() {
  return [...IMPERSONATE_TARGETS];
}

/**
 * Load Netscape-format cookies (and optional `cf_ua.txt`) into `session`.
 *
 * @param {HttpSession} session
 * @param {string} cookieFile
 */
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
    // Ignore unreadable cookie file
  }

  const tempDir = path.dirname(path.resolve(cookieFile));
  const uaPath = path.join(tempDir, 'cf_ua.txt');
  if (fs.existsSync(uaPath)) {
    try {
      const ua = fs.readFileSync(uaPath, 'utf8').trim();
      if (ua) {
        session.headers['User-Agent'] = ua;
      }
    } catch {
      // Ignore unreadable UA file
    }
  }
}

/**
 * Persist cookies in Netscape format, plus `cf_ua.txt` and `cf_cookies.txt`.
 *
 * @param {HttpSession} session
 * @param {string} cookieFile
 * @param {string} [userAgent='']
 */
function saveCookies(session, cookieFile, userAgent = '') {
  if (!cookieFile) return;
  try {
    const tempDir = path.dirname(path.resolve(cookieFile));
    fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 });

    const writePrivate = (filePath, data) => {
      const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0);
      const fd = fs.openSync(filePath, flags, 0o600);
      try {
        fs.writeFileSync(fd, data, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
    };

    const lines = ['# Netscape HTTP Cookie File'];
    for (const c of session.jar.cookies) {
      const secureStr = c.secure ? 'TRUE' : 'FALSE';
      const expiresInt = Number.isFinite(c.expires) ? Math.trunc(c.expires) : 0;
      lines.push(
        `${c.domain}\tTRUE\t${c.path}\t${secureStr}\t${expiresInt}\t${c.name}\t${c.value}`
      );
    }
    writePrivate(cookieFile, `${lines.join('\n')}\n`);

    if (userAgent) {
      writePrivate(path.join(tempDir, 'cf_ua.txt'), userAgent);
    }

    const cookieHeader = session.jar.toAllHeaderString();
    if (cookieHeader) {
      writePrivate(path.join(tempDir, 'cf_cookies.txt'), cookieHeader);
    }
  } catch {
    // Ignore write failures
  }
}

/**
 * Return the final resolved URL from a `Response`, or `fallback`.
 *
 * @param {Response|null|undefined} resp
 * @param {string} fallback
 * @returns {string}
 */
function effectiveUrl(resp, fallback) {
  try {
    const u = String(resp?.url || '');
    return u || fallback;
  } catch {
    return fallback;
  }
}

/**
 * Detect when a file download actually returned an HTML/XML interstitial page.
 *
 * @param {Buffer|Uint8Array|string} headBuf
 * @param {Headers|null|undefined} headers
 * @returns {boolean}
 */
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

/**
 * Write a diagnostic marker (`cf_source.txt`) alongside `cookieFile`.
 *
 * @param {string} cookieFile
 * @param {string} note
 */
function writeSourceNote(cookieFile, note) {
  if (!cookieFile) return;
  try {
    const tempDir = path.dirname(path.resolve(cookieFile));
    fs.writeFileSync(path.join(tempDir, 'cf_source.txt'), note, 'utf8');
  } catch {
    // Ignore write failures
  }
}

// ---------------------------------------------------------------------------
// CF Solver Integration
// ---------------------------------------------------------------------------

/**
 * Return the configured base URL for the local CF solver service.
 *
 * @returns {string}
 */
function getSolverBaseUrl() {
  return (process.env.CF_SOLVER_URL || 'http://localhost:8000').replace(/\/+$/, '');
}

/**
 * Call a local CF solver endpoint (`/cookies` or `/html`) with a shared timeout.
 *
 * @param {string} endpointPath
 * @param {string} targetUrl
 * @param {number} [timeoutMs=SOLVER_TIMEOUT_MS]
 * @returns {Promise<Response>}
 */
async function fetchSolver(endpointPath, targetUrl, timeoutMs = SOLVER_TIMEOUT_MS) {
  const endpoint = new URL(`${getSolverBaseUrl()}${endpointPath}`);
  endpoint.searchParams.set('url', targetUrl);
  return fetch(endpoint.toString(), {
    signal: AbortSignal.timeout(timeoutMs),
  });
}

/**
 * Request solved cookies and User-Agent from the solver `/cookies` endpoint.
 *
 * @param {string} targetUrl
 * @param {HttpSession} session
 * @returns {Promise<{solved: boolean, userAgent: string}>}
 */
async function solveChallenge(targetUrl, session) {
  const solverUrl = getSolverBaseUrl();
  try {
    const resp = await fetchSolver('/cookies', targetUrl);

    if (resp.status === 200) {
      const data = await resp.json();
      const cookies = data?.cookies ?? {};
      const userAgent = String(data?.user_agent || '');

      // Fall back to the apex domain (e.g., `.example.com`) when cookies omit one.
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

/**
 * Fetch rendered HTML directly from the solver `/html` endpoint.
 *
 * @param {string} targetUrl
 * @returns {Promise<{html: string|null, finalUrl: string}>}
 */
async function fetchFromSolverHtml(targetUrl) {
  let resp;
  try {
    resp = await fetchSolver('/html', targetUrl);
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

/**
 * Download a binary file to `destPath`, rejecting HTML challenge responses.
 * Calls the CF solver at most once across impersonation targets to avoid
 * redundant 60-second waits when the solver cannot clear a URL.
 *
 * @param {string} url
 * @param {string} destPath
 * @param {string} [referer='']
 * @param {string} [cookieFile='']
 * @returns {Promise<boolean>}
 */
async function downloadFile(url, destPath, referer = '', cookieFile = '') {
  fs.mkdirSync(path.dirname(path.resolve(destPath)), { recursive: true });
  const tempDest = `${destPath}.part`;
  const targets = getImpersonateTargets();
  let solverAttempted = false;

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
        // Retry once without Referer before invoking the solver.
        if (referer) {
          const respNoRef = await s.get(url, {
            timeoutMs: 300000,
            redirect: 'follow',
          });
          if (!isChallenge(respNoRef.status, '', respNoRef.headers)) {
            resp = respNoRef;
          }
        }

        if (isChallenge(resp.status, '', resp.headers) && !solverAttempted) {
          solverAttempted = true;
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

        // Inspect the first non-empty chunk to avoid saving an HTML interstitial as an APK.
        nodeStream.on('data', (chunk) => {
          if (probing && chunk.length > 0) {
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
              // Ignore cleanup error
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
          // Ignore cleanup error
        }
      }
    }
  }

  return false;
}

/**
 * CLI entrypoint for fetching HTML or downloading files.
 */
async function main() {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    process.exit(2);
  }

  // Subcommand: `download <url> <destPath> [referer] [cookieFile]`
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

  // Default mode: fetch HTML to stdout using rotating profiles, then solver fallback once.
  const url = args[0];
  const cookieFile = args[1] || '';
  const targets = getImpersonateTargets();
  let solverAttempted = false;

  for (const imp of targets) {
    try {
      const s = new HttpSession(imp.userAgent);
      loadCookies(s, cookieFile);

      let resp = await s.get(url, { timeoutMs: 15000, redirect: 'follow' });
      let text = await resp.text();

      if (isChallenge(resp.status, text, resp.headers)) {
        if (!solverAttempted) {
          solverAttempted = true;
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
      // Try next target
    }
  }

  const { html: solverHtml, finalUrl: solverFinal } = await fetchFromSolverHtml(url);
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
