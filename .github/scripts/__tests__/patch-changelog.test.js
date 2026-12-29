'use strict';

/**
 * .github/scripts/__tests__/patch-changelog.test.js
 *
 * Integration tests for the link-only `patch-changelog.js` CLI script.
 *
 * Verifies that:
 *   1. A run with only the primary repo/tag prints its GitHub release link.
 *   2. Extra patch repos from `EXTRA_PATCH_TAGS` are included as links while
 *      duplicate entries for the primary repo are ignored.
 *   3. GitLab and Codeberg URLs use the correct release-tag path format.
 *   4. Special Markdown/HTML characters and `@mentions` are escaped safely.
 *   5. Missing required env vars emit the safe fallback message without failing.
 */

/* ------------------------------------------------------------------ */
/* Imports and test helper                                             */
/* ------------------------------------------------------------------ */

const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Absolute path to the script under test.
const script = path.resolve(__dirname, '../patch-changelog.js');

/**
 * Execute `patch-changelog.js` in a child Node process with the supplied
 * environment overrides.
 */
function run(envOverrides = {}) {
  return spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATCH_REPO: 'owner/patches',
      PATCH_TAG: 'v1.2.3',
      EXTRA_PATCH_TAGS: '{}',
      ...envOverrides,
    },
  });
}

/* ------------------------------------------------------------------ */
/* Test cases                                                          */
/* ------------------------------------------------------------------ */

// Primary repo only: output heading and link to the exact built tag.
test('outputs link to the built upstream patch tag only', () => {
  const result = run();
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('### Patch changelog');
  expect(result.stdout).toContain(
    '[owner/patches v1.2.3](https://github.com/owner/patches/releases/tag/v1.2.3)',
  );
});

// Primary + extra repos: keep extra repo links and drop duplicate primary repo entries.
test('includes links for resolved extra patch tags without duplicating primary repo', () => {
  const result = run({
    EXTRA_PATCH_TAGS: JSON.stringify({ 'owner/patches': 'v9.9.9', 'extra/repo': 'v9.0.0' }),
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(
    '[extra/repo v9.0.0](https://github.com/extra/repo/releases/tag/v9.0.0)',
  );
  expect(result.stdout).not.toContain('v9.9.9');
});

// GitLab and Codeberg hosts use `gitlab:` / `codeberg:` shorthand and distinct release paths.
test('formats GitLab and Codeberg release URLs correctly', () => {
  const result = run({
    PATCH_REPO: 'gitlab:group/sub/patches',
    PATCH_TAG: 'v2.0.0',
    EXTRA_PATCH_TAGS: JSON.stringify({
      'codeberg:cb-owner/cb-patches': 'v3.1.0',
    }),
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(
    '(https://gitlab.com/group/sub/patches/-/releases/v2.0.0)',
  );
  expect(result.stdout).toContain(
    '(https://codeberg.org/cb-owner/cb-patches/releases/tag/v3.1.0)',
  );
});

// Escapes Markdown formatting, HTML tags, and `@mentions` in the visible link label.
// Note: `plainMarkdown` runs `@ -> &#64;` before escaping `#`, so the label emits `&\#64;`.
test('escapes Markdown, HTML, and @mentions in rendered link labels', () => {
  const result = run({
    PATCH_TAG: 'v1.0-**bold**-<x>-@user',
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('[owner/patches v1.0-bold-&lt;x&gt;-&\\#64;user]');
  expect(result.stdout).not.toContain('[owner/patches v1.0-**bold**');
  expect(result.stdout).not.toContain('<x>');
  expect(result.stdout).not.toContain('@user');
});

// Missing PATCH_REPO or PATCH_TAG prints the fallback notice and exits cleanly.
test('prints safe fallback message when required env vars are missing', () => {
  const result = run({ PATCH_REPO: '', PATCH_TAG: '' });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('Upstream release notes unavailable.');
});
