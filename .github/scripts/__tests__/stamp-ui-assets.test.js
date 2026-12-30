'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stampHtml, stampJsImports, stampUiAssets } = require('../stamp-ui-assets');

describe('stamp-ui-assets', () => {
  test('stampHtml adds or replaces ?v= on local CSS, JS, and image assets only', () => {
    const html = [
      '<link rel="icon" href="assets/favicon.png?v=3" />',
      '<link rel="stylesheet" href="assets/app.css" />',
      '<img src="assets/logo-hd.png?v=3" />',
      '<script type="module" src="assets/app.js"></script>',
      '<a href="https://example.com/assets/app.css">external</a>',
    ].join('\n');

    const out = stampHtml(html, 'bcc6863');
    expect(out).toContain('href="assets/favicon.png?v=bcc6863"');
    expect(out).toContain('href="assets/app.css?v=bcc6863"');
    expect(out).toContain('src="assets/logo-hd.png?v=bcc6863"');
    expect(out).toContain('src="assets/app.js?v=bcc6863"');
    expect(out).toContain('href="https://example.com/assets/app.css"');
  });

  test('stampJsImports stamps relative ES module imports idempotently', () => {
    const js = [
      "import { PatchesEditor } from './patches-editor.js';",
      "import { ConfigEditor } from './config-editor.js?v=old123';",
      "import { validatePatches } from './validate.js';",
    ].join('\n');

    const once = stampJsImports(js, 'abc1234');
    expect(once).toContain("from './patches-editor.js?v=abc1234'");
    expect(once).toContain("from './config-editor.js?v=abc1234'");
    expect(once).toContain("from './validate.js?v=abc1234'");
    expect(stampJsImports(once, 'abc1234')).toBe(once);
  });

  test('stampUiAssets updates files in place and rejects blank versions', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amb-stamp-'));
    try {
      fs.mkdirSync(path.join(dir, 'assets'));
      fs.writeFileSync(path.join(dir, 'index.html'), '<link rel="stylesheet" href="assets/app.css" />');
      fs.writeFileSync(path.join(dir, 'assets', 'app.js'), "import { a } from './auth.js';\n");
      fs.writeFileSync(path.join(dir, 'assets', 'auth.js'), 'export const a = 1;\n');

      const res = stampUiAssets({ uiDir: dir, version: 'deadbee' });
      expect(res.htmlUpdated).toBe(true);
      expect(res.jsFilesUpdated).toEqual(['app.js']);
      expect(fs.readFileSync(path.join(dir, 'index.html'), 'utf8')).toContain('assets/app.css?v=deadbee');
      expect(fs.readFileSync(path.join(dir, 'assets', 'app.js'), 'utf8')).toContain("./auth.js?v=deadbee");
      expect(() => stampUiAssets({ uiDir: dir, version: '  ' })).toThrow(/non-empty/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
