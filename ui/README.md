# AutoMorpheBuilder UI

Zero-build, static browser editor for `config.json` and `patches.json`, deployed to GitHub Pages at **https://sahyadrix.github.io/AutoMorpheBuilder/** via `.github/workflows/pages.yml` whenever `ui/**`, `schemas/config.schema.json`, or `.github/workflows/pages.yml` changes.

## Features

- **Patches Editor (`patches.json`)**: Synced 1:1 with the Config tab (same alphabetical `display_name || name || pkg` order, collapsed by default, shared app filter / `Expand all` / `Collapse all` / inline `+ Add app` toolbar). Displays active `extra_patches` from `config.json` (e.g. universal `MorpheApp/morphe-patches` → `"Disable Play Store updates"`) with 1-click add/remove helpers, live patch search, bulk enable/disable, `default` / `universal` / `cloned` badges, conflict detection, invalid `patch_options` checks, 1-click **Pin MicroG 8**, and a **Visual / Raw JSON** mode toggle.
- **Config Editor (`config.json`)**: Compact card-based editor (`ui/assets/config-editor.js`) with a Global Settings & CLI card, searchable/collapsible per-app cards (collapsed by default), inline `+ Add app`, collapsible APK source overrides & advanced JSON fields, `download_urls` cache manager, and a **Visual / Raw JSON** mode toggle with live `validateConfig()` validation.
- **Atomic Dual-File Commits**: Changes to `patches.json` and `config.json` are tracked live by the sticky **Commit…** button, tab dirty dots, and floating **Commit Dock**. Saving bundles all modified files into **one Git Data API commit** (1 CI run, 1 CodeQL run, zero partial state) — or opens a pull request.
- **Zero Backend / PAT Security**: No secrets are embedded in the static site. Sign in with a fine-grained GitHub PAT scoped to `sahyadrix/AutoMorpheBuilder`:
  - `Contents: Read and write` (required to commit or open PRs)
  - `Actions: Read and write` (optional, to trigger `morphe-build.yml` after committing)
  - Stored in `sessionStorage` by default (cleared on tab close), or `localStorage` only when **Remember in this browser** is checked. Sent exclusively to `https://api.github.com`.
- **Keyboard Shortcuts & Guards**:
  - `Ctrl+S` / `Cmd+S` — open the atomic Commit modal from any tab
  - `Escape` — dismiss `#pat-modal` or `#save-modal` (also works via **`×`**, **Cancel**, and backdrop click)
  - `Enter` / `Space` — toggle focused app cards
  - Unsaved-changes `beforeunload` browser guard
- **Theme & Schedules**: Cycles `auto` → `light` → `dark` (persisted in `localStorage` under `amb-ui-theme`). All build schedules are displayed in **IST** (`07:25 AM, 03:25 PM, and 11:25 PM IST`).

## Layout

| Path | Purpose |
|---|---|
| `ui/index.html` | Page structure, About bento grid, modals (`#pat-modal`, `#save-modal`), and Commit Dock |
| `ui/assets/app.css` | Design tokens (light/dark), frosted-glass layout, modal scoping, responsive mobile rules |
| `ui/assets/app.js` | Main controller, dirty tracking, modal dismiss helpers, status strip, and commit flow |
| `ui/assets/auth.js` | PAT storage, GitHub REST/Git Data API helpers (`commitFiles`, `pushAsPR`, `dispatchWorkflow`) |
| `ui/assets/config-editor.js` | Compact card-based `config.json` editor with Visual / Raw JSON toggle |
| `ui/assets/patches-editor.js` | Collapsible app/patch card editor with preserved collapse state |
| `ui/assets/patch-meta.js` | Upstream `patches-list.json` fetcher (6h `localStorage` cache) and conflict analyzer |
| `ui/assets/validate.js` | Browser-side validator mirroring `schemas/config.schema.json` |
| `ui/assets/logo-hd.png` | Mirror of root `assets/logo-hd.png` (GitHub Pages uploads only `ui/`) |
| `ui/assets/favicon.png` | `64×64` PNG favicon generated from `assets/logo-hd.png` |
| `ui/test/*.test.mjs` | Node built-in test runner unit and regression smoke tests |

> **Asset sync & cache-busting:** GitHub Pages publishes only the `ui/` directory, so `ui/assets/logo-hd.png` must stay byte-identical to root `assets/logo-hd.png` (`ui/test/ui-smoke.test.mjs` enforces SHA-256 parity). During deploy, `.github/workflows/pages.yml` runs `.github/scripts/stamp-ui-assets.js` to append `?v=<short-sha>` to local CSS, JS, image, and ES-module import URLs so browsers pick up updates immediately without hard-refreshing.

## Local Development & Tests

Serve `ui/` from any static HTTP server (ES modules require HTTP rather than `file://`):

```bash
npx serve ui
# or: python -m http.server 8080 -d ui
```

Run the UI test suite:

```bash
npm run test:ui
```

## Attribution

Based on MIT-licensed [nxn94/AutoMorpheBuilder-UI](https://github.com/nxn94/AutoMorpheBuilder-UI) (see `ui/LICENSE`).
