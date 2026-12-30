import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(UI_ROOT, '..');

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function readText(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

test('logo-hd.png is mirrored identically between repo root and ui/assets with no legacy logo.png', () => {
  const rootLogo = path.join(REPO_ROOT, 'assets', 'logo-hd.png');
  const uiLogo = path.join(UI_ROOT, 'assets', 'logo-hd.png');
  assert.equal(fs.existsSync(rootLogo), true);
  assert.equal(fs.existsSync(uiLogo), true);
  assert.equal(sha256(rootLogo), sha256(uiLogo));

  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'assets', 'logo.png')), false);
  assert.equal(fs.existsSync(path.join(UI_ROOT, 'assets', 'logo.png')), false);
});

test('ui/index.html uses logo-hd.png, v3 favicon, and formnovalidate modal close controls', () => {
  const html = readText('ui/index.html');
  assert.match(html, /href="assets\/favicon\.png\?v=3"/);
  assert.match(html, /src="assets\/logo-hd\.png\?v=3"/);
  assert.doesNotMatch(html, /assets\/logo\.png/);

  for (const modalId of ['pat-modal', 'save-modal']) {
    const match = html.match(new RegExp(`<dialog id="${modalId}"[\\s\\S]*?<\\/dialog>`));
    assert.ok(match, `Missing #${modalId}`);
    const block = match[0];
    const closeBtns = block.match(/<button[^>]*data-modal-close="cancel"[^>]*>/g) || [];
    assert.ok(closeBtns.length >= 2, `#${modalId} must have both Close (×) and Cancel buttons with data-modal-close="cancel"`);
    for (const btn of closeBtns) {
      assert.match(btn, /\bformnovalidate\b/, `Close button in #${modalId} must include formnovalidate`);
      assert.match(btn, /\btype="button"/, `Close button in #${modalId} must be type="button"`);
    }
  }
});

test('ui/assets/app.css protects [hidden], defines .alert.info, and scopes header/footer rules', () => {
  const css = readText('ui/assets/app.css');
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
  assert.match(css, /\.alert\.info\b/);
  assert.match(css, /\.site-header\b/);
  assert.match(css, /\.site-footer\b/);
  assert.match(css, /@media\s*\(max-width:\s*720px\)/);

  // Guard against bare top-level header/footer rules leaking into <dialog> modals.
  assert.doesNotMatch(css, /^header\s*\{/m);
  assert.doesNotMatch(css, /^footer\s*\{/m);
});

test('UI source files and docs keep schedules in IST without stray UTC strings', () => {
  for (const rel of ['ui/index.html', 'ui/assets/app.js', 'ui/assets/auth.js', 'ui/assets/config-editor.js', 'ui/assets/patches-editor.js', 'ui/README.md']) {
    const content = readText(rel);
    assert.doesNotMatch(content, /\bUTC\b/, `${rel} should display IST only`);
  }
});

test('vendored json-editor assets are removed and README lists pages.yml', () => {
  for (const stale of ['json-editor.min.js', 'json-editor-base.css', 'json-editor-theme.css']) {
    assert.equal(fs.existsSync(path.join(UI_ROOT, 'assets', stale)), false, `Expected ${stale} to be removed`);
  }
  const html = readText('ui/index.html');
  assert.doesNotMatch(html, /json-editor/);
  assert.match(html, /id="config-mode-visual"/);
  assert.match(html, /id="config-mode-raw"/);
  assert.match(html, /id="patches-mode-visual"/);
  assert.match(html, /id="patches-mode-raw"/);

  const rootReadme = readText('README.md');
  assert.match(rootReadme, /View all 6 workflows/);
  assert.match(rootReadme, /\|\s*\*\*Deploy UI to GitHub Pages\*\*\s*\|\s*\[`pages\.yml`\]/);
});

test('pages.yml stamps cache-busting asset versions before uploading UI artifact', () => {
  const wf = readText('.github/workflows/pages.yml');
  const stampIdx = wf.indexOf('stamp-ui-assets.js');
  const uploadIdx = wf.indexOf('upload-pages-artifact');
  const waitIdx = wf.indexOf('Wait for artifact indexing');
  const deployIdx = wf.indexOf('actions/deploy-pages');
  assert.ok(stampIdx > 0, 'pages.yml must invoke stamp-ui-assets.js');
  assert.ok(uploadIdx > stampIdx, 'stamp-ui-assets.js must run before upload-pages-artifact');
  assert.ok(waitIdx > uploadIdx && deployIdx > waitIdx, 'pages.yml must wait briefly for artifact indexing before deploy-pages');
});

test('ui/README.md and docs/architecture.md document the integrated UI and atomic commits', () => {
  const uiReadme = readText('ui/README.md');
  assert.match(uiReadme, /Atomic Dual-File Commits/i);
  assert.match(uiReadme, /config-editor\.js/);
  assert.match(uiReadme, /logo-hd\.png/);
  assert.match(uiReadme, /npm run test:ui/);

  const arch = readText('docs/architecture.md');
  assert.match(arch, /Integrated Configuration UI/);
  assert.match(arch, /ui\/README\.md/);
});
