'use strict';

const os = require('node:os');
const path = require('node:path');
const { withApkmirrorPacing } = require('./apkmirror-pacing');
const {
  HttpSession,
  isChallenge,
  loadCookies,
  saveCookies,
  solveChallenge,
  fetchFromSolverHtml,
  getImpersonateTargets,
} = require('./cf_get');

const CHALLENGE_TITLE = /attention required|just a moment|checking your browser|cloudflare/i;

function getCookieFilePath() {
  if (process.env.APKMIRROR_COOKIE_FILE) {
    return process.env.APKMIRROR_COOKIE_FILE;
  }
  const baseDir = process.env.APKMIRROR_PACING_DIR || process.env.RUNNER_TEMP || os.tmpdir();
  return path.join(baseDir, 'apkmirror_cookies.txt');
}

function jarToPlaywrightCookies(session, targetUrl) {
  let defaultDomain = 'www.apkmirror.com';
  try {
    defaultDomain = new URL(targetUrl).hostname || defaultDomain;
  } catch {
    // Keep default domain
  }

  return session.jar.cookies
    .filter((c) => c && c.name && c.value !== undefined)
    .map((c) => {
      const cookie = {
        name: String(c.name),
        value: String(c.value),
        domain: c.domain || defaultDomain,
        path: c.path || '/',
        secure: Boolean(c.secure),
      };
      if (Number.isFinite(c.expires) && c.expires > 0) {
        cookie.expires = Math.trunc(c.expires);
      }
      return cookie;
    });
}

async function syncCookiesToContext(context, session, targetUrl) {
  if (!context || typeof context.addCookies !== 'function') {
    return;
  }
  const pwCookies = jarToPlaywrightCookies(session, targetUrl);
  if (pwCookies.length > 0) {
    await context.addCookies(pwCookies);
  }
}

async function navigateApkmirror(page, url) {
  const target = new URL(url);
  if (
    target.protocol !== 'https:' ||
    target.hostname !== 'www.apkmirror.com' ||
    target.username ||
    target.password ||
    target.port
  ) {
    throw new Error('Invalid APKMirror URL');
  }

  const cookieFile = getCookieFilePath();
  const context = typeof page.context === 'function' ? page.context() : null;

  return withApkmirrorPacing(async (gate) => {
    const defaultUa = getImpersonateTargets()[0]?.userAgent || '';
    const session = new HttpSession(defaultUa);
    loadCookies(session, cookieFile);
    await syncCookiesToContext(context, session, target.href);

    for (let attempt = 0; attempt < 2; attempt++) {
      let latest;
      const onResponse = (response) => {
        if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
          latest = response;
        }
      };

      page.on?.('response', onResponse);
      try {
        const initial = await page.goto(target.href, {
          waitUntil: 'domcontentloaded',
          timeout: 30_000,
        });

        // Automatic challenge navigations replace goto's original response.
        if (!latest) latest = initial;
        await page.waitForTimeout(attempt ? 8000 : 1500);

        let title = await page.title();
        const status = latest?.status() || 0;
        let headers = null;
        try {
          const allHeaders = await latest?.allHeaders?.();
          if (allHeaders) {
            headers = {
              get: (name) => allHeaders[String(name).toLowerCase()] || null,
            };
          }
        } catch {
          headers = null;
        }

        let blocked = CHALLENGE_TITLE.test(title) || isChallenge(status, title, headers);

        if (blocked && ![404, 429].includes(status)) {
          // Give the browser challenge a bounded chance to self-resolve first.
          await page.waitForTimeout(8000);
          title = await page.title();
          blocked = CHALLENGE_TITLE.test(title) || isChallenge(status, title, headers);
        }

        if (!blocked && status >= 200 && status < 400) {
          return;
        }

        if (status === 429) {
          const retryAfter = (await latest?.allHeaders?.())?.['retry-after'];
          await gate.cooldown(retryAfter);
          throw Object.assign(new Error(`APKMirror rate limit (HTTP 429)`), { status: 429 });
        }

        if (status === 404) {
          throw Object.assign(new Error(`APKMirror not found (HTTP 404)`), { status: 404 });
        }

        if (blocked) {
          // 1. Try solving Cloudflare challenge via cf_get.js (/cookies)
          const { solved, userAgent } = await solveChallenge(target.href, session);
          if (solved) {
            saveCookies(session, cookieFile, userAgent);
            await syncCookiesToContext(context, session, target.href);

            // If this is the first attempt, loop around and retry page.goto() with fresh cookies
            if (attempt === 0) {
              continue;
            }
          }

          // 2. Fallback: fetch rendered HTML directly via cf_get.js (/html)
          const { html: solverHtml } = await fetchFromSolverHtml(target.href);
          if (solverHtml) {
            await page.setContent(solverHtml, { waitUntil: 'domcontentloaded' });
            return;
          }
        }

        const error = Object.assign(
          new Error(`APKMirror ${blocked ? 'Cloudflare block' : 'navigation failure'} (HTTP ${status})`),
          { status }
        );
        if (attempt || !blocked) throw error;
      } finally {
        page.off?.('response', onResponse);
      }
    }
  });
}

async function openApkmirror(chromium) {
  const cookieFile = getCookieFilePath();
  const defaultUa = getImpersonateTargets()[0]?.userAgent || '';
  const session = new HttpSession(defaultUa);
  loadCookies(session, cookieFile);

  const browser = await chromium.launch({
    headless: true,
    channel: 'chromium',
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
    ],
  });

  try {
    // Prefer the User-Agent captured by cf_get.js if present; otherwise use Chromium's real UA.
    const savedUa = session.headers['User-Agent'];
    const userAgent =
      savedUa && savedUa !== defaultUa
        ? savedUa
        : `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${browser.version()} Safari/537.36`;

    const context = await browser.newContext({
      userAgent,
      locale: 'en-US',
      acceptDownloads: true,
    });

    await syncCookiesToContext(context, session, 'https://www.apkmirror.com/');

    const page = await context.newPage();
    await navigateApkmirror(page, 'https://www.apkmirror.com/');
    return { browser, page };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

function extractVersionCode($, packageId, version) {
  const text = $('.appspec-value').text();
  const foundPackage = text.match(/Package:\s*([\w.]+)/)?.[1];
  if (foundPackage !== packageId) throw new Error('APKMirror package metadata mismatch');
  const match = text.match(/Version:\s*([^\s]+)\s*\((\d+)\)/);
  if (
    !match ||
    match[1] !== version ||
    !Number.isSafeInteger(Number(match[2])) ||
    Number(match[2]) <= 0
  ) {
    throw new Error('APKMirror version metadata mismatch');
  }
  return Number(match[2]);
}

module.exports = { openApkmirror, navigateApkmirror, extractVersionCode };
