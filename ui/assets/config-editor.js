/**
 * @file config-editor.js
 * @description
 * Compact, card-based visual editor for `config.json`, replacing the bulky
 * nested JSONEditor (`barebones`) layout.
 *
 * Features:
 *   - Compact Global Settings & CLI card (architecture, changelog mode, toggles).
 *   - Searchable, collapsible per-app cards (collapsed by default so 20+ apps
 *     remain easy to scan), preserving expanded state across edits.
 *   - Friendly labels with monospace key tags for APK source overrides.
 *   - Visual editors for `additional_patch_repos`, `extra_patches` (matching
 *     the Patches tab chips + 1-click universal Play Store blocker preset),
 *     and `patch_options` (typed string / boolean / number rows).
 *   - Full-width per-app JSON editor with Format JSON & Apply, plus aligned
 *     Remove app footer.
 *   - Collapsible `download_urls` cache viewer/editor with 1-click clear.
 *   - Seamless Visual ↔ Raw JSON mode toggle.
 */

// ---------------------------------------------------------------------------
// 1. Constants & Pure Helpers
// ---------------------------------------------------------------------------

const ARCH_OPTIONS = ['arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64'];
const CHANGELOG_OPTIONS = ['summary', 'full'];
const CLI_BRANCH_OPTIONS = ['main', 'dev'];
const OVERRIDE_KEYS = ['apkmirror_path', 'apkpure_url', 'uptodown_url', 'apkcombo_url', 'apkcube_url'];
const ADVANCED_KEYS = ['additional_patch_repos', 'extra_patches', 'patch_options'];
const UNIVERSAL_REPO = 'MorpheApp/morphe-patches';
const UNIVERSAL_PLAY_STORE_PATCH = 'Disable Play Store updates';

/** @param {string} s */
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/** @param {object} obj */
function clone(obj) {
  return obj == null ? null : JSON.parse(JSON.stringify(obj));
}

/**
 * Count configured optional APK source overrides on one app entry.
 *
 * @param {object} app
 * @returns {number}
 */
export function countOverrides(app) {
  return OVERRIDE_KEYS.reduce((n, k) => n + (app?.[k] ? 1 : 0), 0);
}

/**
 * Count configured advanced patch config keys on one app entry.
 *
 * @param {object} app
 * @returns {number}
 */
export function countAdvanced(app) {
  return ADVANCED_KEYS.reduce((n, k) => n + (app?.[k] !== undefined ? 1 : 0), 0);
}

/**
 * Normalize `additional_patch_repos` entries into `{ repo, branch }[]` rows.
 *
 * @param {Array<string|{repo: string, branch?: string}>|undefined} list
 * @returns {Array<{ repo: string, branch: string }>}
 */
export function normalizeAdditionalRepos(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => {
      if (typeof item === 'string') return { repo: item.trim(), branch: 'main' };
      if (item && typeof item === 'object') {
        return { repo: String(item.repo || '').trim(), branch: String(item.branch || 'main').trim() || 'main' };
      }
      return null;
    })
    .filter((r) => r && r.repo);
}

/**
 * Serialize visual `{ repo, branch }` rows back into compact `config.json`
 * entries (bare string for `main`, object otherwise).
 *
 * @param {Array<{ repo: string, branch: string }>} rows
 * @returns {Array<string|{ repo: string, branch: string }>}
 */
export function serializeAdditionalRepos(rows) {
  return rows
    .filter((r) => r && r.repo.trim())
    .map((r) => {
      const repo = r.repo.trim();
      const branch = (r.branch || 'main').trim() || 'main';
      return branch === 'main' ? repo : { repo, branch };
    });
}

/**
 * Convert a patch option value into its typed form for `config.json`.
 *
 * @param {string|boolean|number} raw
 * @param {'string'|'boolean'|'number'} type
 * @returns {string|boolean|number}
 */
export function parseTypedOptionValue(raw, type) {
  if (type === 'boolean') return raw === true || raw === 'true';
  if (type === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  return String(raw ?? '');
}

/**
 * Detect the value type tag of an existing patch option value.
 *
 * @param {any} value
 * @returns {'string'|'boolean'|'number'}
 */
function optionValueType(value) {
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  return 'string';
}

/**
 * Build a labeled text/number input wrapped in `.cfg-field`.
 *
 * @param {object} opts
 * @returns {HTMLLabelElement}
 */
function makeInputField({ label, codeKey = '', value = '', type = 'text', placeholder = '', hint = '', min, max, onInput }) {
  const wrap = document.createElement('label');
  wrap.className = 'cfg-field';

  const title = document.createElement('span');
  title.className = 'cfg-field-label';
  title.textContent = label;
  if (codeKey) {
    const tag = document.createElement('code');
    tag.className = 'cfg-key-tag';
    tag.textContent = codeKey;
    title.appendChild(document.createTextNode(' '));
    title.appendChild(tag);
  }
  wrap.appendChild(title);

  const input = document.createElement('input');
  input.type = type;
  input.value = value ?? '';
  if (placeholder) input.placeholder = placeholder;
  if (min !== undefined) input.min = String(min);
  if (max !== undefined) input.max = String(max);
  input.addEventListener('input', () => onInput(input.value, input));
  wrap.appendChild(input);

  if (hint) {
    const small = document.createElement('small');
    small.className = 'cfg-field-hint';
    small.textContent = hint;
    wrap.appendChild(small);
  }
  return wrap;
}

/**
 * Build a labeled `<select>` wrapped in `.cfg-field`.
 *
 * @param {object} opts
 * @returns {HTMLLabelElement}
 */
function makeSelectField({ label, value, options, hint = '', onChange }) {
  const wrap = document.createElement('label');
  wrap.className = 'cfg-field';

  const title = document.createElement('span');
  title.className = 'cfg-field-label';
  title.textContent = label;
  wrap.appendChild(title);

  const select = document.createElement('select');
  for (const opt of options) {
    const o = document.createElement('option');
    o.value = typeof opt === 'string' ? opt : opt.value;
    o.textContent = typeof opt === 'string' ? opt : opt.label;
    if (String(value ?? '') === o.value) o.selected = true;
    select.appendChild(o);
  }
  select.addEventListener('change', () => onChange(select.value));
  wrap.appendChild(select);

  if (hint) {
    const small = document.createElement('small');
    small.className = 'cfg-field-hint';
    small.textContent = hint;
    wrap.appendChild(small);
  }
  return wrap;
}

// ---------------------------------------------------------------------------
// 2. ConfigEditor Component
// ---------------------------------------------------------------------------

export class ConfigEditor {
  /**
   * @param {HTMLElement} rootEl Container element (`#config-editor`).
   * @param {object} [options={}]
   * @param {() => void} [options.onChange] Invoked whenever config data mutates.
   */
  constructor(rootEl, options = {}) {
    this.root = rootEl;
    this.onChange = options.onChange || (() => {});
    this.data = null;
    this.mode = 'visual'; // 'visual' | 'raw'
    this._expanded = new Set();
    this._openSections = new Set();
    this._search = '';
    this._addingApp = false;
    this._rawError = '';
  }

  /** @param {object|null} value */
  setValue(value) {
    this.data = value ? clone(value) : null;
    this._rawError = '';
    this.render();
  }

  /** @returns {object|null} */
  getValue() {
    return this.data ? clone(this.data) : null;
  }

  /** @param {'visual'|'raw'} mode */
  setMode(mode) {
    if (mode !== 'visual' && mode !== 'raw') return;
    this.mode = mode;
    this._rawError = '';
    this.render();
  }

  /** Clear loaded data and reset view state. */
  clear() {
    this.data = null;
    this._expanded.clear();
    this._openSections.clear();
    this._search = '';
    this._addingApp = false;
    this._rawError = '';
    this.root.innerHTML = '';
  }

  _emitChange() {
    this.onChange();
  }

  _bindDetailsState(det, key) {
    if (this._openSections.has(key)) det.open = true;
    det.addEventListener('toggle', () => {
      if (det.open) this._openSections.add(key);
      else this._openSections.delete(key);
    });
  }

  render() {
    this.root.innerHTML = '';
    if (!this.data || typeof this.data !== 'object') {
      return;
    }
    if (this.mode === 'raw') {
      this._renderRawMode();
      return;
    }

    this.root.appendChild(this._renderGlobalCard());
    this.root.appendChild(this._renderAppsSection());
    this.root.appendChild(this._renderDownloadUrlsCard());
  }

  _renderRawMode() {
    const wrap = document.createElement('div');
    wrap.className = 'raw-json-wrap';

    const head = document.createElement('div');
    head.className = 'raw-json-head';
    head.innerHTML = `
      <div>
        <strong>Raw <code>config.json</code></strong>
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
    ta.value = JSON.stringify(this.data, null, 2) + '\n';
    ta.addEventListener('input', () => {
      try {
        const parsed = JSON.parse(ta.value);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Top-level config.json must be a JSON object.');
        }
        this.data = parsed;
        this._rawError = '';
        errBox.hidden = true;
        errBox.textContent = '';
        this._emitChange();
      } catch (err) {
        this._rawError = `Invalid JSON: ${err.message}`;
        errBox.hidden = false;
        errBox.textContent = this._rawError;
      }
    });
    head.querySelector('[data-action="format"]').addEventListener('click', () => {
      if (this._rawError) return;
      ta.value = JSON.stringify(this.data, null, 2) + '\n';
    });
    wrap.appendChild(ta);
    this.root.appendChild(wrap);
  }

  _renderGlobalCard() {
    const card = document.createElement('section');
    card.className = 'cfg-card';

    const head = document.createElement('div');
    head.className = 'cfg-card-head';
    head.innerHTML = `
      <div>
        <h3>Global Settings &amp; CLI</h3>
        <p class="cfg-card-sub">Shared build defaults and <code>morphe-desktop</code> CLI target.</p>
      </div>
    `;
    card.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'cfg-grid cfg-grid-4';

    grid.appendChild(makeSelectField({
      label: 'Preferred ABI',
      value: this.data.preferred_arch || 'arm64-v8a',
      options: ARCH_OPTIONS,
      onChange: (v) => {
        this.data.preferred_arch = v;
        this._emitChange();
      },
    }));

    grid.appendChild(makeSelectField({
      label: 'Telegram changelog',
      value: this.data.telegram_changelog || 'summary',
      options: [
        { value: 'summary', label: 'Summary (previews)' },
        { value: 'full', label: 'Full per-app notes' },
      ].filter((o) => CHANGELOG_OPTIONS.includes(o.value)),
      onChange: (v) => {
        this.data.telegram_changelog = v;
        this._emitChange();
      },
    }));

    grid.appendChild(makeInputField({
      label: 'CLI repository',
      value: this.data.cli?.repo || '',
      placeholder: 'MorpheApp/morphe-desktop',
      onInput: (v) => {
        if (!this.data.cli) this.data.cli = { repo: '', branch: 'main' };
        this.data.cli.repo = v.trim();
        this._emitChange();
      },
    }));

    grid.appendChild(makeSelectField({
      label: 'CLI branch',
      value: this.data.cli?.branch || 'main',
      options: CLI_BRANCH_OPTIONS,
      onChange: (v) => {
        if (!this.data.cli) this.data.cli = { repo: 'MorpheApp/morphe-desktop', branch: v };
        else this.data.cli.branch = v;
        this._emitChange();
      },
    }));

    card.appendChild(grid);

    const toggles = document.createElement('div');
    toggles.className = 'cfg-toggle-row';
    const addToggle = (key, title, desc, fallback) => {
      const label = document.createElement('label');
      label.className = 'cfg-toggle';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = key in this.data ? Boolean(this.data[key]) : fallback;
      cb.addEventListener('change', () => {
        this.data[key] = cb.checked;
        this._emitChange();
      });
      const text = document.createElement('span');
      text.innerHTML = `<strong>${escapeHtml(title)}</strong><small>${escapeHtml(desc)}</small>`;
      label.appendChild(cb);
      label.appendChild(text);
      toggles.appendChild(label);
    };
    addToggle('auto_update_urls', 'Auto-update URL cache', 'Persist resolved APK URLs into download_urls', true);
    addToggle('honor_patch_opt_ins', 'Honor patch opt-ins', 'Enable patches marked true in patches.json even if off upstream', false);
    card.appendChild(toggles);

    return card;
  }

  _renderAppsSection() {
    const section = document.createElement('section');
    section.className = 'cfg-apps-section';

    const repos = this.data.patch_repos && typeof this.data.patch_repos === 'object'
      ? this.data.patch_repos
      : {};
    const entries = Object.entries(repos).sort(([, a], [, b]) => {
      const la = (a?.display_name || a?.name || '').toLowerCase();
      const lb = (b?.display_name || b?.name || '').toLowerCase();
      return la.localeCompare(lb);
    });

    // Apps toolbar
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
    section.appendChild(bar);

    if (this._addingApp) {
      section.appendChild(this._renderAddAppForm());
    }

    const list = document.createElement('div');
    list.className = 'cfg-app-list';
    const cards = [];

    for (const [pkg, app] of entries) {
      const card = this._renderAppCard(pkg, app || {});
      const searchKey = `${app?.display_name || ''} ${app?.name || ''} ${pkg} ${app?.repo || ''} ${app?.source_package || ''}`.toLowerCase();
      card.dataset.search = searchKey;
      if (this._search && !searchKey.includes(this._search.toLowerCase())) {
        card.hidden = true;
      }
      cards.push(card);
      list.appendChild(card);
    }

    if (!entries.length) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.style.margin = '12px 4px';
      empty.textContent = 'No apps configured yet. Click "+ Add app" to add one.';
      list.appendChild(empty);
    }

    section.appendChild(list);

    const searchEl = bar.querySelector('.cfg-search');
    searchEl.addEventListener('input', () => {
      this._search = searchEl.value;
      const q = this._search.trim().toLowerCase();
      for (const card of cards) {
        card.hidden = Boolean(q && !card.dataset.search.includes(q));
      }
    });

    bar.querySelector('[data-action="expand-all"]').addEventListener('click', () => {
      for (const [pkg] of entries) this._expanded.add(pkg);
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

    return section;
  }

  _renderAddAppForm() {
    const form = document.createElement('div');
    form.className = 'cfg-card cfg-add-card';
    form.innerHTML = `
      <div class="cfg-card-head">
        <div>
          <h3>Add New App</h3>
          <p class="cfg-card-sub">Required fields to register a new build target in <code>patch_repos</code>.</p>
        </div>
      </div>
      <div class="cfg-grid cfg-grid-3">
        <label class="cfg-field">
          <span class="cfg-field-label">Package ID *</span>
          <input type="text" data-k="pkg" placeholder="com.example.app" />
        </label>
        <label class="cfg-field">
          <span class="cfg-field-label">Release slug (name) *</span>
          <input type="text" data-k="name" placeholder="example-app" />
        </label>
        <label class="cfg-field">
          <span class="cfg-field-label">Display name</span>
          <input type="text" data-k="display_name" placeholder="Example App" />
        </label>
        <label class="cfg-field">
          <span class="cfg-field-label">Patch repo *</span>
          <input type="text" data-k="repo" placeholder="MorpheApp/morphe-patches" />
        </label>
        <label class="cfg-field">
          <span class="cfg-field-label">Branch *</span>
          <input type="text" data-k="branch" value="main" placeholder="main" />
        </label>
      </div>
      <div class="alert error cfg-inline-err" hidden></div>
      <div class="cfg-add-foot">
        <button class="btn" type="button" data-action="cancel">Cancel</button>
        <button class="btn primary" type="button" data-action="create">Add app</button>
      </div>
    `;

    const errEl = form.querySelector('.cfg-inline-err');
    form.querySelector('[data-action="cancel"]').addEventListener('click', () => {
      this._addingApp = false;
      this.render();
    });
    form.querySelector('[data-action="create"]').addEventListener('click', () => {
      const val = (k) => form.querySelector(`[data-k="${k}"]`).value.trim();
      const pkg = val('pkg');
      const name = val('name');
      const repo = val('repo');
      const branch = val('branch') || 'main';
      const displayName = val('display_name');

      if (!pkg || !name || !repo) {
        errEl.hidden = false;
        errEl.textContent = 'Package ID, Release slug, and Patch repo are required.';
        return;
      }
      if (!this.data.patch_repos) this.data.patch_repos = {};
      if (pkg in this.data.patch_repos) {
        errEl.hidden = false;
        errEl.textContent = `${pkg} is already configured.`;
        return;
      }
      const entry = { name, repo, branch };
      if (displayName) entry.display_name = displayName;
      this.data.patch_repos[pkg] = entry;
      this._addingApp = false;
      this._expanded.add(pkg);
      this._emitChange();
      this.render();
    });

    return form;
  }

  _renderAppCard(pkg, app) {
    const isExpanded = this._expanded.has(pkg);
    const card = document.createElement('div');
    card.className = `cfg-app${isExpanded ? ' expanded' : ''}`;

    const displayTitle = app.display_name || app.name || pkg;
    const overrideCount = countOverrides(app);
    const advCount = countAdvanced(app);

    const badges = [];
    if (app.source_package) badges.push('<span class="badge badge-info">cloned</span>');
    if (app.apk_version_mode === 'experimental') badges.push('<span class="badge badge-warn">experimental</span>');
    if (app.pin_version || app.pin_patch_tag) badges.push('<span class="badge badge-muted">pinned</span>');
    if (app.min_sdk) badges.push(`<span class="badge badge-muted">API ${escapeHtml(app.min_sdk)}+</span>`);
    if (overrideCount > 0) badges.push(`<span class="badge badge-info">${overrideCount} override${overrideCount === 1 ? '' : 's'}</span>`);
    if (advCount > 0) badges.push(`<span class="badge badge-extra">${advCount} advanced</span>`);

    // Header
    const head = document.createElement('div');
    head.className = 'cfg-app-head';
    head.setAttribute('role', 'button');
    head.setAttribute('tabindex', '0');
    head.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
    head.innerHTML = `
      <span class="chevron" aria-hidden="true">▼</span>
      <div class="cfg-app-title-wrap">
        <div class="cfg-app-title">${escapeHtml(displayTitle)} ${badges.join(' ')}</div>
        <div class="cfg-app-sub">${escapeHtml(pkg)} · ${escapeHtml(app.repo || '—')}@${escapeHtml(app.branch || 'main')}</div>
      </div>
      <span class="cfg-app-slug"><code>${escapeHtml(app.name || 'unnamed')}</code></span>
    `;
    const toggle = () => {
      if (this._expanded.has(pkg)) this._expanded.delete(pkg);
      else this._expanded.add(pkg);
      this.render();
    };
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
    card.appendChild(head);

    if (!isExpanded) return card;

    // Expanded Body
    const body = document.createElement('div');
    body.className = 'cfg-app-body';

    const setOptStr = (key, raw) => {
      const trimmed = raw.trim();
      if (!trimmed) delete app[key];
      else app[key] = trimmed;
      this._emitChange();
    };

    // Core settings (3-col grid)
    const coreLabel = document.createElement('div');
    coreLabel.className = 'cfg-subhead';
    coreLabel.textContent = 'Core settings';
    body.appendChild(coreLabel);

    const coreGrid = document.createElement('div');
    coreGrid.className = 'cfg-grid cfg-grid-3';
    coreGrid.appendChild(makeInputField({
      label: 'Display name',
      value: app.display_name || '',
      placeholder: 'YouTube Music',
      onInput: (v) => setOptStr('display_name', v),
    }));
    coreGrid.appendChild(makeInputField({
      label: 'Release slug (name) *',
      value: app.name || '',
      placeholder: 'youtube',
      onInput: (v) => { app.name = v.trim(); this._emitChange(); },
    }));
    coreGrid.appendChild(makeSelectField({
      label: 'Target APK version',
      value: app.apk_version_mode || '',
      options: [
        { value: '', label: 'Recommended (default)' },
        { value: 'experimental', label: 'Experimental' },
      ],
      onChange: (v) => {
        if (!v) delete app.apk_version_mode;
        else app.apk_version_mode = v;
        this._emitChange();
      },
    }));
    coreGrid.appendChild(makeInputField({
      label: 'Patch repo *',
      value: app.repo || '',
      placeholder: 'owner/repo',
      onInput: (v) => { app.repo = v.trim(); this._emitChange(); },
    }));
    coreGrid.appendChild(makeInputField({
      label: 'Branch *',
      value: app.branch || 'main',
      placeholder: 'main',
      onInput: (v) => { app.branch = v.trim(); this._emitChange(); },
    }));
    coreGrid.appendChild(makeInputField({
      label: 'Source package (clones)',
      value: app.source_package || '',
      placeholder: 'Stock package ID (optional)',
      hint: 'Used for APK download & Play Store icon lookup.',
      onInput: (v) => setOptStr('source_package', v),
    }));
    body.appendChild(coreGrid);

    // Pins & SDK
    const pinLabel = document.createElement('div');
    pinLabel.className = 'cfg-subhead';
    pinLabel.textContent = 'Version & SDK pins';
    body.appendChild(pinLabel);

    const pinGrid = document.createElement('div');
    pinGrid.className = 'cfg-grid cfg-grid-3';
    pinGrid.appendChild(makeInputField({
      label: 'Minimum SDK (API)',
      type: 'number',
      min: 1,
      max: 99,
      value: app.min_sdk ?? '',
      placeholder: 'e.g. 28',
      onInput: (v) => {
        const trimmed = v.trim();
        if (!trimmed) delete app.min_sdk;
        else app.min_sdk = Number.parseInt(trimmed, 10);
        this._emitChange();
      },
    }));
    pinGrid.appendChild(makeInputField({
      label: 'Pin APK version',
      value: app.pin_version || '',
      placeholder: 'e.g. 20.44.38',
      onInput: (v) => setOptStr('pin_version', v),
    }));
    pinGrid.appendChild(makeInputField({
      label: 'Pin patch tag',
      value: app.pin_patch_tag || '',
      placeholder: 'e.g. v1.18.3',
      onInput: (v) => setOptStr('pin_patch_tag', v),
    }));
    body.appendChild(pinGrid);

    // Collapsible APK source overrides (friendly labels + monospace key tags)
    const overrides = document.createElement('details');
    overrides.className = 'cfg-details';
    this._bindDetailsState(overrides, `${pkg}:overrides`);
    overrides.innerHTML = `<summary>APK source overrides <span class="badge ${overrideCount > 0 ? 'badge-info' : 'badge-muted'}">${overrideCount} set</span></summary>`;
    const ovGrid = document.createElement('div');
    ovGrid.className = 'cfg-grid cfg-grid-2';
    ovGrid.appendChild(makeInputField({
      label: 'APKMirror path',
      codeKey: 'apkmirror_path',
      value: app.apkmirror_path || '',
      placeholder: 'publisher/package',
      onInput: (v) => setOptStr('apkmirror_path', v),
    }));
    ovGrid.appendChild(makeInputField({
      label: 'APKPure URL',
      codeKey: 'apkpure_url',
      value: app.apkpure_url || '',
      placeholder: 'https://apkpure.com/...',
      onInput: (v) => setOptStr('apkpure_url', v),
    }));
    ovGrid.appendChild(makeInputField({
      label: 'Uptodown URL',
      codeKey: 'uptodown_url',
      value: app.uptodown_url || '',
      placeholder: 'https://...en.uptodown.com/android',
      onInput: (v) => setOptStr('uptodown_url', v),
    }));
    ovGrid.appendChild(makeInputField({
      label: 'APKCombo URL',
      codeKey: 'apkcombo_url',
      value: app.apkcombo_url || '',
      placeholder: 'https://apkcombo.com/...',
      onInput: (v) => setOptStr('apkcombo_url', v),
    }));
    ovGrid.appendChild(makeInputField({
      label: 'APKCube URL',
      codeKey: 'apkcube_url',
      value: app.apkcube_url || '',
      placeholder: 'https://apkcube.com/...',
      onInput: (v) => setOptStr('apkcube_url', v),
    }));
    overrides.appendChild(ovGrid);
    body.appendChild(overrides);

    // Collapsible Visual Advanced patch config
    const adv = document.createElement('details');
    adv.className = 'cfg-details';
    this._bindDetailsState(adv, `${pkg}:adv`);
    adv.innerHTML = `<summary>Advanced patch config <span class="badge ${advCount > 0 ? 'badge-extra' : 'badge-muted'}">${advCount} set</span></summary>`;
    adv.appendChild(this._renderAdvancedVisual(pkg, app));
    body.appendChild(adv);

    // Full-width Per-app raw JSON editor with Format JSON & Apply
    const rawDet = document.createElement('details');
    rawDet.className = 'cfg-details cfg-app-raw';
    this._bindDetailsState(rawDet, `${pkg}:raw`);
    rawDet.innerHTML = '<summary>Edit this app as JSON</summary>';
    const rawTa = document.createElement('textarea');
    rawTa.className = 'cfg-json-ta';
    rawTa.spellcheck = false;
    rawTa.rows = 8;
    rawTa.value = JSON.stringify(app, null, 2);
    const rawErr = document.createElement('small');
    rawErr.className = 'cfg-json-err';
    rawErr.hidden = true;
    const rawActions = document.createElement('div');
    rawActions.className = 'cfg-raw-actions';
    rawActions.innerHTML = `
      <button class="btn btn-compact" type="button" data-action="format">Format JSON</button>
      <button class="btn btn-compact primary" type="button" data-action="apply">Apply app JSON</button>
    `;
    rawActions.querySelector('[data-action="format"]').addEventListener('click', () => {
      try {
        rawTa.value = JSON.stringify(JSON.parse(rawTa.value), null, 2);
        rawErr.hidden = true;
      } catch (e) {
        rawErr.hidden = false;
        rawErr.textContent = `Invalid JSON: ${e.message}`;
      }
    });
    rawActions.querySelector('[data-action="apply"]').addEventListener('click', () => {
      try {
        const parsed = JSON.parse(rawTa.value);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('App entry must be a JSON object.');
        }
        this.data.patch_repos[pkg] = parsed;
        rawErr.hidden = true;
        this._emitChange();
        this.render();
      } catch (e) {
        rawErr.hidden = false;
        rawErr.textContent = `Invalid JSON: ${e.message}`;
      }
    });
    rawDet.appendChild(rawTa);
    rawDet.appendChild(rawErr);
    rawDet.appendChild(rawActions);
    body.appendChild(rawDet);

    // Clean dedicated footer bar for destructive action
    const foot = document.createElement('div');
    foot.className = 'cfg-app-foot';
    const footNote = document.createElement('span');
    footNote.className = 'muted small';
    footNote.innerHTML = `Package: <code>${escapeHtml(pkg)}</code>`;
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn btn-compact btn-danger';
    removeBtn.textContent = 'Remove app';
    removeBtn.addEventListener('click', () => {
      if (!confirm(`Remove ${displayTitle} (${pkg}) from config.json?`)) return;
      delete this.data.patch_repos[pkg];
      this._expanded.delete(pkg);
      this._emitChange();
      this.render();
    });
    foot.appendChild(footNote);
    foot.appendChild(removeBtn);
    body.appendChild(foot);

    card.appendChild(body);
    return card;
  }

  _renderAdvancedVisual(pkg, app) {
    const stack = document.createElement('div');
    stack.className = 'cfg-adv-stack';

    const hasAdditional = Array.isArray(app.additional_patch_repos) && app.additional_patch_repos.length > 0;
    const hasExtra = app.extra_patches && typeof app.extra_patches === 'object' && Object.keys(app.extra_patches).length > 0;
    if (hasAdditional && hasExtra) {
      const warn = document.createElement('div');
      warn.className = 'alert error hint-compact';
      warn.textContent = 'Do not combine additional_patch_repos and extra_patches on the same app — remove one.';
      stack.appendChild(warn);
    }

    // 1. additional_patch_repos (visual rows)
    const addBlock = document.createElement('div');
    addBlock.className = 'cfg-adv-group';
    const addHead = document.createElement('div');
    addHead.className = 'cfg-adv-head';
    addHead.innerHTML = '<span class="cfg-field-label">Additional patch repos <code class="cfg-key-tag">additional_patch_repos</code></span><span class="muted small">Managed bundles (do not combine with extra_patches)</span>';
    addBlock.appendChild(addHead);

    const rows = normalizeAdditionalRepos(app.additional_patch_repos);
    const commitRows = (nextRows) => {
      const serialized = serializeAdditionalRepos(nextRows);
      if (serialized.length > 0) app.additional_patch_repos = serialized;
      else delete app.additional_patch_repos;
      this._emitChange();
      this.render();
    };
    if (rows.length > 0) {
      const list = document.createElement('div');
      list.className = 'cfg-row-list';
      rows.forEach((row, idx) => {
        const el = document.createElement('div');
        el.className = 'cfg-inline-row';
        const repoIn = document.createElement('input');
        repoIn.type = 'text';
        repoIn.value = row.repo;
        repoIn.placeholder = 'owner/repo';
        repoIn.addEventListener('change', () => {
          rows[idx].repo = repoIn.value.trim();
          commitRows(rows);
        });
        const brIn = document.createElement('input');
        brIn.type = 'text';
        brIn.value = row.branch;
        brIn.className = 'cfg-branch-in';
        brIn.placeholder = 'main';
        brIn.addEventListener('change', () => {
          rows[idx].branch = brIn.value.trim() || 'main';
          commitRows(rows);
        });
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'btn btn-compact btn-subtle';
        rm.textContent = 'Remove';
        rm.addEventListener('click', () => {
          rows.splice(idx, 1);
          commitRows(rows);
        });
        el.appendChild(repoIn);
        el.appendChild(brIn);
        el.appendChild(rm);
        list.appendChild(el);
      });
      addBlock.appendChild(list);
    }
    const addRepoRow = document.createElement('div');
    addRepoRow.className = 'cfg-inline-row cfg-add-row';
    addRepoRow.innerHTML = `
      <input type="text" data-k="repo" placeholder="owner/extra-patches" />
      <input type="text" data-k="branch" class="cfg-branch-in" value="main" placeholder="branch" />
      <button class="btn btn-compact" type="button" data-action="add">+ Add repo</button>
    `;
    addRepoRow.querySelector('[data-action="add"]').addEventListener('click', () => {
      const r = addRepoRow.querySelector('[data-k="repo"]').value.trim();
      const b = addRepoRow.querySelector('[data-k="branch"]').value.trim() || 'main';
      if (!r) return;
      commitRows([...rows, { repo: r, branch: b }]);
    });
    addBlock.appendChild(addRepoRow);
    stack.appendChild(addBlock);

    // 2. extra_patches (matching violet chips from Patches tab)
    const exBlock = document.createElement('div');
    exBlock.className = 'cfg-adv-group';
    const exHead = document.createElement('div');
    exHead.className = 'cfg-adv-head';
    exHead.innerHTML = '<span class="cfg-field-label">Extra patches <code class="cfg-key-tag">extra_patches</code></span>';
    const alreadyHasUniversal = Boolean(
      app.extra_patches?.[UNIVERSAL_REPO]?.includes(UNIVERSAL_PLAY_STORE_PATCH),
    );
    if (!alreadyHasUniversal && !app.source_package && !hasAdditional) {
      const preset = document.createElement('button');
      preset.type = 'button';
      preset.className = 'btn btn-compact';
      preset.textContent = '+ Disable Play Store updates';
      preset.addEventListener('click', () => {
        if (!app.extra_patches) app.extra_patches = {};
        const arr = app.extra_patches[UNIVERSAL_REPO] || [];
        if (!arr.includes(UNIVERSAL_PLAY_STORE_PATCH)) arr.push(UNIVERSAL_PLAY_STORE_PATCH);
        app.extra_patches[UNIVERSAL_REPO] = arr;
        this._emitChange();
        this.render();
      });
      exHead.appendChild(preset);
    }
    exBlock.appendChild(exHead);

    if (hasExtra) {
      const exList = document.createElement('div');
      exList.className = 'extra-patches-list';
      for (const [repo, names] of Object.entries(app.extra_patches)) {
        if (!Array.isArray(names)) continue;
        names.forEach((name, idx) => {
          const chip = document.createElement('div');
          chip.className = 'extra-patch-chip cfg-extra-chip';
          chip.innerHTML = `<span><strong>${escapeHtml(name)}</strong> <span class="badge badge-extra">extra_patches</span> <code class="extra-patch-repo">${escapeHtml(repo)}</code></span>`;
          const rm = document.createElement('button');
          rm.type = 'button';
          rm.className = 'btn btn-compact btn-subtle';
          rm.textContent = 'Remove';
          rm.addEventListener('click', () => {
            app.extra_patches[repo].splice(idx, 1);
            if (app.extra_patches[repo].length === 0) delete app.extra_patches[repo];
            if (Object.keys(app.extra_patches).length === 0) delete app.extra_patches;
            this._emitChange();
            this.render();
          });
          chip.appendChild(rm);
          exList.appendChild(chip);
        });
      }
      exBlock.appendChild(exList);
    }
    const addExRow = document.createElement('div');
    addExRow.className = 'cfg-inline-row cfg-add-row';
    addExRow.innerHTML = `
      <input type="text" data-k="repo" placeholder="MorpheApp/morphe-patches" />
      <input type="text" data-k="patch" placeholder="Exact patch name" />
      <button class="btn btn-compact" type="button" data-action="add">+ Add patch</button>
    `;
    addExRow.querySelector('[data-action="add"]').addEventListener('click', () => {
      const r = addExRow.querySelector('[data-k="repo"]').value.trim();
      const p = addExRow.querySelector('[data-k="patch"]').value.trim();
      if (!r || !p) return;
      if (!app.extra_patches) app.extra_patches = {};
      if (!Array.isArray(app.extra_patches[r])) app.extra_patches[r] = [];
      if (!app.extra_patches[r].includes(p)) app.extra_patches[r].push(p);
      this._emitChange();
      this.render();
    });
    exBlock.appendChild(addExRow);
    stack.appendChild(exBlock);

    // 3. patch_options (grouped typed key/value rows)
    const optBlock = document.createElement('div');
    optBlock.className = 'cfg-adv-group';
    const optHead = document.createElement('div');
    optHead.className = 'cfg-adv-head';
    optHead.innerHTML = '<span class="cfg-field-label">Patch options <code class="cfg-key-tag">patch_options</code></span><span class="muted small">Typed key/value settings per patch</span>';
    optBlock.appendChild(optHead);

    const optMap = app.patch_options && typeof app.patch_options === 'object' ? app.patch_options : {};
    for (const [patchName, settings] of Object.entries(optMap)) {
      if (!settings || typeof settings !== 'object') continue;
      const grp = document.createElement('div');
      grp.className = 'cfg-opt-group';
      const grpHead = document.createElement('div');
      grpHead.className = 'cfg-opt-group-head';
      grpHead.innerHTML = `<strong>${escapeHtml(patchName)}</strong>`;
      const rmGrp = document.createElement('button');
      rmGrp.type = 'button';
      rmGrp.className = 'btn btn-compact btn-subtle';
      rmGrp.textContent = 'Remove group';
      rmGrp.addEventListener('click', () => {
        delete app.patch_options[patchName];
        if (Object.keys(app.patch_options).length === 0) delete app.patch_options;
        this._emitChange();
        this.render();
      });
      grpHead.appendChild(rmGrp);
      grp.appendChild(grpHead);

      for (const [optKey, optVal] of Object.entries(settings)) {
        const curType = optionValueType(optVal);
        const row = document.createElement('div');
        row.className = 'cfg-opt-row';
        const keyCode = document.createElement('code');
        keyCode.className = 'cfg-opt-key';
        keyCode.textContent = optKey;

        const typeSel = document.createElement('select');
        typeSel.className = 'cfg-opt-type';
        for (const t of ['string', 'boolean', 'number']) {
          const o = document.createElement('option');
          o.value = t;
          o.textContent = t;
          if (t === curType) o.selected = true;
          typeSel.appendChild(o);
        }

        let valControl;
        if (curType === 'boolean') {
          valControl = document.createElement('select');
          for (const b of ['true', 'false']) {
            const o = document.createElement('option');
            o.value = b;
            o.textContent = b;
            if (String(optVal) === b) o.selected = true;
            valControl.appendChild(o);
          }
          valControl.addEventListener('change', () => {
            app.patch_options[patchName][optKey] = parseTypedOptionValue(valControl.value, 'boolean');
            this._emitChange();
          });
        } else {
          valControl = document.createElement('input');
          valControl.type = curType === 'number' ? 'number' : 'text';
          valControl.value = String(optVal);
          valControl.addEventListener('input', () => {
            app.patch_options[patchName][optKey] = parseTypedOptionValue(valControl.value, curType);
            this._emitChange();
          });
        }

        typeSel.addEventListener('change', () => {
          app.patch_options[patchName][optKey] = parseTypedOptionValue(
            typeSel.value === 'boolean' ? 'true' : (typeSel.value === 'number' ? 0 : String(optVal)),
            typeSel.value,
          );
          this._emitChange();
          this.render();
        });

        const rmOpt = document.createElement('button');
        rmOpt.type = 'button';
        rmOpt.className = 'btn btn-compact btn-subtle';
        rmOpt.textContent = '×';
        rmOpt.title = `Remove ${optKey}`;
        rmOpt.addEventListener('click', () => {
          delete app.patch_options[patchName][optKey];
          if (Object.keys(app.patch_options[patchName]).length === 0) delete app.patch_options[patchName];
          if (Object.keys(app.patch_options || {}).length === 0) delete app.patch_options;
          this._emitChange();
          this.render();
        });

        row.appendChild(keyCode);
        row.appendChild(typeSel);
        row.appendChild(valControl);
        row.appendChild(rmOpt);
        grp.appendChild(row);
      }

      optBlock.appendChild(grp);
    }

    const addOptRow = document.createElement('div');
    addOptRow.className = 'cfg-inline-row cfg-add-row cfg-add-opt-row';
    addOptRow.innerHTML = `
      <input type="text" data-k="patch" placeholder="Patch name (e.g. GmsCore support)" />
      <input type="text" data-k="key" placeholder="Option key" />
      <input type="text" data-k="val" placeholder="Value" />
      <button class="btn btn-compact" type="button" data-action="add">+ Add option</button>
    `;
    addOptRow.querySelector('[data-action="add"]').addEventListener('click', () => {
      const pn = addOptRow.querySelector('[data-k="patch"]').value.trim();
      const k = addOptRow.querySelector('[data-k="key"]').value.trim();
      const v = addOptRow.querySelector('[data-k="val"]').value;
      if (!pn || !k) return;
      if (!app.patch_options) app.patch_options = {};
      if (!app.patch_options[pn]) app.patch_options[pn] = {};
      app.patch_options[pn][k] = v;
      this._emitChange();
      this.render();
    });
    optBlock.appendChild(addOptRow);
    stack.appendChild(optBlock);

    return stack;
  }

  _renderDownloadUrlsCard() {
    const cache = this.data.download_urls && typeof this.data.download_urls === 'object'
      ? this.data.download_urls
      : null;
    const appCount = cache ? Object.keys(cache).length : 0;
    const entryCount = cache
      ? Object.values(cache).reduce((sum, v) => sum + (v && typeof v === 'object' ? Object.keys(v).length : 0), 0)
      : 0;

    const det = document.createElement('details');
    det.className = 'cfg-card cfg-cache-card';
    this._bindDetailsState(det, '__cache__');
    det.innerHTML = `
      <summary>
        <span><strong>Resolved APK URL cache</strong> <span class="muted small">(<code>download_urls</code>)</span></span>
        <span class="badge badge-muted">${appCount} app${appCount === 1 ? '' : 's'} · ${entryCount} URL${entryCount === 1 ? '' : 's'}</span>
      </summary>
    `;

    const inner = document.createElement('div');
    inner.className = 'cfg-cache-body';
    const note = document.createElement('p');
    note.className = 'muted small';
    note.style.margin = '0 0 8px';
    note.textContent = 'Auto-populated by pre_download_apks.sh when auto_update_urls is enabled.';
    inner.appendChild(note);

    const ta = document.createElement('textarea');
    ta.className = 'cfg-json-ta';
    ta.spellcheck = false;
    ta.rows = 8;
    ta.value = cache ? JSON.stringify(cache, null, 2) : '{}';
    const err = document.createElement('small');
    err.className = 'cfg-json-err';
    err.hidden = true;

    const btnRow = document.createElement('div');
    btnRow.className = 'cfg-add-foot';
    btnRow.innerHTML = `
      <button class="btn btn-compact btn-danger" type="button" data-action="clear-cache">Clear cache</button>
      <button class="btn btn-compact primary" type="button" data-action="apply-cache">Apply cache JSON</button>
    `;
    btnRow.querySelector('[data-action="clear-cache"]').addEventListener('click', () => {
      if (!confirm('Clear cached download_urls? They will be re-resolved on the next build.')) return;
      delete this.data.download_urls;
      this._emitChange();
      this.render();
    });
    btnRow.querySelector('[data-action="apply-cache"]').addEventListener('click', () => {
      try {
        const parsed = JSON.parse(ta.value.trim() || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('download_urls must be a JSON object.');
        }
        if (Object.keys(parsed).length === 0) delete this.data.download_urls;
        else this.data.download_urls = parsed;
        err.hidden = true;
        this._emitChange();
        this.render();
      } catch (e) {
        err.hidden = false;
        err.textContent = `Invalid JSON: ${e.message}`;
      }
    });

    inner.appendChild(ta);
    inner.appendChild(err);
    inner.appendChild(btnRow);
    det.appendChild(inner);
    return det;
  }
}
