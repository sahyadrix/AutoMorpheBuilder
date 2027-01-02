/**
 * @file patch-meta.js
 * @description
 * Fetches, caches, and analyzes upstream `patches-list.json` metadata for
 * GitHub patch repositories so the UI can show inline descriptions, defaults,
 * option hints, and conflict/optimization guards before committing.
 *
 * Caching:
 *   Stores parsed compact metadata in `localStorage` under `amb-ui-meta:<repo>`
 *   for 6 hours to keep reloads instant and avoid hitting GitHub API rate limits.
 */

// ---------------------------------------------------------------------------
// 1. Constants & Cache Helpers
// ---------------------------------------------------------------------------

const CACHE_PREFIX = 'amb-ui-meta:';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

/** @constant {Set<string>} Patches that block Play Store updates (overlapping). */
export const PLAY_STORE_SHIELD_NAMES = new Set([
  'disable play store updates',
  'change version code',
  'photos play store update shield',
]);

function readCache(repo) {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + repo);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.ts !== 'number' || !parsed.data) return null;
    if (Date.now() - parsed.ts > CACHE_TTL_MS) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function writeCache(repo, data) {
  try {
    localStorage.setItem(CACHE_PREFIX + repo, JSON.stringify({ ts: Date.now(), data }));
  } catch {
    // Ignore storage quota errors; metadata still works in-memory.
  }
}

// ---------------------------------------------------------------------------
// 2. Metadata Normalization & Fetching
// ---------------------------------------------------------------------------

/**
 * Compact raw upstream `patches-list.json` into a fast lookup object keyed by
 * patch name and package ID.
 *
 * @param {object|Array<object>} rawJson
 * @param {string} tag
 * @returns {{ tag: string, patches: Record<string, object> }}
 */
export function compactPatchesList(rawJson, tag = '') {
  const list = Array.isArray(rawJson) ? rawJson : (Array.isArray(rawJson?.patches) ? rawJson.patches : []);
  const patches = {};

  for (const p of list) {
    if (!p || typeof p.name !== 'string' || !p.name) continue;
    const universal = p.compatiblePackages === null;
    const packages = [];
    if (Array.isArray(p.compatiblePackages)) {
      for (const c of p.compatiblePackages) {
        const pkg = typeof c === 'string' ? c : (c?.packageName || c?.name);
        if (pkg) packages.push(pkg);
      }
    } else if (p.compatiblePackages && typeof p.compatiblePackages === 'object') {
      packages.push(...Object.keys(p.compatiblePackages));
    }

    const options = Array.isArray(p.options)
      ? p.options
        .filter((o) => o && typeof o.key === 'string')
        .map((o) => ({
          key: o.key,
          title: o.title || o.key,
          default: o.default,
          type: o.type || '',
          values: o.values && typeof o.values === 'object' ? o.values : null,
        }))
      : [];

    const entry = {
      name: p.name,
      description: typeof p.description === 'string' ? p.description : '',
      default: Boolean(p.default ?? p.use ?? false),
      universal,
      packages,
      options,
    };

    // Prefer keeping the broadest entry if a patch name appears twice across packages.
    const existing = patches[p.name];
    if (!existing) {
      patches[p.name] = entry;
    } else {
      existing.packages = [...new Set([...existing.packages, ...entry.packages])];
      if (!existing.description && entry.description) existing.description = entry.description;
      if (entry.universal) existing.universal = true;
      if (!existing.options.length && entry.options.length) existing.options = entry.options;
    }
  }

  return { tag, patches };
}

/**
 * Fetch compact `patches-list.json` metadata for a GitHub `owner/repo` source.
 * Non-GitHub (`gitlab:`, `codeberg:`) repos return `null` cleanly.
 *
 * @param {string} repo
 * @param {object} [opts={}]
 * @param {boolean} [opts.force=false] Bypass cache.
 * @param {string|null} [opts.token=null] Optional GitHub token for higher rate limit.
 * @param {Function} [opts.fetchImpl=fetch]
 * @returns {Promise<{ tag: string, patches: Record<string, object> }|null>}
 */
export async function fetchRepoPatchMeta(repo, opts = {}) {
  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return null;
  if (!opts.force) {
    const cached = readCache(repo);
    if (cached) return cached;
  }

  const fetchImpl = opts.fetchImpl || fetch;
  const apiHeaders = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
  };

  let tag = 'HEAD';
  let assetUrl = null;
  try {
    const relRes = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, { headers: apiHeaders });
    if (relRes.ok) {
      const rel = await relRes.json();
      if (rel?.tag_name) tag = rel.tag_name;
      const asset = Array.isArray(rel?.assets)
        ? rel.assets.find((a) => a.name === 'patches-list.json')
        : null;
      if (asset?.browser_download_url) assetUrl = asset.browser_download_url;
    }
  } catch {
    // Fall back to raw HEAD if releases lookup fails.
  }

  const candidates = [
    `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(tag)}/patches-list.json`,
    ...(tag !== 'HEAD' ? [`https://raw.githubusercontent.com/${repo}/HEAD/patches-list.json`] : []),
    ...(assetUrl ? [assetUrl] : []),
  ];

  for (const url of candidates) {
    try {
      const res = await fetchImpl(url, { redirect: 'follow' });
      if (!res.ok) continue;
      const json = await res.json();
      const compact = compactPatchesList(json, tag);
      writeCache(repo, compact);
      return compact;
    } catch {
      // Try next candidate URL.
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// 3. Conflict, Option & MicroG-8 Analyzer (Pure Logic)
// ---------------------------------------------------------------------------

/**
 * Analyze one app's toggles and optional `config.json` entry against upstream
 * metadata to surface conflicts, invalid options, and MicroG 8 hints.
 *
 * @param {object} input
 * @param {string} input.repo
 * @param {string} input.pkg
 * @param {object|null} [input.appConfig=null] Matching entry from `config.json`.
 * @param {Record<string, boolean>} input.patchToggles Toggles from `patches.json`.
 * @param {{ tag: string, patches: Record<string, object> }|null} [input.meta=null]
 * @returns {{ warnings: Array<{ kind: string, message: string }>, microgSuggestion: { patchName: string, key: string, value: string }|null }}
 */
export function analyzeAppPatches({ appConfig = null, patchToggles = {}, meta = null }) {
  const warnings = [];
  let microgSuggestion = null;

  const isEnabled = (name) => patchToggles[name] === true;
  const enabledNames = Object.keys(patchToggles).filter((k) => patchToggles[k] === true);
  const isCloned = Boolean(appConfig && typeof appConfig.source_package === 'string' && appConfig.source_package);

  // 1. Conflicting Maps microG patches
  if (isEnabled('Add microG-RE support') && isEnabled('Add original microG support')) {
    warnings.push({
      kind: 'error',
      message: 'Both "Add microG-RE support" and "Add original microG support" are enabled. Pick only one (microG-RE for non-root MicroG 8/7; original only for root signature-spoofed ROMs).',
    });
  }

  // 2. Root-only original microG on a cloned variant
  if (isCloned && isEnabled('Add original microG support')) {
    warnings.push({
      kind: 'error',
      message: '"Add original microG support" keeps the stock package name and conflicts with cloned source_package builds. Use "Add microG-RE support" instead.',
    });
  }

  // 3. Play Store update blockers on cloned apps (unnecessary)
  const enabledShields = enabledNames.filter((n) => PLAY_STORE_SHIELD_NAMES.has(n.toLowerCase()));
  const extraShieldNames = appConfig?.extra_patches
    ? Object.values(appConfig.extra_patches).flatMap((list) =>
      Array.isArray(list)
        ? list.map((p) => String(p)).filter((p) => PLAY_STORE_SHIELD_NAMES.has(p.toLowerCase()))
        : [])
    : [];

  if (isCloned && (enabledShields.length > 0 || extraShieldNames.length > 0)) {
    const names = [...enabledShields, ...extraShieldNames.map((n) => `extra_patches: ${n}`)];
    warnings.push({
      kind: 'info',
      message: `This build is cloned (source_package is set), so the Play Store won't overwrite it — ${names.join(', ')} is unnecessary.`,
    });
  }

  // 4. Duplicate Play Store update blockers (built-in + extra_patches)
  if (extraShieldNames.length > 0 && enabledShields.length > 0) {
    warnings.push({
      kind: 'error',
      message: `Duplicate Play Store update blocker: ${enabledShields.join(', ')} is already enabled in patches.json alongside extra_patches "${extraShieldNames.join(', ')}". Remove one to avoid conflicts.`,
    });
  } else if (enabledShields.length + extraShieldNames.length > 1) {
    const allShields = [...enabledShields, ...extraShieldNames.map((n) => `extra_patches: ${n}`)];
    warnings.push({
      kind: 'info',
      message: `Multiple Play Store update blockers enabled (${allShields.join(', ')}). Keep only one.`,
    });
  }

  // 5. Upstream metadata checks (invalid patch_options + MicroG 8 pin hint)
  if (meta && meta.patches) {
    const patchOpts = appConfig?.patch_options;
    if (patchOpts && typeof patchOpts === 'object') {
      for (const [patchName, optMap] of Object.entries(patchOpts)) {
        const pMeta = meta.patches[patchName];
        if (!pMeta) {
          warnings.push({
            kind: 'error',
            message: `patch_options references "${patchName}", which was not found in upstream patches-list.json (${meta.tag || 'latest'}).`,
          });
          continue;
        }
        const validKeys = new Set(pMeta.options.map((o) => o.key));
        for (const optKey of Object.keys(optMap || {})) {
          if (!validKeys.has(optKey)) {
            const avail = [...validKeys].join(', ') || 'none';
            warnings.push({
              kind: 'error',
              message: `patch_options["${patchName}"]["${optKey}"] does not exist upstream (available keys: ${avail}).`,
            });
          }
        }
      }
    }

    // Suggest pinning microGVersion = "8" if an enabled patch exposes that option and config doesn't pin it.
    for (const patchName of enabledNames) {
      const pMeta = meta.patches[patchName];
      if (!pMeta) continue;
      const mgOpt = pMeta.options.find((o) => o.key === 'microGVersion' && o.values && Object.values(o.values).includes('8'));
      if (mgOpt) {
        const current = appConfig?.patch_options?.[patchName]?.microGVersion;
        if (current !== '8') {
          microgSuggestion = { patchName, key: 'microGVersion', value: '8' };
        }
        break;
      }
    }
  }

  return { warnings, microgSuggestion };
}
