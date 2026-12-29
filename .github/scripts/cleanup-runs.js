#!/usr/bin/env node
'use strict';

/**
 * @file cleanup-runs.js
 * @description
 * Deletes redundant completed GitHub Actions workflow runs for a repository.
 *
 * Retention & cleanup policy:
 *   1. Never touch active runs (`in_progress`, `queued`, `waiting`, `pending`,
 *      `requested`) or the currently executing cleanup run (`CURRENT_RUN_ID` /
 *      `GITHUB_RUN_ID`).
 *   2. Per workflow, keep the newest `KEEP_SUCCESS` (default `2`) runs with
 *      conclusion `success`.
 *   3. Treat `failure` and `timed_out` as failed runs:
 *        - Delete any failed run older than `KEEP_FAILED_DAYS` (default `7`) days.
 *        - Within the last `KEEP_FAILED_DAYS` days, keep only the single most
 *          recent failed run per workflow (deduplicating repeated failures).
 *      Other non-success conclusions (`cancelled`, `skipped`, `neutral`, etc.)
 *      are deleted immediately on cleanup.
 *   4. After age-based and failed-run filtering, if the remaining completed
 *      runs still exceed `MAX_TOTAL_RUNS` (default `60`), delete the oldest
 *      redundant completed runs until the retained count is `<= MAX_TOTAL_RUNS`.
 *
 * Supports `DRY_RUN=true` to preview deletions without calling DELETE, and
 * `ONLY_WHEN_EXCEEDED=true` (used by `workflow_run`) to skip cleanly in 1 API
 * call when completed runs are already `<= MAX_TOTAL_RUNS`.
 */

// ---------------------------------------------------------------------------
// 1. Constants & Config Helpers
// ---------------------------------------------------------------------------

/** @constant {Set<string>} Conclusions treated as failed runs (keep 1 newest < KEEP_FAILED_DAYS). */
const FAILED_CONCLUSIONS = new Set(['failure', 'timed_out']);

/** @constant {number} Milliseconds in one day. */
const MS_PER_DAY = 86_400_000;

/** @constant {number} Default newest successful runs kept per workflow. */
const DEFAULT_KEEP_SUCCESS = 2;

/** @constant {number} Default newest failed runs kept per workflow within KEEP_FAILED_DAYS. */
const DEFAULT_KEEP_FAILED = 1;

/** @constant {number} Default retention window (days) for newest failed run(s) per workflow. */
const DEFAULT_KEEP_FAILED_DAYS = 7;

/** @constant {number} Default ceiling for total retained completed runs. */
const DEFAULT_MAX_TOTAL_RUNS = 60;

/** @constant {number} GitHub Actions REST API page size. */
const PAGE_SIZE = 100;

/** @constant {string} Workflow filename used to self-prune old cleanup runs. */
const SELF_WORKFLOW_FILE = 'cleanup-runs.yml';

/**
 * Parse a non-negative integer from an env/input value, falling back when unset
 * or invalid.
 *
 * @param {string|number|undefined|null} value
 * @param {number} fallback
 * @returns {number}
 */
function parseNonNegativeInt(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(String(value).trim(), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/**
 * Parse a boolean flag from an env/input value.
 *
 * @param {string|boolean|undefined|null} value
 * @returns {boolean}
 */
function parseBoolean(value) {
  if (typeof value === 'boolean') return value;
  return /^(1|true|yes|on)$/i.test(String(value || '').trim());
}

/**
 * Return the grouping key for a workflow run (`workflow_id` preferred, falling
 * back to `name` so runs missing an ID still deduplicate consistently).
 *
 * @param {object} run
 * @returns {string}
 */
function workflowKeyOf(run) {
  if (run.workflow_id !== undefined && run.workflow_id !== null) {
    return String(run.workflow_id);
  }
  return String(run.name || 'unknown');
}

/**
 * Parse an optional JSON map of per-workflow retention overrides keyed by
 * workflow name or numeric `workflow_id`. Fails open to `{}` on invalid JSON.
 *
 * Example: `{"Build Morphe-patched apps":{"keepSuccess":6,"keepFailed":3}}`
 *
 * @param {string|object|undefined|null} value
 * @returns {Record<string, { keepSuccess?: number, keepFailed?: number, keepFailedDays?: number }>}
 */
function parseWorkflowOverrides(value) {
  if (!value) return {};
  const raw = typeof value === 'string' ? (() => {
    try { return JSON.parse(value); } catch { return null; }
  })() : value;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};

  const out = {};
  for (const [key, cfg] of Object.entries(raw)) {
    if (!key || !cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
    const entry = {};
    if (cfg.keepSuccess !== undefined) entry.keepSuccess = parseNonNegativeInt(cfg.keepSuccess, DEFAULT_KEEP_SUCCESS);
    if (cfg.keepFailed !== undefined) entry.keepFailed = parseNonNegativeInt(cfg.keepFailed, DEFAULT_KEEP_FAILED);
    if (cfg.keepFailedDays !== undefined) entry.keepFailedDays = parseNonNegativeInt(cfg.keepFailedDays, DEFAULT_KEEP_FAILED_DAYS);
    if (Object.keys(entry).length > 0) out[key] = entry;
  }
  return out;
}

/**
 * Resolve effective retention limits for a workflow group, matching overrides
 * by numeric `workflow_id` first and workflow `name` second.
 *
 * @param {Array<object>} wfRuns
 * @param {{ keepSuccess: number, keepFailed: number, keepFailedDays: number }} defaults
 * @param {Record<string, object>} overrides
 * @returns {{ keepSuccess: number, keepFailed: number, keepFailedDays: number }}
 */
function resolveWorkflowPolicy(wfRuns, defaults, overrides) {
  const sample = wfRuns[0] || {};
  const idKey = sample.workflow_id !== undefined && sample.workflow_id !== null ? String(sample.workflow_id) : '';
  const nameKey = sample.name ? String(sample.name) : '';
  const override = (idKey && overrides[idKey]) || (nameKey && overrides[nameKey]) || {};
  return {
    keepSuccess: override.keepSuccess ?? defaults.keepSuccess,
    keepFailed: override.keepFailed ?? defaults.keepFailed,
    keepFailedDays: override.keepFailedDays ?? defaults.keepFailedDays,
  };
}

/**
 * Return `true` when `run` is completed and eligible for cleanup evaluation.
 * Active runs (`in_progress`, `queued`, etc.) are never treated as completed.
 *
 * @param {object} run
 * @returns {boolean}
 */
function isCompletedRun(run) {
  // Default to completed only when status is omitted in minimal test fixtures.
  return !run.status || run.status === 'completed';
}

/**
 * Parse `run.created_at` to epoch milliseconds (0 if unparseable).
 *
 * @param {object} run
 * @returns {number}
 */
function createdAtMs(run) {
  const ms = Date.parse(run.created_at || '');
  return Number.isFinite(ms) ? ms : 0;
}

// ---------------------------------------------------------------------------
// 2. Run Selection & Deduplication
// ---------------------------------------------------------------------------

/**
 * Partition workflow runs into runs to delete and runs to keep using the
 * retention, failed-run deduplication, and `MAX_TOTAL_RUNS` count-cap rules.
 *
 * @param {Array<object>} runs Raw workflow run objects from GitHub Actions API.
 * @param {object} [opts={}]
 * @param {number} [opts.keepSuccess=DEFAULT_KEEP_SUCCESS]
 * @param {number} [opts.keepFailedDays=DEFAULT_KEEP_FAILED_DAYS]
 * @param {number} [opts.maxTotalRuns=DEFAULT_MAX_TOTAL_RUNS]
 * @param {string|number|null} [opts.currentRunId=null] Active run ID never deleted.
 * @param {string|null} [opts.selfWorkflowName=null] If provided, reserves 1 slot in that workflow for `currentRunId`.
 * @param {number} [opts.nowMs=Date.now()] Current timestamp (ms) for age checks.
 * @returns {{ toDelete: Array<object>, kept: Array<object>, skippedActive: Array<object> }}
 */
function selectRunsToDelete(runs, opts = {}) {
  const keepSuccess = opts.keepSuccess ?? DEFAULT_KEEP_SUCCESS;
  const keepFailed = opts.keepFailed ?? DEFAULT_KEEP_FAILED;
  const keepFailedDays = opts.keepFailedDays ?? DEFAULT_KEEP_FAILED_DAYS;
  const maxTotalRuns = opts.maxTotalRuns ?? DEFAULT_MAX_TOTAL_RUNS;
  const workflowOverrides = parseWorkflowOverrides(opts.workflowOverrides);
  const currentRunId = opts.currentRunId != null && String(opts.currentRunId).trim() !== ''
    ? String(opts.currentRunId).trim()
    : null;
  const selfWorkflowName = opts.selfWorkflowName ? String(opts.selfWorkflowName).trim() : null;
  const nowMs = opts.nowMs ?? Date.now();
  const defaults = { keepSuccess, keepFailed, keepFailedDays };

  const skippedActive = [];
  const completedRuns = [];

  for (const run of runs || []) {
    if (!run || run.id === undefined || run.id === null) continue;
    // Never delete the currently executing run or any non-completed/active run.
    if (currentRunId !== null && String(run.id) === currentRunId) {
      skippedActive.push(run);
      continue;
    }
    if (!isCompletedRun(run)) {
      skippedActive.push(run);
      continue;
    }
    completedRuns.push(run);
  }

  // Sort newest -> oldest with a deterministic ID tie-breaker.
  completedRuns.sort((a, b) => {
    const timeDiff = createdAtMs(b) - createdAtMs(a);
    if (timeDiff !== 0) return timeDiff;
    return Number(b.id) - Number(a.id);
  });

  // Group completed runs by workflow so retention and failure dedup apply per workflow.
  const byWorkflow = new Map();
  for (const run of completedRuns) {
    const key = workflowKeyOf(run);
    if (!byWorkflow.has(key)) byWorkflow.set(key, []);
    byWorkflow.get(key).push(run);
  }

  const keepIds = new Set();

  // When running inside the cleanup workflow itself, reserve 1 success slot for
  // currentRunId so total visible cleanup runs stay at <= keepSuccess after finish.
  const reserveSelfSlot = Boolean(currentRunId !== null && selfWorkflowName);

  for (const wfRuns of byWorkflow.values()) {
    const policy = resolveWorkflowPolicy(wfRuns, defaults, workflowOverrides);
    const isSelfWorkflow = reserveSelfSlot && wfRuns.some((r) => r.name === selfWorkflowName);
    const wfKeepSuccess = isSelfWorkflow ? Math.max(0, policy.keepSuccess - 1) : policy.keepSuccess;
    const maxFailedAgeMs = policy.keepFailedDays * MS_PER_DAY;
    let successKept = 0;
    let failedKept = 0;

    for (const run of wfRuns) {
      if (run.conclusion === 'success') {
        if (successKept < wfKeepSuccess) {
          keepIds.add(String(run.id));
          successKept += 1;
        }
        continue;
      }

      if (FAILED_CONCLUSIONS.has(run.conclusion)) {
        const ageMs = nowMs - createdAtMs(run);
        // Keep up to `policy.keepFailed` newest failed runs inside the retention window;
        // older duplicates and anything >= policy.keepFailedDays old are deleted.
        if (ageMs < maxFailedAgeMs && failedKept < policy.keepFailed) {
          keepIds.add(String(run.id));
          failedKept += 1;
        }
      }
    }
  }

  const kept = [];
  const toDelete = [];
  for (const run of completedRuns) {
    if (keepIds.has(String(run.id))) {
      kept.push(run);
    } else {
      toDelete.push(run);
    }
  }

  // Enforce MAX_TOTAL_RUNS across remaining completed runs by trimming oldest first.
  if (kept.length > maxTotalRuns) {
    const trimmed = kept.splice(maxTotalRuns);
    toDelete.push(...trimmed);
  }

  return { toDelete, kept, skippedActive };
}

// ---------------------------------------------------------------------------
// 3. GitHub REST API Helpers
// ---------------------------------------------------------------------------

/**
 * Validate `owner/repo` slug format before building API URLs.
 *
 * @param {string} repo
 * @returns {string}
 */
function assertValidRepo(repo) {
  if (typeof repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error(`Invalid repository slug: ${JSON.stringify(repo)}`);
  }
  return repo;
}

/**
 * Build standard GitHub REST API request headers.
 *
 * @param {string} token
 * @returns {Record<string, string>}
 */
function githubHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'AutoMorpheBuilder-cleanup-runs',
  };
}

/**
 * Fetch only the total count of completed workflow runs for `repo` (1 API call),
 * excluding active runs and the currently executing cleanup job.
 *
 * @param {string} repo Repository slug (`owner/repo`).
 * @param {string} token GitHub token with `actions: write` (or `read`).
 * @param {object} [opts={}]
 * @param {Function} [opts.fetchImpl=fetch]
 * @returns {Promise<number>}
 */
async function getCompletedRunCount(repo, token, opts = {}) {
  const safeRepo = assertValidRepo(repo);
  const fetchImpl = opts.fetchImpl || fetch;
  const url = `https://api.github.com/repos/${safeRepo}/actions/runs?status=completed&per_page=1&page=1`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: githubHeaders(token),
  });
  if (!res.ok) {
    throw new Error(`Failed to count completed workflow runs (HTTP ${res.status})`);
  }
  const body = await res.json();
  const totalCount = Number(body?.total_count);
  return Number.isFinite(totalCount) ? totalCount : 0;
}

/**
 * Paginate through all GitHub Actions workflow runs for `repo`.
 *
 * @param {string} repo Repository slug (`owner/repo`).
 * @param {string} token GitHub token with `actions: write` (or `read`).
 * @param {object} [opts={}]
 * @param {Function} [opts.fetchImpl=fetch]
 * @returns {Promise<Array<object>>}
 */
async function listAllWorkflowRuns(repo, token, opts = {}) {
  const safeRepo = assertValidRepo(repo);
  const fetchImpl = opts.fetchImpl || fetch;
  const allRuns = [];
  let page = 1;

  for (;;) {
    const url = `https://api.github.com/repos/${safeRepo}/actions/runs?per_page=${PAGE_SIZE}&page=${page}`;
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: githubHeaders(token),
    });
    if (!res.ok) {
      throw new Error(`Failed to list workflow runs (HTTP ${res.status} on page ${page})`);
    }
    const body = await res.json();
    const pageRuns = Array.isArray(body?.workflow_runs) ? body.workflow_runs : [];
    allRuns.push(...pageRuns);

    const totalCount = Number(body?.total_count);
    if (pageRuns.length < PAGE_SIZE || (Number.isFinite(totalCount) && allRuns.length >= totalCount)) {
      break;
    }
    page += 1;
  }

  return allRuns;
}

/**
 * Delete a single GitHub Actions workflow run by ID.
 *
 * @param {string} repo Repository slug (`owner/repo`).
 * @param {string|number} runId
 * @param {string} token
 * @param {object} [opts={}]
 * @param {Function} [opts.fetchImpl=fetch]
 * @returns {Promise<void>}
 */
async function deleteWorkflowRun(repo, runId, token, opts = {}) {
  const safeRepo = assertValidRepo(repo);
  const fetchImpl = opts.fetchImpl || fetch;
  const url = `https://api.github.com/repos/${safeRepo}/actions/runs/${encodeURIComponent(String(runId))}`;
  const res = await fetchImpl(url, {
    method: 'DELETE',
    headers: githubHeaders(token),
  });
  if (!res.ok) {
    throw new Error(`Failed to delete run ${runId} (HTTP ${res.status})`);
  }
}

// ---------------------------------------------------------------------------
// 4. Main Cleanup Runner & CLI Entrypoint
// ---------------------------------------------------------------------------

/**
 * Fetch completed runs for this cleanup workflow only (1 API call) so
 * `onlyWhenExceeded` can self-prune excess cleanup rows even while total repo
 * runs remain `<= MAX_TOTAL_RUNS`.
 *
 * @param {string} repo Repository slug (`owner/repo`).
 * @param {string} token GitHub token with `actions: write` (or `read`).
 * @param {object} [opts={}]
 * @param {string} [opts.workflowFile=SELF_WORKFLOW_FILE]
 * @param {Function} [opts.fetchImpl=fetch]
 * @returns {Promise<Array<object>>}
 */
async function listSelfCompletedRuns(repo, token, opts = {}) {
  const safeRepo = assertValidRepo(repo);
  const workflowFile = opts.workflowFile || SELF_WORKFLOW_FILE;
  const fetchImpl = opts.fetchImpl || fetch;
  const url = `https://api.github.com/repos/${safeRepo}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?status=completed&per_page=${PAGE_SIZE}&page=1`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: githubHeaders(token),
  });
  if (!res.ok) {
    throw new Error(`Failed to list cleanup workflow runs (HTTP ${res.status})`);
  }
  const body = await res.json();
  return Array.isArray(body?.workflow_runs) ? body.workflow_runs : [];
}

/**
 * Delete (or preview in dry-run mode) each run in `runs`.
 *
 * @param {Array<object>} runs
 * @param {string} repo
 * @param {string} token
 * @param {object} [opts={}]
 * @param {boolean} [opts.dryRun=false]
 * @param {Function} [opts.fetchImpl=fetch]
 * @returns {Promise<{ deleted: Array<string|number>, failedDeletes: Array<{ id: string|number, error: string }> }>}
 */
async function applyDeletions(runs, repo, token, opts = {}) {
  const dryRun = Boolean(opts.dryRun);
  const deleted = [];
  const failedDeletes = [];

  for (const run of runs) {
    const label = `run ${run.id} (workflow=${workflowKeyOf(run)}, name="${run.name || ''}", conclusion=${run.conclusion || run.status}, created_at=${run.created_at || ''})`;
    if (dryRun) {
      console.log(`[cleanup-runs] [dry-run] Would delete ${label}`);
      deleted.push(run.id);
      continue;
    }

    try {
      console.log(`[cleanup-runs] Deleting ${label}`);
      await deleteWorkflowRun(repo, run.id, token, { fetchImpl: opts.fetchImpl });
      deleted.push(run.id);
    } catch (err) {
      console.error(`[cleanup-runs] ${err.message}`);
      failedDeletes.push({ id: run.id, error: err.message });
    }
  }

  return { deleted, failedDeletes };
}

/**
 * Execute workflow-run cleanup using the provided options or environment vars.
 *
 * @param {object} [opts={}]
 * @param {string} [opts.repo]
 * @param {string} [opts.token]
 * @param {number} [opts.keepSuccess]
 * @param {number} [opts.keepFailedDays]
 * @param {number} [opts.maxTotalRuns]
 * @param {string|number|null} [opts.currentRunId]
 * @param {boolean} [opts.dryRun]
 * @param {boolean} [opts.onlyWhenExceeded] Skip unless completed runs > maxTotalRuns.
 * @param {number} [opts.nowMs]
 * @param {Function} [opts.fetchImpl]
 * @returns {Promise<{ total: number, active: number, kept: number, deleted: number[], failedDeletes: Array<{ id: string|number, error: string }>, dryRun: boolean, skipped: boolean }>}
 */
async function runCleanup(opts = {}) {
  const repo = opts.repo || process.env.GH_REPO || process.env.GITHUB_REPOSITORY;
  const token = opts.token || process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!repo) throw new Error('GH_REPO or GITHUB_REPOSITORY is required');
  if (!token) throw new Error('GH_TOKEN or GITHUB_TOKEN is required');

  const keepSuccess = opts.keepSuccess ?? parseNonNegativeInt(process.env.KEEP_SUCCESS, DEFAULT_KEEP_SUCCESS);
  const keepFailed = opts.keepFailed ?? parseNonNegativeInt(process.env.KEEP_FAILED, DEFAULT_KEEP_FAILED);
  const keepFailedDays = opts.keepFailedDays ?? parseNonNegativeInt(process.env.KEEP_FAILED_DAYS, DEFAULT_KEEP_FAILED_DAYS);
  const maxTotalRuns = opts.maxTotalRuns ?? parseNonNegativeInt(process.env.MAX_TOTAL_RUNS, DEFAULT_MAX_TOTAL_RUNS);
  const workflowOverrides = parseWorkflowOverrides(opts.workflowOverrides ?? process.env.WORKFLOW_OVERRIDES);
  const currentRunId = opts.currentRunId !== undefined
    ? opts.currentRunId
    : (process.env.CURRENT_RUN_ID || process.env.GITHUB_RUN_ID || null);
  const dryRun = opts.dryRun !== undefined ? Boolean(opts.dryRun) : parseBoolean(process.env.DRY_RUN);
  const onlyWhenExceeded = opts.onlyWhenExceeded !== undefined
    ? Boolean(opts.onlyWhenExceeded)
    : parseBoolean(process.env.ONLY_WHEN_EXCEEDED);

  const selfWorkflowName = opts.selfWorkflowName !== undefined
    ? opts.selfWorkflowName
    : (process.env.GITHUB_WORKFLOW || 'Cleanup workflow runs');

  // Fast gate for workflow_run events: leave other workflows untouched until
  // completed runs > MAX_TOTAL_RUNS, but still self-prune older cleanup runs.
  if (onlyWhenExceeded) {
    const completedCount = await getCompletedRunCount(repo, token, { fetchImpl: opts.fetchImpl });
    if (completedCount <= maxTotalRuns) {
      console.log(
        `[cleanup-runs] Repo=${repo} completed=${completedCount} <= maxTotalRuns=${maxTotalRuns}; `
        + 'skipping full cleanup and self-pruning old cleanup runs',
      );
      const selfRuns = await listSelfCompletedRuns(repo, token, { fetchImpl: opts.fetchImpl });
      const selfPlan = selectRunsToDelete(selfRuns, {
        keepSuccess: currentRunId != null ? Math.max(0, keepSuccess - 1) : keepSuccess,
        keepFailed,
        keepFailedDays,
        maxTotalRuns,
        currentRunId,
        nowMs: opts.nowMs,
      });
      const { deleted, failedDeletes } = await applyDeletions(selfPlan.toDelete, repo, token, {
        dryRun,
        fetchImpl: opts.fetchImpl,
      });
      return {
        total: completedCount,
        active: selfPlan.skippedActive.length,
        kept: selfPlan.kept.length,
        deleted,
        failedDeletes,
        dryRun,
        skipped: true,
      };
    }
    console.log(
      `[cleanup-runs] Repo=${repo} completed=${completedCount} > maxTotalRuns=${maxTotalRuns}; `
      + 'running full retention cleanup',
    );
  }

  const allRuns = await listAllWorkflowRuns(repo, token, { fetchImpl: opts.fetchImpl });
  const { toDelete, kept, skippedActive } = selectRunsToDelete(allRuns, {
    keepSuccess,
    keepFailed,
    keepFailedDays,
    maxTotalRuns,
    workflowOverrides,
    currentRunId,
    selfWorkflowName,
    nowMs: opts.nowMs,
  });

  console.log(
    `[cleanup-runs] Repo=${repo} total=${allRuns.length} active/protected=${skippedActive.length} `
    + `kept=${kept.length} toDelete=${toDelete.length} `
    + `(keepSuccess=${keepSuccess}, keepFailed=${keepFailed}, keepFailedDays=${keepFailedDays}, `
    + `maxTotalRuns=${maxTotalRuns}, overrides=${Object.keys(workflowOverrides).length}, dryRun=${dryRun})`,
  );

  const { deleted, failedDeletes } = await applyDeletions(toDelete, repo, token, {
    dryRun,
    fetchImpl: opts.fetchImpl,
  });

  return {
    total: allRuns.length,
    active: skippedActive.length,
    kept: kept.length,
    deleted,
    failedDeletes,
    dryRun,
    skipped: false,
  };
}

async function main() {
  const result = await runCleanup();
  if (result.failedDeletes.length > 0) {
    console.error(`[cleanup-runs] Failed to delete ${result.failedDeletes.length} run(s).`);
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[cleanup-runs] Error: ${err?.message || err}`);
    process.exit(1);
  });
}

module.exports = {
  FAILED_CONCLUSIONS,
  DEFAULT_KEEP_SUCCESS,
  DEFAULT_KEEP_FAILED,
  DEFAULT_KEEP_FAILED_DAYS,
  DEFAULT_MAX_TOTAL_RUNS,
  parseNonNegativeInt,
  parseBoolean,
  parseWorkflowOverrides,
  workflowKeyOf,
  selectRunsToDelete,
  getCompletedRunCount,
  listSelfCompletedRuns,
  listAllWorkflowRuns,
  deleteWorkflowRun,
  runCleanup,
};
