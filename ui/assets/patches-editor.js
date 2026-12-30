/**
 * @file patches-editor.js
 * @description
 * Custom collapsible card editor for `patches.json`, synchronized in sort order,
 * collapse behavior, and toolbar layout with `ConfigEditor`.
 *
 * Shape: `{ "owner/repo": { "com.pkg.id": { "Patch name": true|false } } }`
 *
 * Features:
 *   - Sorted alphabetically by `display_name || name || pkg` (matching Config tab).
 *   - All app cards collapsed by default, with live app filter, Expand all,
 *     Collapse all, and inline `+ Add app`.
 *   - Displays and respects `extra_patches` from `config.json` (e.g. universal
 *     `MorpheApp/morphe-patches` → `"Disable Play Store updates"`), with
 *     1-click add/remove helpers.
 *   - Shows inline upstream patch descriptions, `default`, `universal`, and
 *     `cloned` badges loaded from `patch-meta.js`, plus conflict guards and
 *     1-click "Pin MicroG 8".
 */

import { validatePatches } from './validate.js';
import { analyzeAppPatches } from './patch-meta.js';

// ---------------------------------------------------------------------------
// 1. Constants & Pure Helpers
// ---------------------------------------------------------------------------

const UNIVERSAL_PLAY_STORE_REPO = 'MorpheApp/morphe-patches';
const UNIVERSAL_PLAY_STORE_PATCH = 'Disable Play Store updates';
const PLAY_STORE_SHIELD_NAMES = new Set([
  'disable play store updates',
  'change version code',
  'photos play store update shield',
]);

/**
 * Flatten `appConfig.extra_patches` into `{ repo, name }[]`.
 *
 * @param {object|null} appConfig
 * @returns {Array<{ repo: string, name: string }>}
 */
export function getExtraPatchesList(appConfig) {
  const extra = appConfig?.extra_patches;
  if (!extra || typeof extra !== 'object') return [];
  const list = [];
  for (const [repo, names] of Object.entries(extra)) {
    if (!Array.isArray(names)) continue;
    for (const name of names) {
      if (typeof name === 'string' && name.trim()) {
        list.push({ repo, name: name.trim() });
      }
    }
  }
  return list;
}

/**
 * Determine whether an app already has a Play Store update blocker enabled
 * (either in `patches.json` or in `config.json` `extra_patches`).
 *
 * @param {Record<string, boolean>} patches
 * @param {object|null} appConfig
 * @returns {boolean}
 */
export function hasPlayStoreBlocker(patches = {}, appConfig = null) {
  if (Object.entries(patches).some(([n, v]) => v === true && PLAY_STORE_SHIELD_NAMES.has(n.toLowerCase()))) {
    return true;
  }
  return getExtraPatchesList(appConfig).some((e) => PLAY_STORE_SHIELD_NAMES.has(e.name.toLowerCase()));
}

/**
 * Sort `{ repo, pkg, patches }` entries identically to `ConfigEditor`.
 *
 * @param {Array<{ repo: string, pkg: string, patches: object, appConfig: object|null }>} entries
 * @returns {Array<{ repo: string, pkg: string, patches: object, appConfig: object|null }>}
 */
export function sortPatchAppEntries(entries) {
  return [...entries].sort((a, b) => {
    const la = (a.appConfig?.display_name || a.appConfig?.name || a.pkg || '').toLowerCase();
    const lb = (b.appConfig?.display_name || b.appConfig?.name || b.pkg || '').toLowerCase();
    return la.localeCompare(lb) || a.pkg.localeCompare(b.pkg);
  });
}

/**
 * Test whether a patch entry matches the current status (`all`/`on`/`off`)
 * and text search query.
 *
 * @param {boolean} enabled
 * @param {'all'|'on'|'off'} statusFilter
 * @param {string} searchText Lowercased patch name + description.
 * @param {string} query Raw user search input.
 * @returns {boolean}
 */
export function matchesPatchFilter(enabled, statusFilter = 'all', searchText = '', query = '') {
  if (statusFilter === 'on' && !enabled) return false;
  if (statusFilter === 'off' && enabled) return false;
  const q = String(query || '').trim().toLowerCase();
  if (q && !String(searchText || '').toLowerCase().includes(q)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// 2. PatchesEditor Controller
// ---------------------------------------------------------------------------

export class PatchesEditor {
  constructor(rootEl, warningsEl, options = {}) {
    this.root = rootEl;
    this.warnings = warningsEl;
    this.data = {};
    this.originalJson = null;
    this.onChange = options.onChange || (() => {});
    this.getConfig = options.getConfig || (() => null);
    this.onPinMicrog8 = options.onPinMicrog8 || null;
    this.onAddExtraPatch = options.onAddExtraPatch || null;
    this.onRemoveExtraPatch = options.onRemoveExtraPatch || null;
    this.metaByRepo = {}; // { repo: { tag, patches } }
    this.mode = 'visual'; // 'visual' | 'raw'
    this._rawError = '';
    this._expanded = new Set();
    this._statusFilter = new Map(); // cardKey -> 'all' | 'on' | 'off'
    this._patchQuery = new Map();   // cardKey -> search text
    this._search = '';
    this._addingApp = false;
    this._lastValidation = { valid: true, errors: [] };
    this.render();
  }

  /** @param {'visual'|'raw'} mode */
  setMode(mode) {
    if (mode !== 'visual' && mode !== 'raw') return;
    this.mode = mode;
    this._rawError = '';
    this.render();
  }

  setData(data, originalJson = null) {
    this.data = JSON.parse(JSON.stringify(data || {}));
    this.originalJson = originalJson !== null ? originalJson : JSON.stringify(data, null, 2) + '\n';
    this._rawError = '';
    this.render();
    this._validate();
  }

  setRepoMeta(repo, meta) {
    if (!repo || !meta) return;
    this.metaByRepo[repo] = meta;
    this.render();
  }

  getData() {
    return JSON.parse(JSON.stringify(this.data));
  }

  getJson(indent = 2) {
    return JSON.stringify(this.data, this._stableReplacer, indent) + '\n';
  }

  _stableReplacer(_key, value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const sorted = {};
      for (const k of Object.keys(value).sort()) sorted[k] = value[k];
      return sorted;
    }
    return value;
  }

  diffSummary() {
    if (this.originalJson == null) return null;
    let orig;
    try { orig = JSON.parse(this.originalJson); } catch { return null; }
    let added = 0;
    let removed = 0;
    let changed = 0;
    const seenKeys = new Set();
    for (const repo of Object.keys(this.data)) {
      for (const pkg of Object.keys(this.data[repo] || {})) {
        for (const patch of Object.keys(this.data[repo][pkg] || {})) {
          const k = `${repo}\u0000${pkg}\u0000${patch}`;
          seenKeys.add(k);
          if (!(repo in orig) || !(pkg in (orig[repo] || {})) || !(patch in (orig[repo]?.[pkg] || {}))) {
            added += 1;
          } else if (orig[repo][pkg][patch] !== this.data[repo][pkg][patch]) {
            changed += 1;
          }
        }
      }
    }
    for (const repo of Object.keys(orig)) {
      for (const pkg of Object.keys(orig[repo] || {})) {
        for (const patch of Object.keys(orig[repo][pkg] || {})) {
          const k = `${repo}\u0000${pkg}\u0000${patch}`;
          if (!seenKeys.has(k)) removed += 1;
        }
      }
    }
    return { added, removed, changed };
  }

  _collectEntries() {
    const entries = [];
    for (const repo of Object.keys(this.data)) {
      const apps = this.data[repo] || {};
      for (const pkg of Object.keys(apps)) {
        entries.push({
          repo,
          pkg,
          patches: apps[pkg] || {},
          appConfig: this._appConfigFor(pkg),
        });
      }
    }
    return sortPatchAppEntries(entries);
  }

  render() {
    this.root.innerHTML = '';
    const entries = this._collectEntries();
    if (this.mode === 'raw') {
      this._renderRawMode();
      return;
    }
    if (entries.length === 0 && !this._addingApp) {
      this.root.innerHTML = '<p class="muted">No apps configured. Load a file or fetch from GitHub to begin.</p>';
      return;
    }

    // Apps toolbar (mirrors ConfigEditor)
    const bar = document.createElement('div');
    bar.className = 'cfg-apps-bar';
    bar.innerHTML = `
      <div class="cfg-apps-title">
        <h3>Configured Apps</h3>
        <span class="badge badge-muted">${entries.length}</span>
      </div>
      <input type="search" class="cfg-search" placeholder="Filter apps by name, package ID, or repo…" aria-label="Filter apps" value="${escapeHtml(this._search)}" />
      <div class="cfg-apps-actions">
        <button class="btn btn-compact" type="button" data-action="expand-all">Expand all</button>
        <button class="btn btn-compact" type="button" data-action="collapse-all">Collapse all</button>
        <button class="btn primary btn-compact" type="button" data-action="toggle-add">${this._addingApp ? 'Close' : '+ Add app'}</button>
      </div>
    `;
    this.root.appendChild(bar);

    if (this._addingApp) {
      this.root.appendChild(this._renderAddApp());
    }

    const list = document.createElement('div');
    list.className = 'patches-app-list';
    const cards = [];

    for (const entry of entries) {
      const card = this._renderApp(entry.repo, entry.pkg, entry.patches);
      const searchKey = `${entry.appConfig?.display_name || ''} ${entry.appConfig?.name || ''} ${entry.pkg} ${entry.repo} ${entry.appConfig?.source_package || ''}`.toLowerCase();
      card.dataset.search = searchKey;
      if (this._search && !searchKey.includes(this._search.toLowerCase())) {
        card.hidden = true;
      }
      cards.push(card);
      list.appendChild(card);
    }
    this.root.appendChild(list);

    const searchEl = bar.querySelector('.cfg-search');
    searchEl.addEventListener('input', () => {
      this._search = searchEl.value;
      const q = this._search.trim().toLowerCase();
      for (const card of cards) {
        card.hidden = Boolean(q && !card.dataset.search.includes(q));
      }
    });
    bar.querySelector('[data-action="expand-all"]').addEventListener('click', () => {
      for (const e of entries) this._expanded.add(`${e.repo}\u0000${e.pkg}`);
      this.render();
    });
    bar.querySelector('[data-action="collapse-all"]').addEventListener('click', () => {
      this._expanded.clear();
      this.render();
    });
    bar.querySelector('[data-action="toggle-add"]').addEventListener('click', () => {
      this._addingApp = !this._addingApp;
      this.render();
    });
  }

  _renderRawMode() {
    const wrap = document.createElement('div');
    wrap.className = 'raw-json-wrap';

    const head = document.createElement('div');
    head.className = 'raw-json-head';
    head.innerHTML = `
      <div>
        <strong>Raw <code>patches.json</code></strong>
        <span class="muted small"> · Changes sync live when JSON is valid</span>
      </div>
      <button class="btn btn-compact" type="button" data-action="format">Format JSON</button>
    `;
    wrap.appendChild(head);

    const errBox = document.createElement('div');
    errBox.className = 'alert error raw-json-err';
    errBox.hidden = !this._rawError;
    errBox.textContent = this._rawError;
    wrap.appendChild(errBox);

    const ta = document.createElement('textarea');
    ta.className = 'raw-json-textarea';
    ta.spellcheck = false;
    ta.value = this.getJson(2);
    ta.addEventListener('input', () => {
      try {
        const parsed = JSON.parse(ta.value);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Top-level patches.json must be a JSON object.');
        }
        this.data = parsed;
        this._rawError = '';
        errBox.hidden = true;
        errBox.textContent = '';
        this._validate();
        this.onChange();
      } catch (err) {
        this._rawError = `Invalid JSON: ${err.message}`;
        errBox.hidden = false;
        errBox.textContent = this._rawError;
      }
    });
    head.querySelector('[data-action="format"]').addEventListener('click', () => {
      if (this._rawError) return;
      ta.value = this.getJson(2);
    });
    wrap.appendChild(ta);
    this.root.appendChild(wrap);
  }

  _appConfigFor(pkg) {
    const cfg = this.getConfig();
    return cfg?.patch_repos?.[pkg] || null;
  }

  _renderApp(repo, pkg, patches) {
    const cardKey = `${repo}\u0000${pkg}`;
    const isExpanded = this._expanded.has(cardKey);
    const card = document.createElement('div');
    card.className = `patches-app${isExpanded ? ' expanded' : ' collapsed'}`;
    card.dataset.repo = repo;
    card.dataset.pkg = pkg;

    const appConfig = this._appConfigFor(pkg);
    const extraList = getExtraPatchesList(appConfig);
    const meta = this.metaByRepo[repo] || null;
    const total = Object.keys(patches).length;
    const offCount = Object.values(patches).filter((v) => v === false).length;
    const onCount = total - offCount;
    const curFilter = this._statusFilter.get(cardKey) || 'all';
    const curQuery = this._patchQuery.get(cardKey) || '';
    const displayTitle = appConfig?.display_name || appConfig?.name || pkg;

    const badges = [];
    if (appConfig?.source_package) badges.push('<span class="badge badge-info">cloned</span>');
    if (extraList.length > 0) badges.push(`<span class="badge badge-extra">+${extraList.length} extra</span>`);
    if (meta?.tag) badges.push(`<span class="badge badge-muted">${escapeHtml(meta.tag)}</span>`);

    // ── head ──
    const head = document.createElement('div');
    head.className = 'patches-app-head';
    head.setAttribute('role', 'button');
    head.setAttribute('tabindex', '0');
    head.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
    head.innerHTML = `
      <span class="chevron" aria-hidden="true">▼</span>
      <div class="patches-app-title-wrap">
        <div class="title">${escapeHtml(displayTitle)}${badges.length ? ` ${badges.join(' ')}` : ''}</div>
        <div class="subtitle">${escapeHtml(pkg)} · ${escapeHtml(repo)}</div>
      </div>
      <button type="button" class="counts counts-btn ${offCount > 0 ? 'counts-has-off' : 'counts-all-on'}" title="${offCount > 0 ? 'Click to view only disabled patches' : 'All patches enabled'}">
        <span class="off">${offCount}</span> off / ${total}
      </button>
    `;
    head.querySelector('.counts-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      const nextFilter = (this._expanded.has(cardKey) && this._statusFilter.get(cardKey) === 'off')
        ? 'all'
        : (offCount > 0 ? 'off' : 'all');
      this._expanded.add(cardKey);
      this._statusFilter.set(cardKey, nextFilter);
      this.render();
    });
    const toggleCollapse = () => {
      if (this._expanded.has(cardKey)) this._expanded.delete(cardKey);
      else this._expanded.add(cardKey);
      this.render();
    };
    head.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      toggleCollapse();
    });
    head.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleCollapse();
      }
    });
    card.appendChild(head);

    if (!isExpanded) return card;

    // ── body ──
    const body = document.createElement('div');
    body.className = 'patches-app-body';

    // Smart warnings / MicroG 8 hint / Play Store extra_patches slot
    const hintsSlot = document.createElement('div');
    hintsSlot.className = 'app-hints';
    this._renderHintsInto(hintsSlot, repo, pkg, patches);
    body.appendChild(hintsSlot);

    // Extra patches from config.json (universal Morphe etc.)
    const extraSlot = document.createElement('div');
    extraSlot.className = 'extra-patches-box';
    this._renderExtraPatchesInto(extraSlot, pkg, appConfig, extraList);
    if (extraList.length > 0) body.appendChild(extraSlot);

    // search + status filter + bulk
    const controls = document.createElement('div');
    controls.className = 'patches-controls';
    controls.innerHTML = `
      <input type="search" placeholder="Filter patches (name or description)…" aria-label="Filter patches" value="${escapeHtml(curQuery)}" />
      <div class="mode-switch patch-filter-switch" role="group" aria-label="Filter patches by status">
        <button type="button" class="mode-btn${curFilter === 'all' ? ' active' : ''}" data-filter="all">All (${total})</button>
        <button type="button" class="mode-btn${curFilter === 'on' ? ' active' : ''}" data-filter="on">On (${onCount})</button>
        <button type="button" class="mode-btn${curFilter === 'off' ? ' active' : ''}" data-filter="off">Off (${offCount})</button>
      </div>
      <button class="btn" type="button" data-action="all-on">Enable all</button>
      <button class="btn" type="button" data-action="all-off">Disable all</button>
    `;
    body.appendChild(controls);

    const grid = document.createElement('div');
    grid.className = 'patches-grid';
    const emptyMsg = document.createElement('p');
    emptyMsg.className = 'muted small patch-empty-msg';
    emptyMsg.textContent = 'No patches match the current filter.';
    emptyMsg.hidden = true;

    const patchEls = new Map();
    const applyFilter = () => {
      const status = this._statusFilter.get(cardKey) || 'all';
      const q = this._patchQuery.get(cardKey) || '';
      let visible = 0;
      for (const [searchText, el] of patchEls) {
        const enabled = Boolean(patches[el.dataset.name]);
        const show = matchesPatchFilter(enabled, status, searchText, q);
        el.style.display = show ? '' : 'none';
        if (show) visible += 1;
      }
      emptyMsg.hidden = visible > 0 || patchEls.size === 0;
    };
    const updateFilterCounts = () => {
      const t = Object.keys(patches).length;
      const off = Object.values(patches).filter((v) => v === false).length;
      const on = t - off;
      const allBtn = controls.querySelector('[data-filter="all"]');
      const onBtn = controls.querySelector('[data-filter="on"]');
      const offBtn = controls.querySelector('[data-filter="off"]');
      if (allBtn) allBtn.textContent = `All (${t})`;
      if (onBtn) onBtn.textContent = `On (${on})`;
      if (offBtn) offBtn.textContent = `Off (${off})`;
    };
    const afterChange = () => {
      this._updateCounts(card, patches);
      updateFilterCounts();
      applyFilter();
      this._renderHintsInto(hintsSlot, repo, pkg, patches);
      this.onChange();
    };
    this._renderGridInto(grid, repo, pkg, patches, patchEls, meta, afterChange);
    applyFilter();
    body.appendChild(grid);
    body.appendChild(emptyMsg);

    // Text filter
    controls.querySelector('input[type=search]').addEventListener('input', (e) => {
      this._patchQuery.set(cardKey, e.target.value);
      applyFilter();
    });

    // Status filter switch (All / On / Off)
    controls.querySelectorAll('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const f = btn.dataset.filter;
        this._statusFilter.set(cardKey, f);
        controls.querySelectorAll('[data-filter]').forEach((b) => b.classList.toggle('active', b === btn));
        applyFilter();
      });
    });

    // Bulk actions
    controls.querySelector('[data-action=all-on]').addEventListener('click', () => {
      for (const name of Object.keys(patches)) patches[name] = true;
      for (const [, el] of patchEls) {
        const cb = el.querySelector('input');
        if (cb) cb.checked = true;
        el.classList.remove('disabled-patch');
      }
      afterChange();
    });
    controls.querySelector('[data-action=all-off]').addEventListener('click', () => {
      for (const name of Object.keys(patches)) patches[name] = false;
      for (const [, el] of patchEls) {
        const cb = el.querySelector('input');
        if (cb) cb.checked = false;
        el.classList.add('disabled-patch');
      }
      afterChange();
    });

    // Add / remove patches
    const actions = document.createElement('div');
    actions.className = 'patches-app-actions';
    actions.innerHTML = `
      <input type="text" placeholder="Add a patch (exact name as in upstream patches-list.json)…" />
      <button class="btn" type="button">+ Add patch</button>
      <button class="btn btn-danger" type="button" data-action="remove-app">Remove app</button>
    `;
    const addInput = actions.querySelector('input');
    const addBtn = actions.querySelector('button:not([data-action])');
    const submit = (defValue = true) => {
      const name = addInput.value.trim();
      if (!name) return;
      if (name in patches) {
        flashInput(addInput, 'already exists');
        return;
      }
      patches[name] = defValue;
      this._renderGridInto(grid, repo, pkg, patches, patchEls, meta, afterChange);
      addInput.value = '';
      afterChange();
    };
    addBtn.addEventListener('click', () => submit(true));
    addInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit(true);
    });
    actions.querySelector('[data-action=remove-app]').addEventListener('click', () => {
      if (!confirm(`Remove ${pkg} entirely? (You can re-add it later from upstream.)`)) return;
      delete this.data[repo][pkg];
      if (Object.keys(this.data[repo]).length === 0) delete this.data[repo];
      this._expanded.delete(cardKey);
      this.render();
      this.onChange();
    });

    body.appendChild(actions);
    card.appendChild(body);
    return card;
  }

  _renderExtraPatchesInto(container, pkg, appConfig, extraList) {
    container.innerHTML = '';
    const title = document.createElement('div');
    title.className = 'extra-patches-head';
    title.innerHTML = '<span>Extra patches active via <code>config.json</code></span>';
    container.appendChild(title);

    const list = document.createElement('div');
    list.className = 'extra-patches-list';
    for (const item of extraList) {
      const chip = document.createElement('div');
      chip.className = 'extra-patch-chip';
      const label = document.createElement('span');
      label.innerHTML = `<strong>${escapeHtml(item.name)}</strong> <span class="badge badge-extra">extra_patches</span> <code class="extra-patch-repo">${escapeHtml(item.repo)}</code>`;
      chip.appendChild(label);

      if (this.onRemoveExtraPatch && appConfig) {
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'btn btn-compact btn-subtle';
        rm.textContent = 'Remove';
        rm.title = `Remove ${item.name} from config.json extra_patches`;
        rm.addEventListener('click', () => this.onRemoveExtraPatch(pkg, item.repo, item.name));
        chip.appendChild(rm);
      }
      list.appendChild(chip);
    }
    container.appendChild(list);
  }

  _renderHintsInto(container, repo, pkg, patches) {
    container.innerHTML = '';
    const appConfig = this._appConfigFor(pkg);
    const meta = this.metaByRepo[repo] || null;
    const { warnings, microgSuggestion } = analyzeAppPatches({
      repo,
      pkg,
      appConfig,
      patchToggles: patches,
      meta,
    });

    for (const w of warnings) {
      const div = document.createElement('div');
      div.className = `alert ${w.kind === 'error' ? 'error' : 'info'} hint-compact`;
      div.textContent = w.message;
      container.appendChild(div);
    }

    if (microgSuggestion && this.onPinMicrog8 && appConfig) {
      const row = document.createElement('div');
      row.className = 'alert info hint-compact hint-action';
      const msg = document.createElement('span');
      msg.textContent = `"${microgSuggestion.patchName}" supports MicroG 8 via patch_options.${microgSuggestion.key}.`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-compact';
      btn.textContent = 'Pin MicroG 8';
      btn.addEventListener('click', () => {
        this.onPinMicrog8(pkg, microgSuggestion.patchName, microgSuggestion.key, microgSuggestion.value);
        this._renderHintsInto(container, repo, pkg, patches);
      });
      row.appendChild(msg);
      row.appendChild(btn);
      container.appendChild(row);
    }

    // Offer universal Morphe "Disable Play Store updates" when a non-cloned app
    // has no Play Store blocker enabled and doesn't use additional_patch_repos.
    const isCloned = Boolean(appConfig?.source_package);
    const canAddUniversal = Boolean(
      this.onAddExtraPatch &&
      appConfig &&
      !isCloned &&
      !appConfig.additional_patch_repos &&
      !hasPlayStoreBlocker(patches, appConfig) &&
      repo.toLowerCase() !== UNIVERSAL_PLAY_STORE_REPO.toLowerCase(),
    );
    if (canAddUniversal) {
      const row = document.createElement('div');
      row.className = 'alert info hint-compact hint-action';
      const msg = document.createElement('span');
      msg.textContent = `No Play Store update blocker active for this non-cloned app. You can add "${UNIVERSAL_PLAY_STORE_PATCH}" from ${UNIVERSAL_PLAY_STORE_REPO} via extra_patches.`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-compact';
      btn.textContent = '+ Disable Play Store updates';
      btn.addEventListener('click', () => this.onAddExtraPatch(pkg, UNIVERSAL_PLAY_STORE_REPO, UNIVERSAL_PLAY_STORE_PATCH));
      row.appendChild(msg);
      row.appendChild(btn);
      container.appendChild(row);
    }
  }

  _renderGridInto(grid, repo, pkg, patches, patchEls, meta, onToggle) {
    grid.innerHTML = '';
    patchEls.clear();
    const patchNames = Object.keys(patches).sort();
    for (const name of patchNames) {
      const pMeta = meta?.patches?.[name] || null;
      const id = `cb-${cssId(repo)}-${cssId(pkg)}-${cssId(name)}`;
      const label = document.createElement('label');
      label.className = `patch-item${patches[name] ? '' : ' disabled-patch'}`;
      label.dataset.name = name;

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = id;
      cb.checked = Boolean(patches[name]);
      cb.addEventListener('change', () => {
        patches[name] = cb.checked;
        label.classList.toggle('disabled-patch', !cb.checked);
        onToggle();
      });

      const content = document.createElement('span');
      content.className = 'patch-item-text';

      const titleRow = document.createElement('span');
      titleRow.className = 'patch-item-title';
      titleRow.textContent = name;
      if (pMeta) {
        if (pMeta.universal) {
          const b = document.createElement('span');
          b.className = 'badge badge-muted';
          b.textContent = 'universal';
          titleRow.appendChild(b);
        }
        if (pMeta.default) {
          const b = document.createElement('span');
          b.className = 'badge badge-ok';
          b.textContent = 'default';
          titleRow.appendChild(b);
        }
      }
      content.appendChild(titleRow);

      if (pMeta?.description) {
        const desc = document.createElement('span');
        desc.className = 'patch-item-desc';
        desc.textContent = pMeta.description;
        content.appendChild(desc);
      }
      if (pMeta?.options?.length) {
        const optHint = document.createElement('span');
        optHint.className = 'patch-item-opts';
        optHint.textContent = `Options: ${pMeta.options.map((o) => o.key).join(', ')}`;
        content.appendChild(optHint);
      }

      label.appendChild(cb);
      label.appendChild(content);
      grid.appendChild(label);

      const searchKey = `${name} ${pMeta?.description || ''}`.toLowerCase();
      patchEls.set(searchKey, label);
    }
  }

  _renderAddApp() {
    const card = document.createElement('div');
    card.className = 'cfg-card cfg-add-card';
    card.innerHTML = `
      <div class="cfg-card-head">
        <div>
          <h3>Add App to <code>patches.json</code></h3>
          <p class="cfg-card-sub">Paste the <code>owner/repo</code> slug and the Android package ID. Existing apps aren't overwritten.</p>
        </div>
      </div>
      <div class="cfg-grid cfg-grid-2">
        <label class="cfg-field">
          <span class="cfg-field-label">Patch repo *</span>
          <input type="text" placeholder="owner/repo (e.g. MorpheApp/morphe-patches)" id="new-repo" />
        </label>
        <label class="cfg-field">
          <span class="cfg-field-label">Package ID *</span>
          <input type="text" placeholder="com.example.package" id="new-pkg" />
        </label>
      </div>
      <div class="cfg-add-foot">
        <button class="btn" type="button" id="new-app-cancel">Cancel</button>
        <button class="btn primary" type="button" id="new-app-add">Add app</button>
      </div>
    `;
    card.querySelector('#new-app-cancel').addEventListener('click', () => {
      this._addingApp = false;
      this.render();
    });
    card.querySelector('#new-app-add').addEventListener('click', () => {
      const repo = card.querySelector('#new-repo').value.trim();
      const pkg = card.querySelector('#new-pkg').value.trim();
      if (!repo || !pkg) return;
      if (!this.data[repo]) this.data[repo] = {};
      if (!this.data[repo][pkg]) this.data[repo][pkg] = {};
      this._addingApp = false;
      this._expanded.add(`${repo}\u0000${pkg}`);
      this.render();
      this.onChange();
    });
    return card;
  }

  _updateCounts(card, patches) {
    const total = Object.keys(patches).length;
    const offCount = Object.values(patches).filter((v) => v === false).length;
    const counts = card.querySelector('.counts');
    counts.className = `counts counts-btn ${offCount > 0 ? 'counts-has-off' : 'counts-all-on'}`;
    counts.title = offCount > 0 ? 'Click to view only disabled patches' : 'All patches enabled';
    counts.innerHTML = `<span class="off">${offCount}</span> off / ${total}`;
  }

  _validate() {
    const result = validatePatches(this.data);
    this._lastValidation = result;
    this.warnings.innerHTML = '';
    if (!result.valid) {
      const box = document.createElement('div');
      box.className = 'alert error';
      box.innerHTML = `<strong>Invalid patches.json</strong><ul>` +
        result.errors.map((e) => `<li><code>${escapeHtml(e.path)}</code>: ${escapeHtml(e.message)}</li>`).join('') +
        `</ul>`;
      this.warnings.appendChild(box);
    }
    return result;
  }

  validate() { return this._validate(); }
}

// ---------------------------------------------------------------------------
// 3. Rendering & Interaction Helpers
// ---------------------------------------------------------------------------

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function cssId(s) {
  return String(s).replace(/[^a-zA-Z0-9_-]/g, '_');
}

function flashInput(input, msg) {
  const old = input.placeholder;
  input.placeholder = msg;
  input.style.borderColor = '#d4a72c';
  setTimeout(() => { input.placeholder = old; input.style.borderColor = ''; }, 1200);
}
