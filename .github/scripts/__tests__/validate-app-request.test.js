'use strict';

const {
  parseIssueForm,
  normalizePatchRepo,
  normalizeApkmirrorPath,
  evaluateAppRequest,
} = require('../validate-app-request');

describe('validate-app-request', () => {
  test('parseIssueForm treats _No response_ as blank', () => {
    const parsed = parseIssueForm('### App name\n\nDemo\n\n### APKMirror URL (optional)\n\n_No response_\n');
    expect(parsed['App name']).toBe('Demo');
    expect(parsed['APKMirror URL (optional)']).toBe('');
  });

  test('normalizePatchRepo supports GitHub, GitLab, and Codeberg URLs', () => {
    expect(normalizePatchRepo('https://github.com/MorpheApp/morphe-patches')).toEqual({
      repo: 'MorpheApp/morphe-patches',
      warning: null,
    });
    expect(normalizePatchRepo('https://gitlab.com/group/sub/patches.git')).toEqual({
      repo: 'gitlab:group/sub/patches',
      warning: null,
    });
    expect(normalizePatchRepo('https://codeberg.org/dev/patches/')).toEqual({
      repo: 'codeberg:dev/patches',
      warning: null,
    });
    expect(normalizePatchRepo('https://example.com/foo/bar').repo).toBe('');
  });

  test('normalizeApkmirrorPath extracts vendor/app slug from URL', () => {
    expect(normalizeApkmirrorPath('https://www.apkmirror.com/apk/google-inc/youtube/')).toBe('google-inc/youtube');
    expect(normalizeApkmirrorPath('http://apkmirror.com/apk/google-inc/youtube/')).toBe('');
  });

  test('rejects app request when all 5 APK source URLs are blank', () => {
    const body = [
      '### App name\n\nDemo App',
      '### Android package name (applicationId)\n\ncom.example.demo',
      '### Google Play Store URL\n\nhttps://play.google.com/store/apps/details?id=com.example.demo',
      '### Patch repository URL (GitHub, GitLab, or Codeberg)\n\nhttps://github.com/owner/patches',
      '### APKMirror URL (optional)\n\n_No response_',
      '### APKPure URL (optional)\n\n_No response_',
      '### Uptodown URL (optional)\n\n',
      '### APKCombo URL (optional)\n\n_No response_',
      '### APKCube URL (optional)\n\n_No response_',
    ].join('\n\n');

    const res = evaluateAppRequest(body);
    expect(res.valid).toBe(false);
    expect(res.reason).toBe('no-sources');
    expect(res.comment).toContain('needs-info');
  });

  test('produces ready-to-paste config.json snippet when valid', () => {
    const body = [
      '### App name\n\nDemo App',
      '### Android package name (applicationId)\n\ncom.example.demo',
      '### Google Play Store URL\n\nhttps://play.google.com/store/apps/details?id=com.example.demo',
      '### Patch repository URL (GitHub, GitLab, or Codeberg)\n\nhttps://github.com/owner/patches',
      '### Patch repository branch\n\nmain',
      '### Patch selection\n\nUse upstream default patches',
      '### APKMirror URL (optional)\n\nhttps://www.apkmirror.com/apk/example/demo-app/',
      '### Uptodown URL (optional)\n\nhttps://demo-app.en.uptodown.com/android',
    ].join('\n\n');

    const res = evaluateAppRequest(body);
    expect(res.valid).toBe(true);
    expect(res.sourceCount).toBe(2);
    expect(JSON.parse(res.snippet)).toEqual({
      'com.example.demo': {
        name: 'demo-app',
        display_name: 'Demo App',
        repo: 'owner/patches',
        branch: 'main',
        apkmirror_path: 'example/demo-app',
        uptodown_url: 'https://demo-app.en.uptodown.com/android',
      },
    });
  });
});
