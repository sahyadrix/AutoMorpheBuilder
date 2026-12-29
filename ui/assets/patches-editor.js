/**
 * @file patches-editor.js
 * @description
 * Custom collapsible card editor for `patches.json`.
 *
 * Shape: `{ "owner/repo": { "com.pkg.id": { "Patch name": true|false } } }`
 *
 * Features:
 *   - Displays friendly `display_name` labels from loaded `config.json`.
 *   - Shows inline upstream patch descriptions, `default`, and `universal`
 *     badges loaded from `patch-meta.js`.
 *   - Shows live conflict warnings (duplicate Play Store blockers, conflicting
 *     microG patches, invalid `patch_options`) and a 1-click "Pin MicroG 8" button.
 */

import { validatePatches } from './validate.js';
import { analyzeAppPatches } from './patch-meta.js';

// ---------------------------------------------------------------------------
// 1. PatchesEditor Controller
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
    this.metaByRepo = {}; // { repo: { tag, patches } }
    this.mode = 'visual'; // 'visual' | 'raw'
    this._rawError = '';
    this._collapsed = new Set();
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

  render() {
    this.root.innerHTML = '';
    const repos = Object.keys(this.data);
    if (repos.length === 0) {
      if (this.mode === 'raw') {
        this._renderRawMode();
        return;
      }
      this.root.innerHTML = '<p class="muted">No apps configured. Load a file or fetch from GitHub to begin.</p>';
      return;
    }
    if (this.mode === 'raw') {
      this._renderRawMode();
      return;
    }
    repos.sort();
    for (const repo of repos) {
      const apps = this.data[repo] || {};
      const appPkgs = Object.keys(apps).sort();
      for (const pkg of appPkgs) {
        this.root.appendChild(this._renderApp(repo, pkg, apps[pkg] || {}));
      }
    }
    this.root.appendChild(this._renderAddApp());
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
    const card = document.createElement('div');
    card.className = 'patches-app';
    if (this._collapsed.has(cardKey)) card.classList.add('collapsed');
    card.dataset.repo = repo;
    card.dataset.pkg = pkg;

    const appConfig = this._appConfigFor(pkg);
    const meta = this.metaByRepo[repo] || null;
    const total = Object.keys(patches).length;
    const offCount = Object.values(patches).filter((v) => v === false).length;
    const displayTitle = appConfig?.display_name || appConfig?.name || pkg;
    const tagBadge = meta?.tag ? ` <span class="badge badge-muted">${escapeHtml(meta.tag)}</span>` : '';
    const cloneBadge = appConfig?.source_package ? ' <span class="badge badge-info">cloned</span>' : '';

    // ── head ──
    const head = document.createElement('div');
    head.className = 'patches-app-head';
    head.setAttribute('role', 'button');
    head.setAttribute('tabindex', '0');
    head.setAttribute('aria-expanded', card.classList.contains('collapsed') ? 'false' : 'true');
    head.innerHTML = `
      <span class="chevron" aria-hidden="true">▼</span>
      <div class="patches-app-title-wrap">
        <div class="title">${escapeHtml(displayTitle)}${cloneBadge}${tagBadge}</div>
        <div class="subtitle">${escapeHtml(pkg)} · ${escapeHtml(repo)}</div>
      </div>
      <span class="counts ${offCount > 0 ? 'counts-has-off' : 'counts-all-on'}">
        <span class="off">${offCount}</span> off / ${total}
      </span>
    `;
    const toggleCollapse = () => {
      const collapsed = card.classList.toggle('collapsed');
      if (collapsed) this._collapsed.add(cardKey);
      else this._collapsed.delete(cardKey);
      head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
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

    // ── body ──
    const body = document.createElement('div');
    body.className = 'patches-app-body';

    // Smart warnings / MicroG 8 hint slot
    const hintsSlot = document.createElement('div');
    hintsSlot.className = 'app-hints';
    this._renderHintsInto(hintsSlot, repo, pkg, patches);
    body.appendChild(hintsSlot);

    // search + bulk
    const controls = document.createElement('div');
    controls.className = 'patches-controls';
    controls.innerHTML = `
      <input type="search" placeholder="Filter patches (name or description)…" aria-label="Filter patches" />
      <button class="btn" type="button" data-action="all-on">Enable all</button>
      <button class="btn" type="button" data-action="all-off">Disable all</button>
    `;
    body.appendChild(controls);

    const grid = document.createElement('div');
    grid.className = 'patches-grid';
    const patchEls = new Map();
    const afterChange = () => {
      this._updateCounts(card, patches);
      this._renderHintsInto(hintsSlot, repo, pkg, patches);
      this.onChange();
    };
    this._renderGridInto(grid, repo, pkg, patches, patchEls, meta, afterChange);
    body.appendChild(grid);

    // Filter by patch name or description
    controls.querySelector('input[type=search]').addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase();
      for (const [searchText, el] of patchEls) {
        el.style.display = (!q || searchText.includes(q)) ? '' : 'none';
      }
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
      <button class="btn" type="button" data-action="remove-app">Remove app</button>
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
      this.render();
      this.onChange();
    });

    body.appendChild(actions);
    card.appendChild(body);
    return card;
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
      btn.className = 'btn';
      btn.textContent = 'Pin MicroG 8';
      btn.addEventListener('click', () => {
        this.onPinMicrog8(pkg, microgSuggestion.patchName, microgSuggestion.key, microgSuggestion.value);
        this._renderHintsInto(container, repo, pkg, patches);
      });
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
    card.className = 'patches-app';
    card.style.borderStyle = 'dashed';
    card.innerHTML = `
      <div class="patches-app-body" style="padding: 0.75rem;">
        <strong>Add an app to <code>patches.json</code></strong>
        <p class="muted small">Paste the <code>owner/repo</code> slug and the Android package id. Existing apps aren't overwritten.</p>
        <div class="patches-controls">
          <input type="text" placeholder="owner/repo (e.g. MorpheApp/morphe-patches)" id="new-repo" />
          <input type="text" placeholder="com.example.package" id="new-pkg" />
          <button class="btn primary" type="button" id="new-app-add">Add</button>
        </div>
      </div>
    `;
    card.querySelector('#new-app-add').addEventListener('click', () => {
      const repo = card.querySelector('#new-repo').value.trim();
      const pkg = card.querySelector('#new-pkg').value.trim();
      if (!repo || !pkg) return;
      if (!this.data[repo]) this.data[repo] = {};
      if (!this.data[repo][pkg]) this.data[repo][pkg] = {};
      this.render();
      this.onChange();
    });
    return card;
  }

  _updateCounts(card, patches) {
    const total = Object.keys(patches).length;
    const offCount = Object.values(patches).filter((v) => v === false).length;
    const counts = card.querySelector('.counts');
    counts.className = `counts ${offCount > 0 ? 'counts-has-off' : 'counts-all-on'}`;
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
// 2. Rendering & Interaction Helpers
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
