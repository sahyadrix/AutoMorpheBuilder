'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.resolve(__dirname, '../patch-changelog.js');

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

test('outputs link to the built upstream patch tag only', () => {
  const result = run();
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('### Patch changelog');
  expect(result.stdout).toContain('[owner/patches v1.2.3](https://github.com/owner/patches/releases/tag/v1.2.3)');
});

test('includes links for resolved extra patch tags without duplicating primary repo', () => {
  const result = run(JSON.stringify({ 'owner/patches': 'v9.9.9', 'extra/repo': 'v9.0.0' }));
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('[extra/repo v9.0.0](https://github.com/extra/repo/releases/tag/v9.0.0)');
  expect(result.stdout).not.toContain('v9.9.9');
});
