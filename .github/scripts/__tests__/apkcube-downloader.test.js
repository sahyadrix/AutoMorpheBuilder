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
  findVersionDownloadUrl,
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

  test('findVersionDownloadUrl matches /old-versions rows with version pages or direct links', () => {
    const oldVersionsHtml = `
      <div class="version-row">
        <span>NotiAlarm: Smart Alert Filter 1.3.58 (350103265)</span>
        <a href="/notialarm-smart-alert-filter/com.soosu.notialarm/1.3.58">Download</a>
      </div>
      <div class="version-row">
        <span>NotiAlarm: Smart Alert Filter 1.3.56 (350103263)</span>
        <a href="/notialarm-smart-alert-filter/com.soosu.notialarm/1.3.56">Download</a>
      </div>
      <a href="/notialarm-smart-alert-filter/com.soosu.notialarm/old-versions">Old versions</a>
    `;
    expect(findVersionDownloadUrl(oldVersionsHtml, '1.3.56'))
      .toBe('https://apkcube.com/notialarm-smart-alert-filter/com.soosu.notialarm/1.3.56');
    expect(findVersionDownloadUrl(oldVersionsHtml, '1.3.55')).toBe('');
  });
});
