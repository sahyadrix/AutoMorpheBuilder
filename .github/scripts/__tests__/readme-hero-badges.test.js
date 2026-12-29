'use strict';

/**
 * Regression guards for the adaptive light/dark hero Shields.io badges at the
 * top of `README.md` (CI, CodeQL, Build, Pages, License, Stars, Forks).
 */

const fs = require('node:fs');
const path = require('node:path');

const README_PATH = path.resolve(__dirname, '../../../README.md');

const EXPECTED_BADGES = [
  { alt: 'CI', needle: 'ci.yml' },
  { alt: 'CodeQL', needle: 'codeql.yml' },
  { alt: 'Build', needle: 'morphe-build.yml' },
  { alt: 'Pages', needle: 'pages.yml' },
  { alt: 'License: GPL-3.0', needle: 'license-GPL--3.0' },
  { alt: 'GitHub stars', needle: '/github/stars/' },
  { alt: 'GitHub forks', needle: '/github/forks/' },
];

describe('README hero badges', () => {
  const readme = fs.readFileSync(README_PATH, 'utf8');
  const pictureBlocks = readme.match(/<picture>[\s\S]*?<\/picture>/g) || [];

  test('removes legacy flat-square hero badges', () => {
    expect(readme).not.toContain('style=flat-square');
  });

  test('renders all 7 live badges with adaptive dark and light sources', () => {
    expect(pictureBlocks.length).toBeGreaterThanOrEqual(EXPECTED_BADGES.length);

    for (const badge of EXPECTED_BADGES) {
      const block = pictureBlocks.find((b) => b.includes(`alt="${badge.alt}"`));
      expect(block).toBeDefined();
      expect(block).toContain(badge.needle);
      expect(block).toContain('style=flat');
      expect(block).toMatch(/prefers-color-scheme:\s*dark[^>]*labelColor=0f172a/);
      expect(block).toMatch(/prefers-color-scheme:\s*light[^>]*labelColor=e2e8f0/);
      expect(block).toContain('&amp;logo=');
      expect(block).toContain('&amp;logoColor=');
    }
  });
});
