import test from 'node:test';
import assert from 'node:assert/strict';
import { compactPatchesList, analyzeAppPatches } from '../assets/patch-meta.js';

test('compactPatchesList normalizes universal and app-specific patches with options', () => {
  const meta = compactPatchesList({
    patches: [
      {
        name: 'Disable Play Store updates',
        description: 'Blocks updates',
        default: false,
        compatiblePackages: null,
        options: [],
      },
      {
        name: 'GmsCore support',
        description: 'MicroG support',
        default: true,
        compatiblePackages: [{ packageName: 'org.kustom.widget' }],
        options: [{ key: 'microGVersion', title: 'MicroG version', default: '8', values: { 'MicroG 7': '7', 'MicroG 8': '8' } }],
      },
    ],
  }, 'v1.117.0');

  assert.equal(meta.tag, 'v1.117.0');
  assert.equal(meta.patches['Disable Play Store updates'].universal, true);
  assert.equal(meta.patches['GmsCore support'].packages[0], 'org.kustom.widget');
  assert.equal(meta.patches['GmsCore support'].options[0].key, 'microGVersion');
});

test('analyzeAppPatches flags conflicting Maps microG patches and root-only on cloned app', () => {
  const result = analyzeAppPatches({
    repo: 'bearinmindcat/morphe-patches',
    pkg: 'org.ungoogled.android.apps.maps.microg',
    appConfig: { source_package: 'com.google.android.apps.maps' },
    patchToggles: { 'Add microG-RE support': true, 'Add original microG support': true },
  });
  assert.equal(result.warnings.filter((w) => w.kind === 'error').length, 2);
});

test('analyzeAppPatches flags duplicate Play Store blockers and unnecessary shield on clones', () => {
  const dup = analyzeAppPatches({
    repo: 'heval99/Heval-Morphe-Patches',
    pkg: 'com.truecaller',
    appConfig: { extra_patches: { 'MorpheApp/morphe-patches': ['Disable Play Store updates'] } },
    patchToggles: { 'Change version code': true },
  });
  assert.ok(dup.warnings.some((w) => w.kind === 'error' && /Duplicate Play Store update blocker/.test(w.message)));

  const cloned = analyzeAppPatches({
    repo: 'k4z3x0r/kazexor-patches',
    pkg: 'com.google.android.apps.photos.x0r',
    appConfig: { source_package: 'com.google.android.apps.photos' },
    patchToggles: { 'Photos Play Store update shield': true },
  });
  assert.ok(cloned.warnings.some((w) => w.kind === 'info' && /unnecessary/.test(w.message)));
});

test('analyzeAppPatches catches invalid patch_options keys and suggests pinning MicroG 8', () => {
  const meta = compactPatchesList({
    patches: [
      {
        name: 'GmsCore support',
        default: true,
        compatiblePackages: [{ packageName: 'org.kustom.widget' }],
        options: [{ key: 'microGVersion', values: { 'MicroG 7': '7', 'MicroG 8': '8' } }],
      },
    ],
  }, 'v1.117.0');

  const missingPin = analyzeAppPatches({
    repo: 'hxreborn/morphe-patches',
    pkg: 'org.kustom.widget',
    appConfig: {},
    patchToggles: { 'GmsCore support': true },
    meta,
  });
  assert.deepEqual(missingPin.microgSuggestion, {
    patchName: 'GmsCore support',
    key: 'microGVersion',
    value: '8',
  });

  const badOpt = analyzeAppPatches({
    repo: 'SysAdminDoc/Hushfacebook',
    pkg: 'com.facebook.katana',
    appConfig: { patch_options: { 'GmsCore support': { gmsCoreVendorGroupId: 'app.morphe' } } },
    patchToggles: { 'GmsCore support': true },
    meta,
  });
  assert.ok(badOpt.warnings.some((w) => w.kind === 'error' && /gmsCoreVendorGroupId/.test(w.message)));
});
