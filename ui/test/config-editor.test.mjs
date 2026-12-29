import test from 'node:test';
import assert from 'node:assert/strict';
import { countOverrides, countAdvanced } from '../assets/config-editor.js';

test('countOverrides counts only configured optional APK source overrides', () => {
  assert.equal(countOverrides({}), 0);
  assert.equal(countOverrides({ apkmirror_path: 'google-inc/youtube', apkpure_url: '' }), 1);
  assert.equal(countOverrides({
    apkmirror_path: 'a/b',
    apkpure_url: 'https://apkpure.com/x',
    uptodown_url: 'https://x.en.uptodown.com/android',
    apkcombo_url: 'https://apkcombo.com/x',
  }), 4);
});

test('countAdvanced counts additional_patch_repos, extra_patches, and patch_options', () => {
  assert.equal(countAdvanced({ name: 'demo', repo: 'o/r', branch: 'main' }), 0);
  assert.equal(countAdvanced({
    additional_patch_repos: ['o/other'],
    patch_options: { Theme: { dark: true } },
  }), 2);
  assert.equal(countAdvanced({
    additional_patch_repos: ['o/other'],
    extra_patches: { 'o/x': ['P'] },
    patch_options: { P: { k: 'v' } },
  }), 3);
});
