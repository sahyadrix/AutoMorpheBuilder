'use strict';

const { parsePatchSource } = require('./patch-source');

function plainMarkdown(text) {
  return text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/@/g, '&#64;')
    .replace(/[\\*_[\]~#]/g, '\\$&');
}

function releaseUrl(repo, tag) {
  const source = parsePatchSource(repo);
  const encoded = encodeURIComponent(tag);
  if (source.host === 'gitlab') return `https://gitlab.com/${source.projectPath}/-/releases/${encoded}`;
  const host = source.host === 'codeberg' ? 'codeberg.org' : 'github.com';
  return `https://${host}/${source.projectPath}/releases/tag/${encoded}`;
}

async function buildChangelog(env = process.env) {
  const { PATCH_REPO, PATCH_TAG, EXTRA_PATCH_TAGS } = env;
  if (!PATCH_REPO || !PATCH_TAG) throw new Error('Missing patch repo or patch tag');
  const extras = Object.entries(JSON.parse(EXTRA_PATCH_TAGS || '{}') || {}).filter(([repo]) => repo !== PATCH_REPO);
  const sources = [[PATCH_REPO, PATCH_TAG], ...extras];
  const links = sources.map(([repo, tag]) => `- [${plainMarkdown(repo)} ${plainMarkdown(tag)}](${releaseUrl(repo, tag)})`);
  return ['### Patch changelog', '', ...links].join('\n');
}

if (require.main === module) {
  buildChangelog().then(console.log).catch(() => {
    console.log('### Patch changelog\n\nUpstream release notes unavailable.');
  });
}
