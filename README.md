<div align="center">

<img src="assets/logo-hd.png" alt="AutoMorpheBuilder logo" width="160" />

# AutoMorpheBuilder

**Automated GitHub Actions pipeline that builds, signs, and publishes Obtainium-ready Android APKs using [Morphe patches](https://github.com/MorpheApp/morphe-patches), [morphe-desktop](https://github.com/MorpheApp/morphe-desktop), and [APKEditor](https://github.com/REAndroid/APKEditor).**

<!-- Live status & repo badges (adaptive light/dark via <picture> + Shields.io style=flat) -->
<p align="center">
  <a href="https://github.com/sahyadrix/AutoMorpheBuilder/actions/workflows/ci.yml">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/actions/workflow/status/sahyadrix/AutoMorpheBuilder/ci.yml?branch=main&amp;style=flat&amp;label=CI&amp;labelColor=0f172a&amp;logo=githubactions&amp;logoColor=38bdf8" />
      <source media="(prefers-color-scheme: light)" srcset="https://img.shields.io/github/actions/workflow/status/sahyadrix/AutoMorpheBuilder/ci.yml?branch=main&amp;style=flat&amp;label=CI&amp;labelColor=e2e8f0&amp;logo=githubactions&amp;logoColor=0369a1" />
      <img alt="CI" src="https://img.shields.io/github/actions/workflow/status/sahyadrix/AutoMorpheBuilder/ci.yml?branch=main&amp;style=flat&amp;label=CI&amp;labelColor=0f172a&amp;logo=githubactions&amp;logoColor=38bdf8" />
    </picture>
  </a>
  <a href="https://github.com/sahyadrix/AutoMorpheBuilder/actions/workflows/codeql.yml">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/actions/workflow/status/sahyadrix/AutoMorpheBuilder/codeql.yml?branch=main&amp;style=flat&amp;label=CodeQL&amp;labelColor=0f172a&amp;logo=github&amp;logoColor=22d3ee" />
      <source media="(prefers-color-scheme: light)" srcset="https://img.shields.io/github/actions/workflow/status/sahyadrix/AutoMorpheBuilder/codeql.yml?branch=main&amp;style=flat&amp;label=CodeQL&amp;labelColor=e2e8f0&amp;logo=github&amp;logoColor=0e7490" />
      <img alt="CodeQL" src="https://img.shields.io/github/actions/workflow/status/sahyadrix/AutoMorpheBuilder/codeql.yml?branch=main&amp;style=flat&amp;label=CodeQL&amp;labelColor=0f172a&amp;logo=github&amp;logoColor=22d3ee" />
    </picture>
  </a>
  <a href="https://github.com/sahyadrix/AutoMorpheBuilder/actions/workflows/morphe-build.yml">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/actions/workflow/status/sahyadrix/AutoMorpheBuilder/morphe-build.yml?branch=main&amp;style=flat&amp;label=Build&amp;labelColor=0f172a&amp;logo=android&amp;logoColor=60a5fa" />
      <source media="(prefers-color-scheme: light)" srcset="https://img.shields.io/github/actions/workflow/status/sahyadrix/AutoMorpheBuilder/morphe-build.yml?branch=main&amp;style=flat&amp;label=Build&amp;labelColor=e2e8f0&amp;logo=android&amp;logoColor=1d4ed8" />
      <img alt="Build" src="https://img.shields.io/github/actions/workflow/status/sahyadrix/AutoMorpheBuilder/morphe-build.yml?branch=main&amp;style=flat&amp;label=Build&amp;labelColor=0f172a&amp;logo=android&amp;logoColor=60a5fa" />
    </picture>
  </a>
  <a href="https://sahyadrix.github.io/AutoMorpheBuilder/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/actions/workflow/status/sahyadrix/AutoMorpheBuilder/pages.yml?branch=main&amp;style=flat&amp;label=Pages&amp;labelColor=0f172a&amp;logo=githubpages&amp;logoColor=a78bfa" />
      <source media="(prefers-color-scheme: light)" srcset="https://img.shields.io/github/actions/workflow/status/sahyadrix/AutoMorpheBuilder/pages.yml?branch=main&amp;style=flat&amp;label=Pages&amp;labelColor=e2e8f0&amp;logo=githubpages&amp;logoColor=6d28d9" />
      <img alt="Pages" src="https://img.shields.io/github/actions/workflow/status/sahyadrix/AutoMorpheBuilder/pages.yml?branch=main&amp;style=flat&amp;label=Pages&amp;labelColor=0f172a&amp;logo=githubpages&amp;logoColor=a78bfa" />
    </picture>
  </a>
  <a href="LICENSE">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/badge/license-GPL--3.0-2563eb?style=flat&amp;labelColor=0f172a&amp;logo=gnu&amp;logoColor=94a3b8" />
      <source media="(prefers-color-scheme: light)" srcset="https://img.shields.io/badge/license-GPL--3.0-2563eb?style=flat&amp;labelColor=e2e8f0&amp;logo=gnu&amp;logoColor=334155" />
      <img alt="License: GPL-3.0" src="https://img.shields.io/badge/license-GPL--3.0-2563eb?style=flat&amp;labelColor=0f172a&amp;logo=gnu&amp;logoColor=94a3b8" />
    </picture>
  </a>
  <a href="https://github.com/sahyadrix/AutoMorpheBuilder">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/stars/sahyadrix/AutoMorpheBuilder?style=flat&amp;label=stars&amp;labelColor=0f172a&amp;color=0284c7&amp;logo=github&amp;logoColor=38bdf8" />
      <source media="(prefers-color-scheme: light)" srcset="https://img.shields.io/github/stars/sahyadrix/AutoMorpheBuilder?style=flat&amp;label=stars&amp;labelColor=e2e8f0&amp;color=0284c7&amp;logo=github&amp;logoColor=0284c7" />
      <img alt="GitHub stars" src="https://img.shields.io/github/stars/sahyadrix/AutoMorpheBuilder?style=flat&amp;label=stars&amp;labelColor=0f172a&amp;color=0284c7&amp;logo=github&amp;logoColor=38bdf8" />
    </picture>
  </a>
  <a href="https://github.com/sahyadrix/AutoMorpheBuilder/forks">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://img.shields.io/github/forks/sahyadrix/AutoMorpheBuilder?style=flat&amp;label=forks&amp;labelColor=0f172a&amp;color=7c3aed&amp;logo=git&amp;logoColor=a78bfa" />
      <source media="(prefers-color-scheme: light)" srcset="https://img.shields.io/github/forks/sahyadrix/AutoMorpheBuilder?style=flat&amp;label=forks&amp;labelColor=e2e8f0&amp;color=7c3aed&amp;logo=git&amp;logoColor=6d28d9" />
      <img alt="GitHub forks" src="https://img.shields.io/github/forks/sahyadrix/AutoMorpheBuilder?style=flat&amp;label=forks&amp;labelColor=0f172a&amp;color=7c3aed&amp;logo=git&amp;logoColor=a78bfa" />
    </picture>
  </a>
</p>

[Quick Start](SETUP.md) · [Releases & Obtainium](#releases--obtainium) · [Workflows](#workflows) · [Secrets](#required-secrets) · [Architecture](docs/architecture.md) · [Troubleshooting](docs/troubleshooting.md)

</div>

---

Forking for personal use is encouraged. Add or remove apps by editing `config.json` `patch_repos` — no workflow changes needed. [Optional Telegram notifications](docs/release-process.md#optional-telegram-notifications) send run overviews and app-specific patch changelogs.

## Browser configuration UI

**[Open AutoMorpheBuilder UI](https://sahyadrix.github.io/AutoMorpheBuilder/)** to load, edit, and validate `config.json` and `patches.json` in your browser. Download the edited files — or sign in with a fine-grained GitHub PAT (`contents: write`, optional `actions: write`) to commit both files together in one atomic commit and optionally trigger a build. Keep signing secrets strictly in GitHub Actions — see [SETUP.md](SETUP.md) for the full walkthrough.

Patch sources can come from GitHub, [GitLab.com](docs/configuration.md#gitlab-patch-sources), or [Codeberg](docs/configuration.md#codeberg-patch-sources). To combine multiple sources for one app, set [`additional_patch_repos`](docs/configuration.md#additional_patch_repos-optional). Each source keeps its own patch toggles, and the builder picks the newest APK version supported by all enabled patches.

---

## Releases & Obtainium

Releases contain signed APKs, `SHA256SUMS`, and `build-inputs.json`, tagged `<app>-v<base-version>-<patches-version>`. Badges reflect apps configured to build (not necessarily apps with a published APK) and automatically follow the repository named below — forks refresh them on their first default-branch publish or by running **Update patches.json from upstream repos**. See [Set up Obtainium](SETUP.md#7-set-up-obtainium) for manual setup.

<!-- BEGIN AUTOGENERATED: obtainium-table -->
[Browse published releases](https://github.com/sahyadrix/AutoMorpheBuilder/releases) from `sahyadrix/AutoMorpheBuilder` · [Import all 20 apps (Obtainium JSON)](obtainium-export.json).

<p align="center">
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.androxus.touchthenotch%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22Action%20Notch%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Eaction-notch%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Eaction-notch-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Action%20Notch%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/action-notch.svg" alt="Add Action Notch to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.thesortdapp.sortd%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22Albo%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Ealbo%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Ealbo-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Albo%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/albo.svg" alt="Add Albo to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.lemon.lvoverseas%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22CapCut%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Ecapcut%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Ecapcut-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22CapCut%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/capcut.svg" alt="Add CapCut to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.facebook.katana%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22Facebook%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Efacebook%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Efacebook-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Facebook%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/facebook.svg" alt="Add Facebook to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22dev.jz6.com.google.android.inputmethod.latin%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22Gboard%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Egboard%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Egboard-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Gboard%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/gboard.svg" alt="Add Gboard to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22org.ungoogled.android.apps.maps.microg%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22Google%20Maps%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Egmaps%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Egmaps-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Google%20Maps%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/gmaps.svg" alt="Add Google Maps to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22eu.duong.imagedatefixer%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22Image%20%26%20Video%20Date%20Fixer%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Eimage-date-fixer%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Eimage-date-fixer-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Image%20%26%20Video%20Date%20Fixer%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/image-date-fixer.svg" alt="Add Image &amp; Video Date Fixer to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22org.kustom.widget%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22KWGT%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Ekwgt%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Ekwgt-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22KWGT%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/kwgt.svg" alt="Add KWGT to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.adobe.lrmobile%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22Lightroom%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Elightroom%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Elightroom-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Lightroom%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/lightroom.svg" alt="Add Lightroom to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.facebook.orca%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22Messenger%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Emessenger%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Emessenger-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Messenger%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/messenger.svg" alt="Add Messenger to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.google.android.apps.photos.x0r%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22Photos%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Egphotos%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Egphotos-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Photos%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/gphotos.svg" alt="Add Photos to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.maxmpz.equalizer%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22Poweramp%20Equalizer%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Epoweramp-equalizer%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Epoweramp-equalizer-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Poweramp%20Equalizer%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/poweramp-equalizer.svg" alt="Add Poweramp Equalizer to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22ch.protonvpn.android%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22Proton%20VPN%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Eprotonvpn%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Eprotonvpn-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Proton%20VPN%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/protonvpn.svg" alt="Add Proton VPN to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.reddit.frontpage%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22Reddit%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Ereddit%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Ereddit-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Reddit%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/reddit.svg" alt="Add Reddit to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22sbrowserx.com.sec.android.app.sbrowser%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22SBrowserX%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Esbrowserx%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Esbrowserx-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22SBrowserX%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/sbrowserx.svg" alt="Add SBrowserX to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.tradingview.tradingviewapp%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22TradingView%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Etradingview%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Etradingview-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22TradingView%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/tradingview.svg" alt="Add TradingView to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.truecaller%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22Truecaller%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Etruecaller%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Etruecaller-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22Truecaller%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/truecaller.svg" alt="Add Truecaller to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.twitter.android%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22X%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Ex%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Ex-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22X%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/x.svg" alt="Add X to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.google.android.youtube%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22YouTube%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Eyoutube%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Eyoutube-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22YouTube%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/youtube.svg" alt="Add YouTube to Obtainium" height="32"></a>
  <a href="https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.google.android.apps.youtube.music%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fsahyadrix%2FAutoMorpheBuilder%2Freleases%22%2C%22author%22%3A%22sahyadrix%22%2C%22name%22%3A%22YouTube%20Music%22%2C%22preferredApkIndex%22%3A0%2C%22additionalSettings%22%3A%22%7B%5C%22includePrereleases%5C%22%3Afalse%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5Eytmusic%5B%20-%5Dv%5B0-9%5D%5C%22%2C%5C%22filterReleaseNotesByRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22verifyLatestTag%5C%22%3Atrue%2C%5C%22sortMethodChoice%5C%22%3A%5C%22date%5C%22%2C%5C%22useLatestAssetDateAsReleaseDate%5C%22%3Afalse%2C%5C%22releaseTitleAsVersion%5C%22%3Afalse%2C%5C%22trackOnly%5C%22%3Afalse%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5C%22%2C%5C%22matchGroupToUse%5C%22%3A%5C%22%5C%22%2C%5C%22versionDetection%5C%22%3Atrue%2C%5C%22releaseDateAsVersion%5C%22%3Afalse%2C%5C%22useVersionCodeAsOSVersion%5C%22%3Afalse%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Eytmusic-v.*%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22invertAPKFilter%5C%22%3Afalse%2C%5C%22autoApkFilterByArch%5C%22%3Atrue%2C%5C%22appName%5C%22%3A%5C%22YouTube%20Music%5C%22%2C%5C%22appAuthor%5C%22%3A%5C%22%5C%22%2C%5C%22shizukuPretendToBeGooglePlay%5C%22%3Afalse%2C%5C%22allowInsecure%5C%22%3Afalse%2C%5C%22exemptFromBackgroundUpdates%5C%22%3Afalse%2C%5C%22skipUpdateNotifications%5C%22%3Afalse%2C%5C%22about%5C%22%3A%5C%22%5C%22%2C%5C%22refreshBeforeDownload%5C%22%3Atrue%2C%5C%22includeZips%5C%22%3Afalse%2C%5C%22zippedApkFilterRegEx%5C%22%3A%5C%22%5C%22%7D%22%7D"><img src="assets/badges/ytmusic.svg" alt="Add YouTube Music to Obtainium" height="32"></a>
</p>

<details>
<summary><b>Manual setup: Release Tag Filters (20 apps)</b></summary>

| App | Release Tag Filter |
|-----|--------------------|
| Action Notch | `^action-notch[ -]v[0-9]` |
| Albo | `^albo[ -]v[0-9]` |
| CapCut | `^capcut[ -]v[0-9]` |
| Facebook | `^facebook[ -]v[0-9]` |
| Gboard | `^gboard[ -]v[0-9]` |
| Google Maps | `^gmaps[ -]v[0-9]` |
| Image & Video Date Fixer | `^image-date-fixer[ -]v[0-9]` |
| KWGT | `^kwgt[ -]v[0-9]` |
| Lightroom | `^lightroom[ -]v[0-9]` |
| Messenger | `^messenger[ -]v[0-9]` |
| Photos | `^gphotos[ -]v[0-9]` |
| Poweramp Equalizer | `^poweramp-equalizer[ -]v[0-9]` |
| Proton VPN | `^protonvpn[ -]v[0-9]` |
| Reddit | `^reddit[ -]v[0-9]` |
| SBrowserX | `^sbrowserx[ -]v[0-9]` |
| TradingView | `^tradingview[ -]v[0-9]` |
| Truecaller | `^truecaller[ -]v[0-9]` |
| X | `^x[ -]v[0-9]` |
| YouTube | `^youtube[ -]v[0-9]` |
| YouTube Music | `^ytmusic[ -]v[0-9]` |

</details>
<!-- END AUTOGENERATED: obtainium-table -->

---

## Workflows

<details>
<summary><b>Builds run 3× daily (07:25 AM, 03:25 PM, 11:25 PM IST)</b> · View all 6 workflows</summary>

| Workflow | File | Schedule / Trigger | Purpose |
|----------|------|--------------------|---------|
| **Build Morphe-patched apps** | [`morphe-build.yml`](.github/workflows/morphe-build.yml) | 3× daily (**07:25 AM, 03:25 PM, 11:25 PM IST**) + manual | Resolves versions, skips current releases, builds/signs/publishes updates, keeps 2 per app by default. Supports `apps` & `force`. |
| **Update patches.json from upstream repos** | [`update-patches.yml`](.github/workflows/update-patches.yml) | `config.json` push (`main`/`dev`) + manual | Syncs patch metadata, README badges, and `obtainium-export.json` while preserving existing toggles. |
| **CI** | [`ci.yml`](.github/workflows/ci.yml) | PR + push (`main`/`dev`) + post-sync on `main` | Runs `npm run check` (lint, tests, config, agent docs, README/export), ShellCheck, and actionlint. |
| **CodeQL** | [`codeql.yml`](.github/workflows/codeql.yml) | PR + push (`main`/`dev`) + daily **11:30 AM IST** | Static security analysis for JavaScript/TypeScript and Actions. |
| **Deploy UI to GitHub Pages** | [`pages.yml`](.github/workflows/pages.yml) | Push (`main` on `ui/**`, `schemas/config.schema.json`, `pages.yml`) + manual | Publishes the integrated zero-build configuration UI from `ui/` to GitHub Pages. |
| **Cleanup workflow runs** | [`cleanup-runs.yml`](.github/workflows/cleanup-runs.yml) | After builds (if `> 60` runs) + weekly **Mon 03:00 AM IST** + manual | Retains 2 newest `success` + 1 recent `failure`/`timed_out` (`< 7d`) per workflow, deletes `cancelled`, caps total at `<= 60`. Supports `dry_run`. |

</details>

---

## Required secrets

Signed builds are enforced — missing `KEYSTORE_BASE64` or `KEYSTORE_PASSWORD` fails the workflow before publishing.

> [!CAUTION]
> Treat your signing keystore secrets as production credentials. Never paste them into issues, PRs, or the browser UI, and review upstream patch repositories before trusting them with signing material.

| Secret | Required | Description |
|--------|----------|-------------|
| `KEYSTORE_BASE64` | yes | Base64-encoded keystore (`.p12` / `.jks`) |
| `KEYSTORE_PASSWORD` | yes | Keystore password |
| `KEY_ALIAS` | no | Defaults to the first alias in the keystore |
| `KEY_PASSWORD` | no | Only if key password ≠ keystore password |

<details>
<summary><b>Optional secrets &amp; repository variables</b></summary>

| Name | Type | Description |
|------|------|-------------|
| `APKMIRROR_API_USER` / `APKMIRROR_API_PASS` | Secret | Enables the APKMirror-API provider (browser fallback stays available) |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | Secret | Enables [Telegram run notifications](docs/release-process.md#optional-telegram-notifications) |
| `DAILY_BUILDS` | Variable | Set to `paused` to pause scheduled builds without disabling manual runs |
| `SOURCE_SHARDING` | Variable | Set to `on` to rotate APK download source order per app by `packageId` hash |
| `GOOPDL_ON_GITHUB_RUNNERS` | Variable | Set to `on` to allow anonymous Google Play (`goopdl`) attempts on GitHub-hosted runners |
| `KEEP_COUNT` | Env var | Max releases retained per app (default `2`; see [release process](docs/release-process.md#pruning-keep_count)) |

</details>

---

## APK download & signing

<p align="center">
  <img src="assets/download-pipeline.svg" alt="AutoMorpheBuilder APK download and isolated signing pipeline" width="100%" />
</p>

<details>
<summary><b>Download, selection &amp; signing details</b></summary>

- **Architecture & DPI:** Uses `preferred_arch` (default `arm64-v8a`). On APKMirror, DPI preference is `nodpi` → `120-640dpi` → `480-640dpi` → `120-480dpi` → `240-480dpi`.
- **Google Play (`goopdl`):** Uses verified ARM64 version codes or APKMirror metadata (never implicit "latest"). Skipped on GitHub-hosted runners unless `GOOPDL_ON_GITHUB_RUNNERS=on`.
- **Dynamic discovery:** Web providers treat `apkmirror_path`, `apkpure_url`, `uptodown_url`, and `apkcombo_url` as optional overrides and fall back to discovery on missing values or 404s.
- **APKMirror Chromium session:** Uses a warmed Chromium session with bounded challenge waits/retries; persistent Cloudflare blocks are reported explicitly.
- **Split bundles & integrity:** XAPK/APKM/APKS bundles are detected by content and merged with APKEditor before package, exact-version, `classes*.dex`, and ABI validation.
- **Isolated signing:**
  1. `build` patches with `morphe-desktop patch --unsigned` and holds no signing secrets.
  2. `create-release` (no patch code) signs and verifies each APK with `apksigner`.
  3. Any signing error stops publication before assets are uploaded.

See [`docs/architecture.md`](docs/architecture.md#google-play-first) for full integrity checks and authentication-pool details.

</details>

---

## Common failures

<details>
<summary><b>Quick troubleshooting cheat sheet</b> (full catalogue in <a href="docs/troubleshooting.md">docs/troubleshooting.md</a>)</summary>

| Symptom | Quick fix |
|---------|-----------|
| `Chosen APK has no classes.dex` | Split/config APK selected; post-merge validation re-checks `base.apk`'s `versionName`. |
| `[pkg] could not determine version` | Verify `patch_repos[*].repo` publishes a `.mpp` for that app. |
| `No common compatible APK version` | Enabled patches disagree on version; see [multi-repo troubleshooting](docs/troubleshooting.md#no-common-compatible-apk-version). |
| `Wrong version of key store` | Check `KEYSTORE_PASSWORD` or set `KEY_PASSWORD` if different. |
| Only `armeabi-v7a` libs arrived | Incompatible variant; keep ABI validation enabled, try another source, or set `pin_version`. |
| Obtainium not finding updates | Verify the Release Tag Filter regex in the collapsible table above matches `config.json` `name`. |

</details>

---

## Documentation

| Guide | Description |
|-------|-------------|
| [`SETUP.md`](SETUP.md) | Step-by-step fork, signing keystore, and GitHub Actions secrets walkthrough |
| [`docs/configuration.md`](docs/configuration.md) | Every `config.json` field, type, default, and validation rule |
| [`docs/architecture.md`](docs/architecture.md) | Pipeline flow, `check-versions` → `build` → `create-release`, and signing model |
| [`docs/release-process.md`](docs/release-process.md) | Release tag format, per-app isolation, `KEEP_COUNT` pruning, and rollbacks |
| [`docs/troubleshooting.md`](docs/troubleshooting.md) | Full symptom / cause / fix catalogue |
| [`docs/checksums.md`](docs/checksums.md) | Tool verification and release checksums |
| [`docs/workflow-optimization.md`](docs/workflow-optimization.md) | Runner caching, scheduling, and CI optimization notes |
| [`docs/fixtures.md`](docs/fixtures.md) | Test fixtures and provenance |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Filing issues, sending PRs, and validating locally |
| [`SECURITY.md`](SECURITY.md) | Vulnerability disclosure policy and private reporting |

---

## Legal notice & license

> [!IMPORTANT]
> This project downloads and modifies third-party Android applications using Google Play, APKMirror, APKPure, Uptodown, APKCombo, and upstream patch repositories. You are responsible for ensuring that downloading, modifying, and distributing the resulting APKs complies with each app's license, terms of service, and applicable laws. Forking and automated signing do not grant redistribution rights.

Licensed under the **GNU General Public License v3.0**. See [LICENSE](LICENSE).

<p align="center"><sub><a href="#automorphebuilder">Back to top ↑</a></sub></p>
