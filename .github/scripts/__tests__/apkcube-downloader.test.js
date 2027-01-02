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
  extractFinalDownloadUrl,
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

  test('extractFinalDownloadUrl handles anchors, data attrs, meta refresh, and script JSON', () => {
    expect(extractFinalDownloadUrl('<a href="https://cdn.example/app.apks?t=1">Get</a>'))
      .toBe('https://cdn.example/app.apks?t=1');
    expect(extractFinalDownloadUrl('<button data-download-url="https://cdn.example/file.xapk">Go</button>'))
      .toBe('https://cdn.example/file.xapk');
    expect(extractFinalDownloadUrl('<meta http-equiv="refresh" content="0;url=https://cdn.example/meta.apk">'))
      .toBe('https://cdn.example/meta.apk');
    expect(extractFinalDownloadUrl('<script>const u = "https:\\/\\/cdn.example\\/pkg.apks?sig=abc";</script>'))
      .toBe('https://cdn.example/pkg.apks?sig=abc');
    // Must accept signed files.apkcf.com/f/... CDN URLs whose extension is in `d=` query param.
    const apkcfUrl = 'https://files.apkcf.com/f/uGvIl1tpz-jmtAVueGehqZsOS7kOgQBNNE2ddjtS9YvtEKN_CN099Q?e=1798904058&d=attachment%3B+filename%3D%22NotiAlarm-Smart-Alert-Filter_1.3.56_apkcube.apks%22&t=application%2Foctet-stream';
    expect(extractFinalDownloadUrl(`<a href="${apkcfUrl.replace(/&/g, '&amp;')}">Download</a>`))
      .toBe(apkcfUrl);
    expect(extractFinalDownloadUrl(`<script>window.dl = "${apkcfUrl.replace(/\//g, '\\/')}";</script>`))
      .toBe(apkcfUrl);
    // Must not falsely match hostname prefixes like `https://icons.apk` from `icons.apkcube.com`.
    expect(extractFinalDownloadUrl('<script>const icon = "https://icons.apkcube.com/app.png";</script>'))
      .toBe('');
    expect(extractFinalDownloadUrl('<a href="https://icons.apkcube.com/app.apk">Icon</a>'))
      .toBe('');
    expect(extractFinalDownloadUrl('<html><body>No link</body></html>')).toBe('');
  });
});
