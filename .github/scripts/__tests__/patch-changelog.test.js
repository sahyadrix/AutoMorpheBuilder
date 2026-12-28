'use strict';

/**
 * .github/scripts/__tests__/patch-changelog.test.js
 *
 * Integration tests for the link-only `patch-changelog.js` CLI script.
 *
 * Verifies that:
 *   1. A run with only the primary repo/tag prints its Markdown release link.
 *   2. Extra patch repos from `EXTRA_PATCH_TAGS` are included as links while
 *      duplicate entries for the primary repo are ignored.
 */

/* ------------------------------------------------------------------ */
/* Imports and test helper                                             */
/* ------------------------------------------------------------------ */

const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Absolute path to the script under test.
const script = path.resolve(__dirname, '../patch-changelog.js');

/**
 * Execute `patch-changelog.js` in a child Node process with fixed primary
 * repo/tag env vars and the supplied `EXTRA_PATCH_TAGS` JSON string.
 */
function run(extraTags = '{}') {
  return spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATCH_REPO: 'owner/patches',
      PATCH_TAG: 'v1.2.3',
      EXTRA_PATCH_TAGS: extraTags,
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
  const result = run(JSON.stringify({ 'owner/patches': 'v9.9.9', 'extra/repo': 'v9.0.0' }));
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(
    '[extra/repo v9.0.0](https://github.com/extra/repo/releases/tag/v9.0.0)',
  );
  expect(result.stdout).not.toContain('v9.9.9');
});
