'use strict';

jest.mock('../../../src/download/config', () => ({
  loadConfig: jest.fn(() => ({
    patch_repos: {
      'com.soosu.notialarm': {
        name: 'notialarm',
        apkcube_url: 'https://apkcube.com/app/com.soosu.notialarm/',
      },
      'com.example.plain': {
        name: 'plain',
      },
    },
  })),
}));

const {
  getApkcubeUrl,
  buildAppBaseUrl,
  parseSearchBaseUrl,
} = require('../apkcube-downloader');

describe('apkcube-downloader', () => {
  test('getApkcubeUrl and buildAppBaseUrl honor optional config override', () => {
    expect(getApkcubeUrl('com.soosu.notialarm')).toBe('https://apkcube.com/app/com.soosu.notialarm/');
    expect(buildAppBaseUrl('com.soosu.notialarm')).toBe('https://apkcube.com/app/com.soosu.notialarm');
    expect(getApkcubeUrl('com.example.plain')).toBeNull();
    expect(buildAppBaseUrl('com.example.plain')).toBe('https://apkcube.com/com.example.plain');
  });

  test('parseSearchBaseUrl selects matching app and rejects unrelated/nav links', () => {
    const html = `
      <nav>
        <a href="/category/tools">Tools</a>
        <a href="/search?q=capcut">CapCut</a>
        <a href="/app/com.other.trending">Trending App</a>
      </nav>
      <main>
        <a href="/app/com.soosu.notialarm">NotiAlarm</a>
      </main>
    `;
    expect(parseSearchBaseUrl(html, 'com.soosu.notialarm')).toBe('https://apkcube.com/app/com.soosu.notialarm');
    expect(parseSearchBaseUrl(html, 'eu.duong.imagedatefixer')).toBeNull();
    expect(parseSearchBaseUrl(html, 'com.soosu.notialarm', {
      excludeUrl: 'https://apkcube.com/app/com.soosu.notialarm',
    })).toBeNull();
  });
});
