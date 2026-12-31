'use strict';

// ---------------------------------------------------------------------------
// Locale-split pruning helpers
// ---------------------------------------------------------------------------

/**
 * Strict matcher for language config splits inside XAPK/APKM/APKS bundles
 * (e.g. `split_config.fr.apk`, `config.es.apk`, `splits/config.zh_rCN.apk`).
 * Deliberately rejects ABI (`arm64_v8a`, `armeabi_v7a`, `x86_64`) and DPI
 * (`ldpi`, `mdpi`, `hdpi`, `xhdpi`, `xxhdpi`, `xxxhdpi`, `tvdpi`, `nodpi`) splits.
 */
const LOCALE_SPLIT_RE = /^(?:.*\/)?(?:split_)?config\.([a-z]{2})(?:[_-][a-z0-9]{2,5})?\.apk$/i;

/**
 * Parse `KEEP_LOCALES` env string into a lowercase Set of 2-letter language codes.
 * Defaults to `{'en'}`. Returns `null` when set to `'all'` or `'*'` (keep everything).
 *
 * @param {string} [raw]
 * @returns {Set<string>|null}
 */
function parseKeepLocales(raw) {
  const value = (raw === undefined || raw === null || String(raw).trim() === '')
    ? 'en'
    : String(raw).trim().toLowerCase();

  if (value === 'all' || value === '*') return null;

  const codes = value
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter((s) => /^[a-z]{2}$/.test(s));

  return codes.length > 0 ? new Set(codes) : new Set(['en']);
}

/**
 * Given a list of archive entry paths inside a split bundle, return only the
 * locale config splits whose base 2-letter language code is NOT in `keepLocales`.
 *
 * @param {string[]} entries
 * @param {Set<string>|null} keepLocales
 * @returns {string[]}
 */
function findUnusedLocaleSplits(entries, keepLocales) {
  if (!keepLocales || !Array.isArray(entries)) return [];

  const unused = [];
  for (const entry of entries) {
    const trimmed = String(entry || '').trim();
    const match = trimmed.match(LOCALE_SPLIT_RE);
    if (!match) continue;

    const lang = match[1].toLowerCase();
    if (!keepLocales.has(lang)) unused.push(trimmed);
  }
  return unused;
}

// ---------------------------------------------------------------------------
// APKEditor merge arguments
// ---------------------------------------------------------------------------

/**
 * APKEditor argument list for merging a split package (XAPK/APKM/APKS)
 * into a single APK.
 *
 * Pure function with no I/O, so the flag set is testable without a JVM
 * or a bundle on disk. `download-supported-apk.js`'s
 * `mergeSplitPackageWithApkeditor` spawns `java` with exactly this argv.
 *
 * The merge deliberately does NOT pass `-clean-meta`. That flag deletes
 * the bundle's whole `META-INF` directory before the APK is re-emitted,
 * and the patcher needs it: a patch may read the original APK's
 * metadata. Two patches in `hxreborn/morphe-patches` do, and both fail
 * on a stripped merge:
 *
 *   - `aliexpress/.../SigningDataPatch` reads `META-INF/*.RSA` and
 *     aborts with "Expected one AliExpress signing certificate entry"
 *     when the glob matches nothing. Nine patches depend on it.
 *   - `iiec/.../BypassSignatureCheckPatch` renames `META-INF` and
 *     aborts with "META-INF not found in the input APK".
 *
 * Keeping the directory ships nothing stale. morphe-desktop signs the
 * patched APK, and its signer replaces the v1 signature files, so the
 * output carries only its own `META-INF/<alias>.{SF,RSA}` either way.
 *
 * @param {string} jar    Path to APKEditor.jar.
 * @param {string} input  Path to the split package.
 * @param {string} output Path for the merged APK.
 * @returns {string[]} argv for `java`, excluding the executable itself.
 */
function apkeditorMergeArgs(jar, input, output) {
  return ['-jar', jar, 'm', '-i', input, '-o', output];
}

module.exports = {
  apkeditorMergeArgs,
  parseKeepLocales,
  findUnusedLocaleSplits,
};
