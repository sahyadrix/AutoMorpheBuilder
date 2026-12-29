import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig, validatePatches } from '../assets/validate.js';

function config(app = {}) {
  return {
    cli: { repo: 'MorpheApp/morphe-desktop', branch: 'main' },
    honor_patch_opt_ins: true,
    patch_repos: {
      'org.Example.app': { name: 'sample', repo: 'gitlab:group/project', branch: 'main', ...app },
    },
  };
}

test('Builder settings work without APKMirror and with mixed-case package IDs', () => {
  const result = validateConfig(config({
    min_sdk: 30,
    extra_patches: { 'owner/repo': ['Another patch'] },
    patch_options: { Theme: { color: 'blue', size: 2.5, dark: false, count: 0 } },
  }));
  assert.deepEqual(result.errors, []);
  assert.deepEqual(validatePatches({ 'gitlab:group/project': { 'org.Example.app': { Theme: true } } }).errors, []);
});

test('optional source URL overrides accept https:// and reject invalid/http values', () => {
  const valid = validateConfig(config({
    apkpure_url: 'https://apkpure.com/example/org.Example.app',
    uptodown_url: 'https://example.en.uptodown.com/android',
    apkcombo_url: 'https://apkcombo.com/example/org.Example.app',
  }));
  assert.deepEqual(valid.errors, []);

  for (const field of ['apkpure_url', 'uptodown_url', 'apkcombo_url']) {
    for (const bad of ['', 'http://example.com/app', 'not-a-url', 42]) {
      const { errors } = validateConfig(config({ [field]: bad }));
      assert.ok(errors.some((e) => e.path === `patch_repos.org.Example.app.${field}`), `${field}=${bad}`);
    }
  }
});

test('all supported forges work as primary, managed, and named sources', () => {
  const additional_patch_repos = ['owner/patches', 'gitlab:other/sub/project', { repo: 'codeberg:owner/extra', branch: 'dev' }];
  assert.deepEqual(validateConfig(config({ additional_patch_repos })).errors, []);
  for (const repo of ['codeberg:owner/primary', 'gitlab:group/sub/project']) {
    assert.deepEqual(validateConfig(config({ repo, extra_patches: { 'gitlab:other/sub/project': ['A'], 'codeberg:owner/extra': ['B'] } })).errors, []);
    assert.deepEqual(validatePatches({ [repo]: { 'org.Example.app': { Theme: true } } }).errors, []);
  }
});

test('managed bundles reject duplicates and named extras', () => {
  assert.deepEqual(validateConfig(config({ additional_patch_repos: [
    { repo: 'owner/patches', branch: 'dev' }, { repo: 'gitlab:other/project', branch: 'main' },
  ] })).errors, []);
  for (const app of [
    { additional_patch_repos: [] },
    { additional_patch_repos: ['gitlab:GROUP/project'] },
    { additional_patch_repos: ['owner/patches', 'Owner/Patches'] },
    { additional_patch_repos: ['owner/patches', { repo: 'Owner/Patches', branch: 'dev' }] },
    { additional_patch_repos: [{ repo: 'owner/patches', branch: 'bad branch' }] },
    { additional_patch_repos: ['owner/patches'], extra_patches: { 'owner/repo': ['A'] } },
  ]) assert.equal(validateConfig(config(app)).valid, false);
});

test('parallel variants can share one source package with distinct build keys', () => {
  const cfg = config();
  cfg.patch_repos = Object.fromEntries(['stable', 'dev'].map((channel) => [`org.Example.app.${channel}`, {
    name: `app-${channel}`, repo: 'owner/patches', branch: channel === 'stable' ? 'main' : 'dev', source_package: 'org.Example.app',
  }]));
  assert.deepEqual(validateConfig(cfg).errors, []);
  cfg.patch_repos['org.Example.app.dev'].source_package = 'not/a/package';
  assert.ok(validateConfig(cfg).errors.some(({ path }) => path.endsWith('.source_package')));
});

test('APK version mode is independent of branch and rejects unsupported values', () => {
  assert.equal(validateConfig(config({ branch: 'main', apk_version_mode: 'experimental' })).valid, true);
  assert.equal(validateConfig(config({ branch: 'dev', apk_version_mode: 'recommended' })).valid, true);
  for (const app of [{ apk_version_mode: 'beta' }, { apk_version_mode: null },
    { apk_version_mode: 'experimental', extra_patches: { 'owner/repo': ['A'] } }]) {
    assert.ok(validateConfig(config(app)).errors.some((e) => e.path.endsWith('.apk_version_mode')));
  }
});

test('opt-ins require a boolean', () => {
  assert.equal(validateConfig({ ...config(), honor_patch_opt_ins: 'false' }).valid, false);
});

test('Telegram changelog mode accepts summary and full, but rejects other values', () => {
  for (const mode of ['summary', 'full']) {
    assert.equal(validateConfig({ ...config(), telegram_changelog: mode }).valid, true);
  }
  for (const mode of ['compact', true, null]) {
    const { errors } = validateConfig({ ...config(), telegram_changelog: mode });
    assert.ok(errors.some((e) => e.path === 'telegram_changelog'));
  }
});

test('pin_version accepts dotted, KWGT, and Poweramp formats while rejecting -rc', () => {
  for (const pin of ['24.3', '20.44.38', '3.82b621115', 'build-1035-bundle-play']) {
    assert.equal(validateConfig(config({ pin_version: pin })).valid, true);
  }
  for (const bad of ['20.44.38-rc', '20,44,38', 'latest']) {
    assert.ok(validateConfig(config({ pin_version: bad })).errors.some((e) => e.path.endsWith('.pin_version')));
  }
});
