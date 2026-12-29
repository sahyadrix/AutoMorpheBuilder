/**
 * @file app.js
 * @description
 * Main controller for AutoMorpheBuilder UI (integrated under `ui/`).
 *
 * Features:
 *   - Defaults to `sahyadrix/AutoMorpheBuilder@main`.
 *   - Schema-aware `config.json` editor supporting `apkmirror_path`,
 *     `apkpure_url`, `uptodown_url`, and `apkcombo_url`.
 *   - Live upstream `patches-list.json` inspector with conflict guards and
 *     1-click "Pin MicroG 8".
 *   - Zero-backend fine-grained PAT sign-in + single atomic dual-file commit
 *     (`config.json` + `patches.json` together) + optional `morphe-build.yml`
 *     dispatch.
 *   - Live unsaved-changes tracking across header Commit button, tab dots,
 *     and floating Atomic Commit Dock.
 */

import { PatchesEditor } from './patches-editor.js';
import { fetchRepoPatchMeta } from './patch-meta.js';
import { validateConfig, PATCH_SOURCE, PATCH_SOURCE_FORMAT } from './validate.js';
import {
  isAuthenticated,
  getUser,
  getToken,
  signInWithToken,
  signOut,
  commitFiles,
  pushAsPR,
  dispatchWorkflow,
  fetchRepoStatus,
} from './auth.js';

// ---------------------------------------------------------------------------
// 1. Defaults & Helpers
// ---------------------------------------------------------------------------

const DEFAULT_REPO = 'sahyadrix/AutoMorpheBuilder';
const DEFAULT_BRANCH = 'main';

const $ = (sel) => document.querySelector(sel);

function activeTabName() {
  return document.querySelector('.tab.active')?.dataset.tab || 'patches';
}

// Tabs
document.querySelectorAll('.tab').forEach((tabBtn) => {
  tabBtn.addEventListener('click', () => {
    const target = tabBtn.dataset.tab;
    document.querySelectorAll('.tab').forEach((b) => {
      const active = b.dataset.tab === target;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${target}`);
    });
  });
});

// Theme cycle: auto -> light -> dark -> auto
const THEME_KEY = 'amb-ui-theme';
const THEME_CYCLE = ['auto', 'light', 'dark'];

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') || 'auto';
}

function applyTheme(theme) {
  if (!THEME_CYCLE.includes(theme)) theme = 'auto';
  document.documentElement.setAttribute('data-theme', theme);
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* ignore */ }
  const btn = $('#theme-toggle');
  if (btn) btn.title = `Theme: ${theme} (click to switch)`;
}

$('#theme-toggle')?.addEventListener('click', () => {
  const next = THEME_CYCLE[(THEME_CYCLE.indexOf(currentTheme()) + 1) % THEME_CYCLE.length];
  applyTheme(next);
});
applyTheme(currentTheme());

function downloadFile(filename, content, mime = 'application/json') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let toastSeq = 0;
function toast(kind, message, { duration = 5000, href = null, linkLabel = 'View' } = {}) {
  const host = $('#toast-host') || (() => {
    const h = document.createElement('div');
    h.id = 'toast-host';
    document.body.appendChild(h);
    return h;
  })();
  const id = ++toastSeq;
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.dataset.id = id;
  const icon = { success: '✓', error: '✕', info: 'ℹ' }[kind] || 'ℹ';
  el.innerHTML = `
    <span class="toast-icon">${icon}</span>
    <span class="toast-msg"></span>
    ${href ? `<a class="toast-link" target="_blank" rel="noopener">${linkLabel}</a>` : ''}
    <button class="toast-close" type="button" aria-label="Dismiss">×</button>`;
  el.querySelector('.toast-msg').textContent = message;
  if (href) el.querySelector('.toast-link').href = href;
  const dismiss = () => {
    if (!el.isConnected) return;
    el.classList.add('toast-leaving');
    setTimeout(() => el.remove(), 180);
    clearTimeout(timer);
  };
  el.querySelector('.toast-close').addEventListener('click', dismiss);
  host.appendChild(el);
  const timer = setTimeout(dismiss, duration);
  return { dismiss, el };
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); return true; }
    finally { document.body.removeChild(ta); }
  }
}

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

async function fetchRaw(repo, branch, filePath) {
  const url = `https://raw.githubusercontent.com/${repo}/${branch}/${filePath}`;
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`HTTP ${r.status} fetching ${url}`);
  return r.text();
}

function showAlert(container, kind, msg, items = null) {
  container.innerHTML = '';
  const box = document.createElement('div');
  box.className = `alert ${kind}`;
  box.appendChild(document.createElement('strong')).textContent = msg;
  if (items) {
    const list = box.appendChild(document.createElement('ul'));
    for (const item of items) list.appendChild(document.createElement('li')).textContent = item;
  }
  container.appendChild(box);
}

function clearAlert(container) { container.innerHTML = ''; }

function activeRepo() {
  const tab = activeTabName();
  const preferred = tab === 'patches' ? $('#patches-repo')?.value : $('#config-repo')?.value;
  return (preferred || $('#config-repo')?.value || $('#patches-repo')?.value || DEFAULT_REPO).trim() || DEFAULT_REPO;
}

function activeBranch() {
  const tab = activeTabName();
  const preferred = tab === 'patches' ? $('#patches-branch')?.value : $('#config-branch')?.value;
  return (preferred || $('#config-branch')?.value || $('#patches-branch')?.value || DEFAULT_BRANCH).trim() || DEFAULT_BRANCH;
}

function canonicalJson(val) {
  const sortVal = (v) => {
    if (Array.isArray(v)) return v.map(sortVal);
    if (v && typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = sortVal(v[k]);
      return out;
    }
    return v;
  };
  return JSON.stringify(sortVal(val));
}

/**
 * Bind reliable Close (`×`), Cancel, backdrop click, and Escape handlers
 * onto a native `<dialog>` element and return a cleanup function.
 */
function bindModalDismiss(dlg) {
  const closeBtns = [...dlg.querySelectorAll('[data-modal-close]')];
  const onBtnClick = (e) => {
    e.preventDefault();
    dlg.close(e.currentTarget.dataset.modalClose || 'cancel');
  };
  for (const btn of closeBtns) btn.addEventListener('click', onBtnClick);

  const onBackdropClick = (e) => {
    if (e.target !== dlg) return;
    const rect = dlg.getBoundingClientRect();
    const inside = (
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom
    );
    if (!inside) dlg.close('cancel');
  };
  dlg.addEventListener('click', onBackdropClick);

  const onCancel = (e) => {
    e.preventDefault();
    dlg.close('cancel');
  };
  dlg.addEventListener('cancel', onCancel);

  return () => {
    for (const btn of closeBtns) btn.removeEventListener('click', onBtnClick);
    dlg.removeEventListener('click', onBackdropClick);
    dlg.removeEventListener('cancel', onCancel);
  };
}

// ---------------------------------------------------------------------------
// 2. Config Editor Schema (mirrors schemas/config.schema.json)
// ---------------------------------------------------------------------------

let configEditor = null;
let configOriginalJson = null;
let configCachedObj = null;

function getConfigObject() {
  if (configEditor && configEditor._ambReady) {
    try {
      configCachedObj = configEditor.getValue();
      return configCachedObj;
    } catch { /* fall through */ }
  }
  return configCachedObj;
}

const configSchema = {
  title: 'AutoMorpheBuilder config.json',
  type: 'object',
  additionalProperties: false,
  required: ['patch_repos', 'cli'],
  properties: {
    preferred_arch: {
      type: 'string',
      enum: ['arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64'],
      default: 'arm64-v8a',
      description: 'Android ABI the downloader prefers when multiple APKs are available.',
    },
    auto_update_urls: {
      type: 'boolean',
      default: true,
      description: 'When true, pre_download_apks.sh writes resolved URLs back into download_urls.',
    },
    telegram_changelog: {
      type: 'string',
      enum: ['summary', 'full'],
      title: 'Telegram changelog',
      default: 'summary',
      description: 'One overview with previews, or an overview followed by full per-app release changelogs.',
    },
    honor_patch_opt_ins: {
      type: 'boolean',
      description: 'Enable patches marked true in patches.json even when disabled by default upstream.',
    },
    patch_repos: {
      type: 'object',
      format: 'table',
      title: 'Apps to build (keyed by Android package id)',
      description: 'One entry per build. For cloned variants, key by installed package ID and set source_package.',
      additionalProperties: {
        type: 'object',
        title: 'App',
        additionalProperties: false,
        required: ['name', 'repo', 'branch'],
        properties: {
          name: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$', description: 'Release-name slug (lowercase, hyphens).' },
          source_package: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$', title: 'Original package ID (variants)', description: 'Optional: stock APK package ID when installing a cloned build. Also used for automatic Google Play icon fetching in README capsule pills.' },
          repo: { type: 'string', pattern: PATCH_SOURCE.source, description: `${PATCH_SOURCE_FORMAT}.` },
          branch: { type: 'string', pattern: '^[A-Za-z0-9._/-]+$', description: 'Release channel: main prefers stable, dev prefers prereleases.' },
          apkmirror_path: { type: 'string', pattern: '^[^/\\s]+/[^/\\s]+$', description: 'Optional publisher/package slug override. Falls back to dynamic search if omitted or 404.' },
          apkpure_url: { type: 'string', pattern: '^https://\\S+$', description: 'Optional APKPure https:// override. Falls back to dynamic API lookup.' },
          uptodown_url: { type: 'string', pattern: '^https://\\S+$', description: 'Optional Uptodown https:// app base URL override. Falls back to dynamic search.' },
          apkcombo_url: { type: 'string', pattern: '^https://\\S+$', description: 'Optional APKCombo https:// app base URL override. Falls back to dynamic search.' },
          min_sdk: { type: 'integer', minimum: 1, maximum: 99, description: 'Minimum Android API level required of the downloaded APK.' },
          additional_patch_repos: {
            type: 'array', minItems: 1, uniqueItems: true,
            description: 'Additional bundles. Do not combine with extra_patches.',
            items: {
              oneOf: [
                {
                  title: 'Repo and branch', type: 'object', additionalProperties: false, required: ['repo', 'branch'],
                  properties: {
                    repo: { type: 'string', pattern: PATCH_SOURCE.source },
                    branch: { type: 'string', pattern: '^[A-Za-z0-9._/-]+$', default: 'main' },
                  },
                },
                { title: 'Repo only (main)', type: 'string', pattern: PATCH_SOURCE.source },
              ],
            },
          },
          extra_patches: {
            type: 'object',
            description: `Add a property per patch source (${PATCH_SOURCE_FORMAT}) and list patch names.`,
            additionalProperties: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
          },
          patch_options: {
            type: 'object',
            description: 'Add a property per patch name, then set its options by exact key.',
            additionalProperties: {
              type: 'object', minProperties: 1,
              additionalProperties: { oneOf: [{ type: 'string' }, { type: 'boolean' }, { type: 'number' }] },
            },
          },
          apk_version_mode: { type: 'string', title: 'Target APK version', enum: ['recommended', 'experimental'], options: { enum_titles: ['Recommended', 'Experimental'] }, description: 'Optional. Defaults to Recommended.' },
          pin_version: { type: 'string', pattern: '^\\d+(\\.\\d+)+$', description: 'Optional. Pin a specific APK version.' },
          pin_patch_tag: { type: 'string', pattern: '^v?\\d+(\\.\\d+)+([-.+][\\w.-]+)?$', description: 'Optional. Pin a patch tag.' },
          display_name: { type: 'string', minLength: 1, description: 'Optional human-readable label for README/Obtainium.' },
        },
      },
    },
    cli: {
      type: 'object',
      title: 'morphe-desktop CLI',
      additionalProperties: false,
      required: ['repo', 'branch'],
      properties: {
        repo: { type: 'string', pattern: '^[^/\\s]+/[^/\\s]+$', description: 'owner/repo of the morphe-desktop CLI.' },
        branch: { type: 'string', enum: ['main', 'dev'], description: 'Branch to pin the CLI jar to.' },
      },
    },
    download_urls: {
      type: 'object',
      title: 'Resolved APK URL cache (advanced)',
      description: 'Auto-populated by pre_download_apks.sh when auto_update_urls=true.',
      additionalProperties: {
        type: 'object',
        additionalProperties: { type: 'string', format: 'uri' },
      },
    },
  },
};

function buildConfigEditor(value) {
  configCachedObj = value ? JSON.parse(JSON.stringify(value)) : null;
  const container = $('#config-editor');
  container.innerHTML = '';
  configEditor = new JSONEditor(container, {
    schema: configSchema,
    theme: 'barebones',
    iconlib: 'null',
    object_layout: 'normal',
    show_errors: 'always',
    required_by_default: false,
    display_required_only: true,
    disable_collapse: false,
    disable_edit_json: false,
    disable_properties: false,
    remove_empty_properties: false,
  });
  updateConfigSummaryWith(value);
  runConfigValidationWith(value);
  configEditor._ambReady = false;
  configEditor.on('ready', () => {
    if (configEditor._ambReady) return;
    configEditor._ambReady = true;
    if (value !== undefined) {
      try { configEditor.setValue(value); } catch (e) { console.error('setValue failed:', e); }
    }
    runConfigValidation();
    updateConfigSummary();
    patchesEditor.render();
  });
  configEditor.on('change', () => {
    try { configCachedObj = configEditor.getValue(); } catch { /* ignore */ }
    runConfigValidation();
    updateConfigSummary();
  });
}

function getConfigJson() {
  const val = getConfigObject();
  if (!val) return '{}';
  return JSON.stringify(val, null, 2) + '\n';
}

function runConfigValidation() {
  return runConfigValidationWith(getConfigObject());
}

function runConfigValidationWith(val) {
  const result = validateConfig(val);
  if (!result.valid) {
    showAlert($('#config-warnings'), 'error', 'Config has validation errors:',
      result.errors.map((e) => `${e.path}: ${e.message}`));
  } else {
    clearAlert($('#config-warnings'));
  }
  return result;
}

function updateConfigSummary() {
  updateConfigSummaryWith(getConfigObject());
}

function updateConfigSummaryWith(val) {
  if (!val || typeof val !== 'object') {
    $('#config-summary').textContent = 'No data loaded';
    $('#config-actions').hidden = true;
    syncDirtyState();
    return;
  }
  const apps = val.patch_repos ? Object.keys(val.patch_repos).length : 0;
  $('#config-summary').textContent = apps === 0
    ? 'Empty config (no apps)'
    : `${apps} app${apps === 1 ? '' : 's'} configured`;
  $('#config-actions').hidden = apps === 0 && !val.cli;
  if (configOriginalJson) {
    try {
      const orig = JSON.parse(configOriginalJson);
      const diff = apps - (orig.patch_repos ? Object.keys(orig.patch_repos).length : 0);
      $('#config-diff-info').textContent = isConfigDirty()
        ? `Modified · Δ apps: ${diff >= 0 ? '+' : ''}${diff}`
        : 'No unsaved changes';
    } catch { $('#config-diff-info').textContent = ''; }
  } else {
    $('#config-diff-info').textContent = '';
  }
  syncDirtyState();
}

// ---------------------------------------------------------------------------
// 3. Patches Editor & Upstream Metadata
// ---------------------------------------------------------------------------

const patchesEditor = new PatchesEditor($('#patches-editor'), $('#patches-warnings'), {
  onChange: () => updatePatchesSummary(),
  getConfig: () => getConfigObject(),
  onPinMicrog8: (pkg, patchName, key, value) => {
    const cfg = getConfigObject();
    if (!cfg?.patch_repos?.[pkg]) {
      toast('error', `App ${pkg} not found in loaded config.json.`);
      return;
    }
    const next = JSON.parse(JSON.stringify(cfg));
    if (!next.patch_repos[pkg].patch_options) next.patch_repos[pkg].patch_options = {};
    if (!next.patch_repos[pkg].patch_options[patchName]) next.patch_repos[pkg].patch_options[patchName] = {};
    next.patch_repos[pkg].patch_options[patchName][key] = value;
    configCachedObj = next;
    if (configEditor && configEditor._ambReady) {
      configEditor.setValue(next);
    }
    updateConfigSummary();
    toast('success', `Pinned ${pkg}: ${patchName}.${key} = "${value}". Commit both files together from the Commit bar.`);
  },
});

function updatePatchesSummary() {
  const data = patchesEditor.getData();
  let apps = 0;
  let patches = 0;
  let off = 0;
  for (const repo of Object.keys(data)) {
    for (const pkg of Object.keys(data[repo] || {})) {
      apps += 1;
      for (const v of Object.values(data[repo][pkg] || {})) {
        patches += 1;
        if (v === false) off += 1;
      }
    }
  }
  $('#patches-summary').textContent = apps === 0
    ? 'No data loaded'
    : `${apps} app${apps === 1 ? '' : 's'} · ${patches} patches (${off} off)`;
  $('#patches-actions').hidden = apps === 0;
  const d = patchesEditor.diffSummary();
  if (isPatchesDirty() && d) {
    $('#patches-diff-info').textContent = `Δ ${d.added} added · ${d.removed} removed · ${d.changed} changed`;
  } else if (apps > 0) {
    $('#patches-diff-info').textContent = 'No unsaved changes';
  } else {
    $('#patches-diff-info').textContent = '';
  }
  syncDirtyState();
}

async function loadAllUpstreamMeta({ force = false } = {}) {
  const repos = Object.keys(patchesEditor.getData());
  if (!repos.length) return;
  const btn = $('#patches-load-meta');
  const origText = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = 'Fetching patch info…'; }
  const token = getToken();
  let loaded = 0;
  await Promise.all(repos.map(async (repo) => {
    const meta = await fetchRepoPatchMeta(repo, { force, token });
    if (meta) {
      patchesEditor.setRepoMeta(repo, meta);
      loaded += 1;
    }
  }));
  if (btn) { btn.disabled = false; btn.textContent = origText; }
  if (force) {
    toast(loaded > 0 ? 'success' : 'info', `Loaded upstream patch metadata for ${loaded}/${repos.length} repo(s).`);
  }
}

$('#patches-load-meta')?.addEventListener('click', () => loadAllUpstreamMeta({ force: true }));

$('#patches-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await readFileAsText(file);
    patchesEditor.setData(JSON.parse(text), text);
    showAlert($('#patches-warnings'), 'success', `Loaded ${file.name}.`);
    setTimeout(() => clearAlert($('#patches-warnings')), 2500);
    loadAllUpstreamMeta();
  } catch (err) {
    showAlert($('#patches-warnings'), 'error', 'Failed to parse file:', [err.message]);
  }
  updatePatchesSummary();
});

$('#patches-load-sample').addEventListener('click', async () => {
  try {
    const text = await fetchRaw(DEFAULT_REPO, DEFAULT_BRANCH, 'patches.json');
    patchesEditor.setData(JSON.parse(text), text);
    showAlert($('#patches-warnings'), 'success', `Loaded ${DEFAULT_REPO}@${DEFAULT_BRANCH}/patches.json.`);
    setTimeout(() => clearAlert($('#patches-warnings')), 2500);
    loadAllUpstreamMeta();
  } catch (err) {
    showAlert($('#patches-warnings'), 'error', 'Could not fetch patches.json:', [err.message]);
  }
  updatePatchesSummary();
});

$('#patches-fetch').addEventListener('click', async () => {
  const repo = $('#patches-repo').value.trim();
  const branch = $('#patches-branch').value.trim() || DEFAULT_BRANCH;
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    showAlert($('#patches-warnings'), 'error', 'Invalid repo:', ['must be "owner/repo"']);
    return;
  }
  try {
    const text = await fetchRaw(repo, branch, 'patches.json');
    patchesEditor.setData(JSON.parse(text), text);
    showAlert($('#patches-warnings'), 'success', `Fetched ${repo}@${branch}/patches.json`);
    setTimeout(() => clearAlert($('#patches-warnings')), 2500);
    loadAllUpstreamMeta();
  } catch (err) {
    showAlert($('#patches-warnings'), 'error', 'Fetch failed:', [err.message]);
  }
  updatePatchesSummary();
});

$('#patches-clear').addEventListener('click', () => {
  patchesEditor.setData({}, null);
  clearAlert($('#patches-warnings'));
  updatePatchesSummary();
});

$('#patches-download').addEventListener('click', () => {
  downloadFile('patches.json', patchesEditor.getJson(2));
});
$('#patches-copy').addEventListener('click', async () => {
  await copyToClipboard(patchesEditor.getJson(2));
  const orig = $('#patches-copy').textContent;
  $('#patches-copy').textContent = 'Copied ✓';
  setTimeout(() => { $('#patches-copy').textContent = orig; }, 1200);
});

$('#config-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await readFileAsText(file);
    configOriginalJson = text;
    buildConfigEditor(JSON.parse(text));
    showAlert($('#config-warnings'), 'success', `Loaded ${file.name}.`);
    setTimeout(() => runConfigValidation().valid && clearAlert($('#config-warnings')), 2500);
  } catch (err) {
    showAlert($('#config-warnings'), 'error', 'Failed to parse file:', [err.message]);
  }
});

$('#config-load-sample').addEventListener('click', async () => {
  try {
    const text = await fetchRaw(DEFAULT_REPO, DEFAULT_BRANCH, 'config.json');
    configOriginalJson = text;
    buildConfigEditor(JSON.parse(text));
    showAlert($('#config-warnings'), 'success', `Loaded ${DEFAULT_REPO}@${DEFAULT_BRANCH}/config.json.`);
    setTimeout(() => clearAlert($('#config-warnings')), 2500);
  } catch (err) {
    showAlert($('#config-warnings'), 'error', 'Could not fetch config.json:', [err.message]);
  }
});

$('#config-fetch').addEventListener('click', async () => {
  const repo = $('#config-repo').value.trim();
  const branch = $('#config-branch').value.trim() || DEFAULT_BRANCH;
  if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    showAlert($('#config-warnings'), 'error', 'Invalid repo:', ['must be "owner/repo"']);
    return;
  }
  try {
    const text = await fetchRaw(repo, branch, 'config.json');
    configOriginalJson = text;
    buildConfigEditor(JSON.parse(text));
    showAlert($('#config-warnings'), 'success', `Fetched ${repo}@${branch}/config.json`);
    setTimeout(() => clearAlert($('#config-warnings')), 2500);
  } catch (err) {
    showAlert($('#config-warnings'), 'error', 'Fetch failed:', [err.message]);
  }
});

$('#config-clear').addEventListener('click', () => {
  $('#config-editor').innerHTML = '';
  configEditor = null;
  configOriginalJson = null;
  configCachedObj = null;
  clearAlert($('#config-warnings'));
  $('#config-summary').textContent = 'No data loaded';
  $('#config-actions').hidden = true;
  syncDirtyState();
});

$('#config-download').addEventListener('click', () => {
  const result = runConfigValidation();
  if (!result.valid && !confirm('Config has validation errors. Download anyway?')) return;
  downloadFile('config.json', getConfigJson());
});
$('#config-copy').addEventListener('click', async () => {
  await copyToClipboard(getConfigJson());
  const orig = $('#config-copy').textContent;
  $('#config-copy').textContent = 'Copied ✓';
  setTimeout(() => { $('#config-copy').textContent = orig; }, 1200);
});

// ---------------------------------------------------------------------------
// 4. Dirty Tracking, Auth UI, Status Strip & Atomic Save Flow
// ---------------------------------------------------------------------------

/**
 * Return true when `patches.json` differs canonically from its loaded baseline.
 *
 * @returns {boolean}
 */
function isPatchesDirty() {
  const data = patchesEditor.getData();
  if (Object.keys(data).length === 0) return false;
  if (patchesEditor.originalJson == null) return true;
  try {
    return canonicalJson(JSON.parse(patchesEditor.originalJson)) !== canonicalJson(data);
  } catch {
    return patchesEditor.originalJson.trim() !== patchesEditor.getJson(2).trim();
  }
}

/**
 * Return true when `config.json` differs canonically from its loaded baseline.
 *
 * @returns {boolean}
 */
function isConfigDirty() {
  const cObj = getConfigObject();
  if (!cObj || typeof cObj !== 'object' || Object.keys(cObj).length === 0) return false;
  if (!configOriginalJson) return true;
  try {
    return canonicalJson(JSON.parse(configOriginalJson)) !== canonicalJson(cObj);
  } catch {
    return configOriginalJson.trim() !== getConfigJson().trim();
  }
}

/**
 * Collect all modified JSON documents ready to bundle into one atomic commit.
 *
 * @returns {Record<string, string>}
 */
function collectChangedFiles() {
  const files = {};
  if (isPatchesDirty()) {
    files['patches.json'] = patchesEditor.getJson(2);
  }
  if (isConfigDirty()) {
    files['config.json'] = getConfigJson();
  }
  return files;
}

/**
 * Synchronize dirty-state indicators across tab dots, the sticky nav button,
 * per-tab save buttons, and the floating Atomic Commit Dock.
 */
function syncDirtyState() {
  const pDirty = isPatchesDirty();
  const cDirty = isConfigDirty();
  const changed = [];
  if (pDirty) changed.push('patches.json');
  if (cDirty) changed.push('config.json');
  const count = changed.length;

  const pDot = $('#patches-dirty-dot');
  const cDot = $('#config-dirty-dot');
  if (pDot) pDot.hidden = !pDirty;
  if (cDot) cDot.hidden = !cDirty;

  const navBtn = $('#nav-commit-btn');
  const navLabel = $('#nav-commit-label');
  if (navBtn && navLabel) {
    navBtn.classList.toggle('has-changes', count > 0);
    if (count === 0) {
      navLabel.textContent = 'Commit…';
    } else if (count === 1) {
      navLabel.textContent = 'Commit 1 file…';
    } else {
      navLabel.textContent = `Commit ${count} files…`;
    }
  }

  const label = count > 1 ? `Commit ${count} files…` : (count === 1 ? 'Commit 1 file…' : 'Commit changes…');
  const pSave = $('#patches-save');
  const cSave = $('#config-save');
  if (pSave && !pSave.disabled) pSave.textContent = label;
  if (cSave && !cSave.disabled) cSave.textContent = label;

  const dock = $('#commit-dock');
  const chips = $('#commit-dock-chips');
  const hint = $('#commit-dock-hint');
  if (dock && chips && hint) {
    dock.hidden = count === 0;
    document.body.classList.toggle('has-commit-dock', count > 0);
    if (count > 0) {
      chips.innerHTML = '';
      if (pDirty) {
        const d = patchesEditor.diffSummary();
        const detail = d && (d.added || d.removed || d.changed)
          ? `+${d.added} -${d.removed} ~${d.changed}`
          : 'modified';
        const chip = document.createElement('span');
        chip.className = 'dock-chip';
        chip.innerHTML = `<code>patches.json</code> <span class="dock-chip-meta">${detail}</span>`;
        chips.appendChild(chip);
      }
      if (cDirty) {
        const chip = document.createElement('span');
        chip.className = 'dock-chip';
        chip.innerHTML = '<code>config.json</code> <span class="dock-chip-meta">modified</span>';
        chips.appendChild(chip);
      }
      hint.textContent = count === 2
        ? '1 atomic commit (both files together)'
        : '1 atomic commit';
    }
  }
}

window.addEventListener('beforeunload', (e) => {
  if (Object.keys(collectChangedFiles()).length > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
});

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    openSaveDialog(activeTabName() === 'config' ? 'config' : 'patches');
  }
});

function renderAuthIndicator() {
  const slot = $('#auth-indicator');
  if (!slot) return;
  slot.innerHTML = '';
  if (isAuthenticated()) {
    const u = getUser();
    const wrap = document.createElement('div');
    wrap.className = 'auth-user-pill';

    const link = document.createElement('a');
    link.href = u?.html_url || '#';
    link.target = '_blank';
    link.rel = 'noopener';
    if (u?.avatar_url) {
      const img = document.createElement('img');
      img.src = u.avatar_url;
      img.alt = '';
      img.width = 22;
      img.height = 22;
      link.appendChild(img);
    }
    link.appendChild(document.createTextNode(u?.login || 'Signed in'));

    const outBtn = document.createElement('button');
    outBtn.type = 'button';
    outBtn.className = 'btn btn-compact';
    outBtn.textContent = 'Sign out';
    outBtn.addEventListener('click', () => {
      signOut();
      renderAuthIndicator();
      renderStatusStrip();
      toast('info', 'Signed out and cleared PAT from browser storage.');
    });

    wrap.appendChild(link);
    wrap.appendChild(outBtn);
    slot.appendChild(wrap);
  } else {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn primary';
    btn.textContent = 'Sign in with PAT';
    btn.addEventListener('click', () => promptPatSignIn());
    slot.appendChild(btn);
  }
}

function promptPatSignIn() {
  return new Promise((resolve) => {
    const dlg = $('#pat-modal');
    if (!dlg) { resolve(false); return; }

    const form = dlg.querySelector('form');
    const input = $('#pat-input');
    const persistEl = $('#pat-persist');
    const toggleBtn = $('#pat-toggle-visibility');
    const submitBtn = $('#pat-submit-btn');
    const errEl = $('#pat-modal-error');

    input.value = '';
    input.type = 'password';
    if (toggleBtn) toggleBtn.textContent = 'Show';
    persistEl.checked = false;
    errEl.hidden = true;
    errEl.textContent = '';
    submitBtn.disabled = false;
    submitBtn.textContent = 'Verify & Sign in';

    const onToggleVis = () => {
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      toggleBtn.textContent = showing ? 'Show' : 'Hide';
      toggleBtn.setAttribute('aria-label', showing ? 'Show token' : 'Hide token');
    };
    toggleBtn?.addEventListener('click', onToggleVis);

    let verified = false;
    const onSubmit = async (e) => {
      e.preventDefault();
      const raw = input.value.trim();
      if (!raw) {
        errEl.textContent = 'Enter a GitHub personal access token.';
        errEl.hidden = false;
        input.focus();
        return;
      }
      errEl.hidden = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Verifying…';
      try {
        const { user } = await signInWithToken(raw, persistEl.checked);
        verified = true;
        renderAuthIndicator();
        renderStatusStrip();
        toast('success', `Signed in as ${user.login}`);
        dlg.close('submit');
      } catch (err) {
        errEl.textContent = `Verification failed: ${err.message}`;
        errEl.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Verify & Sign in';
        input.focus();
      }
    };
    form.addEventListener('submit', onSubmit);

    const cleanupDismiss = bindModalDismiss(dlg);
    const onClose = () => {
      cleanupDismiss();
      form.removeEventListener('submit', onSubmit);
      toggleBtn?.removeEventListener('click', onToggleVis);
      dlg.removeEventListener('close', onClose);
      resolve(verified && dlg.returnValue === 'submit');
    };
    dlg.addEventListener('close', onClose);
    dlg.showModal();
    setTimeout(() => input.focus(), 0);
  });
}

async function renderStatusStrip() {
  const strip = $('#status-strip');
  if (!strip) return;
  const repo = activeRepo();
  const { latestBuild, completedRuns } = await fetchRepoStatus(repo, getToken());
  strip.innerHTML = '';

  const addPill = (dotClass, text, href = null) => {
    const el = href ? document.createElement('a') : document.createElement('span');
    el.className = 'status-pill';
    if (href) {
      el.href = href;
      el.target = '_blank';
      el.rel = 'noopener';
    }
    const dot = document.createElement('span');
    dot.className = `dot ${dotClass}`;
    el.appendChild(dot);
    el.appendChild(document.createTextNode(text));
    strip.appendChild(el);
  };

  if (latestBuild) {
    const status = latestBuild.conclusion || latestBuild.status || 'unknown';
    const dotClass = status === 'success'
      ? 'dot-ok'
      : (status === 'failure' || status === 'timed_out' ? 'dot-err' : 'dot-warn');
    addPill(dotClass, `Latest build: ${status} (#${latestBuild.run_number || '?'})`, latestBuild.html_url || null);
  }
  if (completedRuns != null) {
    addPill('dot-info', `Stored runs: ${completedRuns}/60`);
  }
  addPill('dot-accent', 'Next builds: 07:25 AM / 03:25 PM / 11:25 PM IST');
}

/**
 * Open the atomic commit / pull-request modal and resolve with the user's
 * submission options, or `null` if cancelled/dismissed.
 *
 * @param {object} opts
 * @param {string} opts.defaultRepo
 * @param {string} opts.defaultBranch
 * @param {string} opts.defaultTitle
 * @param {string[]} opts.fileList
 * @returns {Promise<object|null>}
 */
function openSaveModal({ defaultRepo, defaultBranch, defaultTitle, fileList }) {
  return new Promise((resolve) => {
    const dlg = $('#save-modal');
    if (!dlg) { resolve(null); return; }

    const modeEl = $('#save-modal-mode');
    const branchLabel = $('#save-modal-branch-label');
    const branchEl = $('#save-modal-branch');
    const bodyField = $('#save-modal-body-field');
    const dispatchRow = $('#save-modal-dispatch-row');
    const submitBtn = $('#save-modal-submit');
    const filesHost = $('#save-modal-files');
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

    const syncMode = () => {
      const isPr = modeEl.value === 'pr';
      branchLabel.textContent = isPr ? 'New branch name' : 'Target branch';
      branchEl.value = isPr ? `automorphe-ui-${ts}` : defaultBranch;
      bodyField.hidden = !isPr;
      dispatchRow.hidden = isPr;
      submitBtn.textContent = isPr
        ? 'Open pull request'
        : `Commit ${fileList.length} file${fileList.length === 1 ? '' : 's'}`;
    };

    filesHost.innerHTML = '';
    for (const f of fileList) {
      const chip = document.createElement('code');
      chip.className = 'file-chip';
      chip.textContent = f;
      filesHost.appendChild(chip);
    }

    modeEl.value = 'commit';
    $('#save-modal-repo').value = defaultRepo;
    $('#save-modal-title').value = defaultTitle;
    $('#save-modal-body').value = 'Updated via AutoMorpheBuilder UI.';
    $('#save-modal-dispatch').checked = false;
    syncMode();
    modeEl.onchange = syncMode;

    const cleanupDismiss = bindModalDismiss(dlg);
    const onClose = () => {
      cleanupDismiss();
      dlg.removeEventListener('close', onClose);
      if (dlg.returnValue === 'submit') {
        resolve({
          mode: modeEl.value,
          repo: $('#save-modal-repo').value.trim(),
          branch: branchEl.value.trim(),
          title: $('#save-modal-title').value.trim(),
          body: $('#save-modal-body').value,
          dispatchBuild: modeEl.value === 'commit' && $('#save-modal-dispatch').checked,
        });
      } else {
        resolve(null);
      }
    };
    dlg.addEventListener('close', onClose);
    dlg.showModal();
  });
}

async function openSaveDialog(source = 'nav') {
  const files = collectChangedFiles();
  const fileList = Object.keys(files);
  if (!fileList.length) {
    toast('info', 'No unsaved changes yet — edit patches.json or config.json first.');
    return;
  }
  if (files['config.json'] && !runConfigValidation().valid) {
    toast('error', 'Fix config.json validation errors before committing.');
    return;
  }

  if (!isAuthenticated()) {
    const ok = await promptPatSignIn();
    if (!ok) return;
  }

  const defaultTitle = `chore: update ${fileList.join(' and ')} via UI`;
  const choice = await openSaveModal({
    defaultRepo: activeRepo(),
    defaultBranch: activeBranch(),
    defaultTitle,
    fileList,
  });
  if (!choice) return;

  const btn = source === 'dock'
    ? $('#commit-dock-save')
    : (source === 'nav' ? $('#nav-commit-btn') : $(`#${source}-save`));
  const origText = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }

  try {
    const token = getToken();
    if (choice.mode === 'pr') {
      const pr = await pushAsPR({
        repo: choice.repo,
        branch: choice.branch,
        token,
        files,
        title: choice.title,
        body: choice.body,
      });
      toast('success', `PR opened with ${fileList.join(' + ')}`, {
        duration: 8000,
        href: pr.html_url,
        linkLabel: 'Open PR',
      });
    } else {
      const committed = await commitFiles({
        repo: choice.repo,
        branch: choice.branch,
        token,
        files,
        message: choice.title,
      });
      if (files['patches.json']) {
        patchesEditor.originalJson = files['patches.json'];
        updatePatchesSummary();
      }
      if (files['config.json']) {
        configOriginalJson = files['config.json'];
        updateConfigSummary();
      }
      toast('success', `Committed ${fileList.join(' + ')} atomically (${committed.sha.slice(0, 7)})`, {
        duration: 8000,
        href: committed.html_url,
        linkLabel: 'View commit',
      });
      if (choice.dispatchBuild) {
        try {
          await dispatchWorkflow({
            repo: choice.repo,
            workflowFile: 'morphe-build.yml',
            ref: committed.branch,
            token,
          });
          toast('info', 'Triggered morphe-build.yml.', {
            href: `https://github.com/${choice.repo}/actions/workflows/morphe-build.yml`,
            linkLabel: 'Actions',
          });
        } catch (dispatchErr) {
          toast('error', `Commit succeeded, but build trigger failed: ${dispatchErr.message}`);
        }
      }
    }
    if (btn) {
      btn.textContent = 'Saved ✓';
      setTimeout(() => {
        btn.disabled = false;
        syncDirtyState();
      }, 2200);
    }
  } catch (err) {
    toast('error', `Save failed: ${err.message}`, { duration: 10000 });
    if (btn) {
      btn.disabled = false;
      btn.textContent = origText;
      syncDirtyState();
    }
  }
}

$('#patches-save')?.addEventListener('click', () => openSaveDialog('patches'));
$('#config-save')?.addEventListener('click', () => openSaveDialog('config'));
$('#nav-commit-btn')?.addEventListener('click', () => openSaveDialog('nav'));
$('#commit-dock-save')?.addEventListener('click', () => openSaveDialog('dock'));

// ---------------------------------------------------------------------------
// 5. Boot
// ---------------------------------------------------------------------------

(async function boot() {
  renderAuthIndicator();
  renderStatusStrip();
  syncDirtyState();
  try {
    const [configText, patchesText] = await Promise.all([
      fetchRaw(DEFAULT_REPO, DEFAULT_BRANCH, 'config.json'),
      fetchRaw(DEFAULT_REPO, DEFAULT_BRANCH, 'patches.json'),
    ]);
    configOriginalJson = configText;
    buildConfigEditor(JSON.parse(configText));
    patchesEditor.setData(JSON.parse(patchesText), patchesText);
    updatePatchesSummary();
    // Hydrate cached upstream patch info immediately (zero API calls if cached).
    loadAllUpstreamMeta();
  } catch (err) {
    console.warn('Could not pre-load repo files:', err);
    showAlert($('#patches-warnings'), 'warning', `Could not preload files from ${DEFAULT_REPO}@${DEFAULT_BRANCH}.`, [
      err.message,
      'Use "Load patches.json" or "Reload from main" to try again.',
    ]);
    showAlert($('#config-warnings'), 'warning', `Could not preload config.json from ${DEFAULT_REPO}@${DEFAULT_BRANCH}.`, [
      err.message,
    ]);
    $('#patches-summary').textContent = 'No data loaded';
    $('#config-summary').textContent = 'No data loaded';
  }
})();
