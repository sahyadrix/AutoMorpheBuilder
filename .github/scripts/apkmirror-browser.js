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
  const defaultUa = getImpersonateTargets()[0]?.userAgent || '';
  const session = new HttpSession(defaultUa);
  loadCookies(session, cookieFile);
  await syncCookiesToContext(context, session, target.href);

  for (let attempt = 0; attempt < 2; attempt++) {
    // Only hold the flock pacing lock during the actual browser navigation.
    const outcome = await withApkmirrorPacing(async (gate) => {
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
        let blocked = CHALLENGE_TITLE.test(title);
        if (blocked && ![404, 429].includes(latest?.status())) {
          // Give the current challenge a bounded chance to navigate itself.
          await page.waitForTimeout(8000);
          title = await page.title();
          blocked = CHALLENGE_TITLE.test(title);
        }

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

        if (!blocked && status >= 200 && status < 400) {
          return { ok: true };
        }

        if (status === 429) {
          await gate.cooldown((await latest?.allHeaders?.())?.['retry-after']);
          throw Object.assign(
            new Error(`APKMirror ${blocked ? 'Cloudflare block' : 'navigation failure'} (HTTP 429)`),
            { status: 429 }
          );
        }

        return { ok: false, blocked, status, title, headers };
      } finally {
        page.off?.('response', onResponse);
      }
    });

    if (outcome.ok) {
      return;
    }

    const { blocked, status, title, headers } = outcome;

    // Run slow solver calls OUTSIDE the flock pacing lock.
    if (blocked && isChallenge(status, title, headers)) {
      if (attempt === 0) {
        const { solved, userAgent } = await solveChallenge(target.href, session);
        if (solved) {
          saveCookies(session, cookieFile, userAgent);
          await syncCookiesToContext(context, session, target.href);
          continue;
        }
      } else {
        const { html: solverHtml } = await fetchFromSolverHtml(target.href);
        if (solverHtml) {
          await page.setContent(solverHtml, { waitUntil: 'domcontentloaded' });
          return;
        }
      }
    }

    const error = Object.assign(
      new Error(`APKMirror ${blocked ? 'Cloudflare block' : 'navigation failure'} (HTTP ${status})`),
      { status }
    );
    if (attempt || !blocked || status === 404) {
      throw error;
    }
  }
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
