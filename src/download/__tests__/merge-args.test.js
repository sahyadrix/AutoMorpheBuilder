'use strict';

const {
  apkeditorMergeArgs,
  parseKeepLocales,
  findUnusedLocaleSplits,
} = require('../merge-args');

describe('merge-args', () => {
  test('apkeditorMergeArgs builds merge command without -clean-meta', () => {
    expect(apkeditorMergeArgs('APKEditor.jar', 'in.xapk', 'out.apk')).toEqual([
      '-jar', 'APKEditor.jar', 'm', '-i', 'in.xapk', '-o', 'out.apk',
    ]);
  });

  test('parseKeepLocales defaults to en, supports lists, and disables on all/*', () => {
    expect([...parseKeepLocales(undefined)]).toEqual(['en']);
    expect([...parseKeepLocales('')]).toEqual(['en']);
    expect([...parseKeepLocales('en, hi')]).toEqual(['en', 'hi']);
    expect([...parseKeepLocales('invalid')]).toEqual(['en']);
    expect(parseKeepLocales('all')).toBeNull();
    expect(parseKeepLocales('*')).toBeNull();
  });

  test('findUnusedLocaleSplits removes only non-kept language splits', () => {
    const entries = [
      'base.apk',
      'split_config.en.apk',
      'split_config.fr.apk',
      'config.es.apk',
      'splits/config.zh_rCN.apk',
      'split_config.hi.apk',
      'split_config.arm64_v8a.apk',
      'split_config.armeabi_v7a.apk',
      'split_config.x86_64.apk',
      'split_config.xxxhdpi.apk',
      'split_config.xhdpi.apk',
      'split_config.tvdpi.apk',
      'split_feature_ai.apk',
    ];
    expect(findUnusedLocaleSplits(entries, new Set(['en', 'hi']))).toEqual([
      'split_config.fr.apk',
      'config.es.apk',
      'splits/config.zh_rCN.apk',
    ]);
    expect(findUnusedLocaleSplits(entries, null)).toEqual([]);
    expect(findUnusedLocaleSplits(null, new Set(['en']))).toEqual([]);
  });
});
