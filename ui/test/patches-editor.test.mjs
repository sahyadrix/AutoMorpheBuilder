import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getExtraPatchesList,
  hasPlayStoreBlocker,
  sortPatchAppEntries,
  matchesPatchFilter,
} from '../assets/patches-editor.js';

test('sortPatchAppEntries matches ConfigEditor alphabetical display_name || name || pkg order', () => {
  const entries = [
    { repo: 'z/repo', pkg: 'com.youtube', patches: {}, appConfig: { display_name: 'YouTube' } },
    { repo: 'a/repo', pkg: 'com.action', patches: {}, appConfig: { display_name: 'Action Notch' } },
    { repo: 'b/repo', pkg: 'com.albo', patches: {}, appConfig: { name: 'albo' } },
    { repo: 'c/repo', pkg: 'com.fallback', patches: {}, appConfig: null },
  ];
  const sorted = sortPatchAppEntries(entries).map((e) => e.pkg);
  assert.deepEqual(sorted, ['com.action', 'com.albo', 'com.fallback', 'com.youtube']);
});

test('getExtraPatchesList flattens extra_patches entries cleanly', () => {
  assert.deepEqual(getExtraPatchesList(null), []);
  assert.deepEqual(getExtraPatchesList({ extra_patches: { 'MorpheApp/morphe-patches': ['Disable Play Store updates', '  '] } }), [
    { repo: 'MorpheApp/morphe-patches', name: 'Disable Play Store updates' },
  ]);
});

test('hasPlayStoreBlocker respects both primary patches and extra_patches', () => {
  assert.equal(hasPlayStoreBlocker({}, null), false);
  assert.equal(hasPlayStoreBlocker({ 'Disable Play Store updates': false }, null), false);
  assert.equal(hasPlayStoreBlocker({ 'Disable Play Store updates': true }, null), true);
  assert.equal(hasPlayStoreBlocker({ 'Change version code': true }, null), true);
  assert.equal(
    hasPlayStoreBlocker({}, { extra_patches: { 'MorpheApp/morphe-patches': ['Disable Play Store updates'] } }),
    true,
  );
});

test('matchesPatchFilter combines status (all/on/off) and text search', () => {
  assert.equal(matchesPatchFilter(true, 'all', 'hide ads', ''), true);
  assert.equal(matchesPatchFilter(false, 'all', 'hide ads', ''), true);
  assert.equal(matchesPatchFilter(true, 'on', 'hide ads', ''), true);
  assert.equal(matchesPatchFilter(false, 'on', 'hide ads', ''), false);
  assert.equal(matchesPatchFilter(false, 'off', 'hide ads', ''), true);
  assert.equal(matchesPatchFilter(true, 'off', 'hide ads', ''), false);
  assert.equal(matchesPatchFilter(false, 'off', 'hide ads banner', 'ads'), true);
  assert.equal(matchesPatchFilter(false, 'off', 'hide ads banner', 'music'), false);
});
