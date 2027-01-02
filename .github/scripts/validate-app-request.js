#!/usr/bin/env node
'use strict';

/**
 * @file validate-app-request.js
 * @description
 * Validates GitHub Issue Form submissions for `[app-request]` issues.
 *
 * - If all 5 APK source URLs (APKMirror, APKPure, Uptodown, APKCombo, APKCube)
 *   are blank or `_No response_`, adds the `needs-info` label, posts a polite
 *   explanation, and closes the issue as `not_planned`.
 * - If valid, posts a ready-to-paste `config.json` snippet comment (never
 *   auto-committing to `main` from untrusted issue input).
 *
 * Uses a hidden marker (`<!-- amb-app-request-bot -->`) so editing an issue
 * does not post duplicate bot comments.
 */

const BOT_MARKER = '<!-- amb-app-request-bot -->';

// ---------------------------------------------------------------------------
// 1. Issue Form Markdown Parsing
// ---------------------------------------------------------------------------

function parseIssueForm(body) {
  const sections = {};
  const text = String(body || '').replace(/\r\n/g, '\n');
  const parts = text.split(/^### /m);
  for (const part of parts.slice(1)) {
    const nl = part.indexOf('\n');
    if (nl === -1) continue;
    const label = part.slice(0, nl).trim();
    const rawVal = part.slice(nl + 1).trim();
    sections[label] = rawVal === '_No response_' ? '' : rawVal;
  }
  return sections;
}

function getField(sections, prefix) {
  const key = Object.keys(sections).find((k) => k.toLowerCase().startsWith(prefix.toLowerCase()));
  return key ? sections[key].trim() : '';
}

function cleanHttpsUrl(raw) {
  const val = String(raw || '').trim();
  if (!val) return '';
  try {
    const parsed = new URL(val);
    return parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------------------
// 2. Patch Repo & APKMirror Normalization
// ---------------------------------------------------------------------------

function normalizePatchRepo(rawUrl) {
  const clean = cleanHttpsUrl(rawUrl);
  if (!clean) return { repo: '', warning: 'Invalid or non-HTTPS patch repository URL.' };
  const parsed = new URL(clean);
  const host = parsed.hostname.toLowerCase();
  const segs = parsed.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '').split('/').filter(Boolean);
  if (segs.length < 2) return { repo: '', warning: `Could not parse owner/repo from patch URL: ${clean}` };
  if (host === 'github.com') return { repo: `${segs[0]}/${segs[1]}`, warning: null };
  if (host === 'gitlab.com') return { repo: `gitlab:${segs.join('/')}`, warning: null };
  if (host === 'codeberg.org') return { repo: `codeberg:${segs[0]}/${segs[1]}`, warning: null };
  return { repo: '', warning: `Unsupported patch forge host: ${host} (supported: github.com, gitlab.com, codeberg.org).` };
}

function normalizeApkmirrorPath(raw) {
  const val = String(raw || '').trim();
  if (!val) return '';
  try {
    const parsed = new URL(val);
    if (parsed.protocol === 'https:' && /(?:^|\.)apkmirror\.com$/i.test(parsed.hostname)) {
      const m = parsed.pathname.match(/^\/apk\/([^/]+\/[^/]+)/i);
      if (m) return m[1];
    }
  } catch {
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(val)) return val;
  }
  return '';
}

function makeShortName(appName, pkgId) {
  const base = (appName || pkgId.split('.').pop() || 'app')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'app';
}

// ---------------------------------------------------------------------------
// 3. Core Validator (Pure / Unit-Testable)
// ---------------------------------------------------------------------------

function evaluateAppRequest(body) {
  const sections = parseIssueForm(body);
  const appName = getField(sections, 'App name');
  const pkgId = getField(sections, 'Android package name');
  const playStoreUrl = cleanHttpsUrl(getField(sections, 'Google Play Store URL'));
  const patchRepoRaw = getField(sections, 'Patch repository URL');
  const patchBranch = getField(sections, 'Patch repository branch') || 'main';
  const patchMode = getField(sections, 'Patch selection');
  const patchesNotes = getField(sections, 'Specific patches to include');

  const apkmirrorPath = normalizeApkmirrorPath(getField(sections, 'APKMirror URL'));
  const apkpureUrl = cleanHttpsUrl(getField(sections, 'APKPure URL'));
  const uptodownUrl = cleanHttpsUrl(getField(sections, 'Uptodown URL'));
  const apkcomboUrl = cleanHttpsUrl(getField(sections, 'APKCombo URL'));
  const apkcubeUrl = cleanHttpsUrl(getField(sections, 'APKCube URL'));

  const sourceCount = [apkmirrorPath, apkpureUrl, uptodownUrl, apkcomboUrl, apkcubeUrl].filter(Boolean).length;

  if (sourceCount === 0) {
    return {
      valid: false,
      reason: 'no-sources',
      comment: [
        BOT_MARKER,
        'Thanks for submitting an app request! However, **no valid HTTPS APK source URLs** were provided (all 5 source fields were blank or invalid).',
        '',
        'This issue has been labeled **`needs-info`** and closed automatically. Please open a new request — or edit this issue — with **at least 1 (ideally 2+)** verified source URL from:',
        '- **APKMirror** (`https://www.apkmirror.com/apk/...`)',
        '- **APKPure** (`https://apkpure.com/...`)',
        '- **Uptodown** (`https://*.en.uptodown.com/android`)',
        '- **APKCombo** (`https://apkcombo.com/...`)',
        '- **APKCube** (`https://apkcube.com/...`)',
      ].join('\n'),
    };
  }

  const warnings = [];
  const { repo, warning: repoWarning } = normalizePatchRepo(patchRepoRaw);
  if (repoWarning) warnings.push(repoWarning);

  const entry = {
    name: makeShortName(appName, pkgId),
    ...(appName ? { display_name: appName } : {}),
    repo: repo || '<OWNER/REPO>',
    branch: patchBranch,
    ...(apkmirrorPath ? { apkmirror_path: apkmirrorPath } : {}),
    ...(apkpureUrl ? { apkpure_url: apkpureUrl } : {}),
    ...(uptodownUrl ? { uptodown_url: uptodownUrl } : {}),
    ...(apkcomboUrl ? { apkcombo_url: apkcomboUrl } : {}),
    ...(apkcubeUrl ? { apkcube_url: apkcubeUrl } : {}),
  };

  const snippetObj = { [pkgId || '<com.example.app>']: entry };
  const snippet = JSON.stringify(snippetObj, null, 2);

  const lines = [
    BOT_MARKER,
    'Thanks for the app request! All required checks passed. Here is a **ready-to-paste `config.json` snippet** for review *(not auto-committed — the maintainer will verify the patch repo and options first)*:',
    '',
    '```json',
    snippet,
    '```',
  ];

  if (playStoreUrl) lines.push('', `- **Play Store:** ${playStoreUrl}`);
  if (patchMode) lines.push(`- **Patch selection:** ${patchMode}`);
  if (patchesNotes) lines.push(`- **Requested patches / options:**\n  > ${patchesNotes.replace(/\n/g, '\n  > ')}`);
  if (warnings.length) lines.push('', '**Notes to double-check:**', ...warnings.map((w) => `- ${w}`));

  return {
    valid: true,
    pkgId,
    sourceCount,
    entry,
    snippet,
    warnings,
    comment: lines.join('\n'),
  };
}

// ---------------------------------------------------------------------------
// 4. GitHub REST API Runner
// ---------------------------------------------------------------------------

async function ghRequest(token, method, endpoint, payload) {
  const res = await fetch(`https://api.github.com${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      'User-Agent': 'AutoMorpheBuilder-validate-app-request',
    },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`GitHub API ${method} ${endpoint} failed (${res.status}): ${text}`);
  }
  return res.status === 204 ? null : res.json();
}

async function main() {
  const token = process.env.GH_TOKEN || '';
  const repo = process.env.GITHUB_REPOSITORY || '';
  const issueNumber = process.env.ISSUE_NUMBER || '';
  const issueBody = process.env.ISSUE_BODY || '';

  if (!token || !repo || !issueNumber) {
    console.error('::error::validate-app-request requires GH_TOKEN, GITHUB_REPOSITORY, and ISSUE_NUMBER.');
    process.exit(2);
  }

  const result = evaluateAppRequest(issueBody);
  const base = `/repos/${repo}/issues/${issueNumber}`;

  const comments = await ghRequest(token, 'GET', `${base}/comments?per_page=100`);
  const existing = Array.isArray(comments) ? comments.find((c) => String(c.body || '').includes(BOT_MARKER)) : null;

  if (existing) {
    await ghRequest(token, 'PATCH', `/repos/${repo}/issues/comments/${existing.id}`, { body: result.comment });
  } else {
    await ghRequest(token, 'POST', `${base}/comments`, { body: result.comment });
  }

  if (!result.valid) {
    await ghRequest(token, 'POST', `${base}/labels`, { labels: ['needs-info'] });
    await ghRequest(token, 'PATCH', base, { state: 'closed', state_reason: 'not_planned' });
    console.log(`::notice::Closed invalid app request #${issueNumber} (no valid APK source URLs).`);
  } else {
    console.log(`::notice::Posted config.json snippet for valid app request #${issueNumber} (${result.sourceCount} source(s)).`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`::error::${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  BOT_MARKER,
  parseIssueForm,
  normalizePatchRepo,
  normalizeApkmirrorPath,
  evaluateAppRequest,
};
