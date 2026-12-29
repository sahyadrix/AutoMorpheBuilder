'use strict';

/**
 * @file cleanup-runs.test.js
 * @description
 * Structural tests for `.github/workflows/cleanup-runs.yml` and unit tests
 * for `.github/scripts/cleanup-runs.js`.
 *
 * Verifies:
 *   1. Workflow keeps `workflow_dispatch`, runs on `schedule` (`30 21 * * 0`),
 *      and uses least-privilege permissions (`actions: write`, `contents: read`).
 *   2. Retention defaults (`KEEP_SUCCESS: 2`, `KEEP_FAILED_DAYS: 7`,
 *      `MAX_TOTAL_RUNS: 60`) and `DRY_RUN` are wired via env.
 *   3. Failed runs (`failure`, `timed_out`) > 7 days old are deleted;
 *      `cancelled` runs are always deleted immediately.
 *   4. Multiple failed runs < 7 days old for the same workflow keep only the newest 1.
 *   5. Different workflows each keep their own newest failed run.
 *   6. `MAX_TOTAL_RUNS` trims the oldest remaining completed runs while skipping
 *      active (`in_progress` / `queued`) runs and `CURRENT_RUN_ID`.
 *   7. Dry-run mode reports candidates without issuing DELETE requests.
 */

// ---------------------------------------------------------------------------
// 1. Imports & Fixtures
// ---------------------------------------------------------------------------

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const {
  DEFAULT_KEEP_SUCCESS,
  DEFAULT_KEEP_FAILED_DAYS,
  DEFAULT_MAX_TOTAL_RUNS,
  FAILED_CONCLUSIONS,
  selectRunsToDelete,
  runCleanup,
} = require('../cleanup-runs');

const workflowPath = path.resolve(__dirname, '../../workflows/cleanup-runs.yml');
const workflow = yaml.load(fs.readFileSync(workflowPath, 'utf8'));
const cleanupSteps = workflow.jobs.cleanup.steps;
const runStep = cleanupSteps.find((s) => typeof s.run === 'string' && s.run.includes('cleanup-runs.js'));

const NOW_MS = Date.parse('2026-12-29T12:00:00Z');
const DAY_MS = 86_400_000;

/**
 * Return an ISO timestamp `days` before `NOW_MS`.
 *
 * @param {number} days
 * @returns {string}
 */
function daysAgo(days) {
  return new Date(NOW_MS - days * DAY_MS).toISOString();
}

/**
 * Build a minimal workflow run fixture.
 *
 * @param {object} overrides
 * @returns {object}
 */
function makeRun(overrides) {
  return {
    id: 1,
    workflow_id: 100,
    name: 'Build',
    status: 'completed',
    conclusion: 'success',
    created_at: daysAgo(1),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 2. Workflow Configuration Tests
// ---------------------------------------------------------------------------

describe('cleanup-runs.yml configuration', () => {
  test('configures workflow_run, schedule, and workflow_dispatch with least-privilege permissions and concurrency', () => {
    expect(workflow.on.workflow_run).toEqual({
      workflows: ['Build Morphe-patched apps'],
      types: ['completed'],
    });
    expect(workflow.on.workflow_run.workflows).not.toContain('Cleanup workflow runs');
    expect(workflow.on.schedule).toEqual([{ cron: '30 21 * * 0' }]);
    expect(workflow.on.workflow_dispatch).toBeDefined();
    expect(workflow.on.workflow_dispatch.inputs.keep_success.default).toBe('2');
    expect(workflow.on.workflow_dispatch.inputs.keep_failed_days.default).toBe('7');
    expect(workflow.on.workflow_dispatch.inputs.max_total_runs.default).toBe('60');
    expect(workflow.on.workflow_dispatch.inputs.dry_run.default).toBe(false);
    expect(workflow.permissions).toEqual({
      actions: 'write',
      contents: 'read',
    });
    expect(workflow.concurrency).toEqual({
      group: 'cleanup-runs',
      'cancel-in-progress': false,
    });
  });

  test('passes retention defaults, dry_run, ONLY_WHEN_EXCEEDED, repo, and current run ID via env', () => {
    expect(runStep).toBeDefined();
    expect(runStep.run).toBe('node .github/scripts/cleanup-runs.js');
    expect(runStep.env.GH_REPO).toBe('${{ github.repository }}');
    expect(runStep.env.GH_TOKEN).toBe('${{ github.token }}');
    expect(runStep.env.KEEP_SUCCESS).toBe("${{ inputs.keep_success || '2' }}");
    expect(runStep.env.KEEP_FAILED_DAYS).toBe("${{ inputs.keep_failed_days || '7' }}");
    expect(runStep.env.MAX_TOTAL_RUNS).toBe("${{ inputs.max_total_runs || '60' }}");
    expect(runStep.env.DRY_RUN).toBe("${{ inputs.dry_run || 'false' }}");
    expect(runStep.env.ONLY_WHEN_EXCEEDED).toBe("${{ github.event_name == 'workflow_run' && 'true' || 'false' }}");
    expect(runStep.env.CURRENT_RUN_ID).toBe('${{ github.run_id }}');
  });

  test('uses SHA-pinned checkout without persisted credentials', () => {
    const checkoutStep = cleanupSteps.find((s) => s.uses && s.uses.startsWith('actions/checkout@'));
    expect(checkoutStep).toBeDefined();
    expect(checkoutStep.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(checkoutStep.with['persist-credentials']).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 3. Selection, Deduplication & Count-Cap Tests
// ---------------------------------------------------------------------------

describe('selectRunsToDelete', () => {
  test('exports expected defaults and treats only failure and timed_out as kept failed runs', () => {
    expect(DEFAULT_KEEP_SUCCESS).toBe(2);
    expect(DEFAULT_KEEP_FAILED_DAYS).toBe(7);
    expect(DEFAULT_MAX_TOTAL_RUNS).toBe(60);
    expect([...FAILED_CONCLUSIONS].sort()).toEqual(['failure', 'timed_out']);
  });

  test('deletes failed runs older than 7 days and deletes cancelled runs immediately', () => {
    const runs = [
      makeRun({ id: 1, conclusion: 'failure', created_at: daysAgo(7.1) }),
      makeRun({ id: 2, conclusion: 'cancelled', created_at: daysAgo(0.5) }), // delete immediately
      makeRun({ id: 3, conclusion: 'timed_out', created_at: daysAgo(14) }),
      makeRun({ id: 4, conclusion: 'success', created_at: daysAgo(1) }),
      makeRun({ id: 5, conclusion: 'success', created_at: daysAgo(2) }),
      makeRun({ id: 6, conclusion: 'success', created_at: daysAgo(5) }),
      makeRun({ id: 7, conclusion: 'skipped', created_at: daysAgo(1) }),
    ];

    const { toDelete, kept } = selectRunsToDelete(runs, { nowMs: NOW_MS });
    expect(toDelete.map((r) => r.id).sort((a, b) => a - b)).toEqual([1, 2, 3, 6, 7]);
    expect(kept.map((r) => r.id).sort((a, b) => a - b)).toEqual([4, 5]);
  });

  test('keeps only the single newest failure/timed_out < 7 days and never keeps cancelled', () => {
    const runs = [
      makeRun({ id: 9, workflow_id: 1, name: 'Build', conclusion: 'cancelled', created_at: daysAgo(0.1) }), // delete (cancelled never occupies failed slot)
      makeRun({ id: 10, workflow_id: 1, name: 'Build', conclusion: 'timed_out', created_at: daysAgo(0.5) }), // keep (newest fail)
      makeRun({ id: 11, workflow_id: 1, name: 'Build', conclusion: 'failure', created_at: daysAgo(2) }), // delete (older dup)
      makeRun({ id: 12, workflow_id: 1, name: 'Build', conclusion: 'cancelled', created_at: daysAgo(4) }), // delete (cancelled)
      makeRun({ id: 13, workflow_id: 1, name: 'Build', conclusion: 'failure', created_at: daysAgo(6) }), // delete (older dup)
    ];

    const { toDelete, kept } = selectRunsToDelete(runs, { nowMs: NOW_MS });
    expect(kept.map((r) => r.id)).toEqual([10]);
    expect(toDelete.map((r) => r.id).sort((a, b) => a - b)).toEqual([9, 11, 12, 13]);
  });

  test('keeps each workflow its own newest failed run within 7 days', () => {
    const runs = [
      // Workflow A (grouped by workflow_id)
      makeRun({ id: 20, workflow_id: 10, name: 'Build', conclusion: 'failure', created_at: daysAgo(1) }), // keep
      makeRun({ id: 21, workflow_id: 10, name: 'Build', conclusion: 'cancelled', created_at: daysAgo(3) }), // delete
      // Workflow B (grouped by workflow_id)
      makeRun({ id: 30, workflow_id: 20, name: 'CI', conclusion: 'timed_out', created_at: daysAgo(2) }), // keep
      makeRun({ id: 31, workflow_id: 20, name: 'CI', conclusion: 'failure', created_at: daysAgo(5) }), // delete
      // Workflow C (no workflow_id — grouped by name)
      makeRun({ id: 40, workflow_id: undefined, name: 'Update Patches', conclusion: 'failure', created_at: daysAgo(0.2) }), // keep
      makeRun({ id: 41, workflow_id: undefined, name: 'Update Patches', conclusion: 'cancelled', created_at: daysAgo(0.1) }), // delete
    ];

    const { toDelete, kept } = selectRunsToDelete(runs, { nowMs: NOW_MS });
    expect(kept.map((r) => r.id).sort((a, b) => a - b)).toEqual([20, 30, 40]);
    expect(toDelete.map((r) => r.id).sort((a, b) => a - b)).toEqual([21, 31, 41]);
  });

  test('MAX_TOTAL_RUNS trims oldest remaining completed runs while skipping active runs and currentRunId', () => {
    const runs = [
      // Active / protected runs — must never be deleted or trimmed.
      makeRun({ id: 901, workflow_id: 1, status: 'in_progress', conclusion: null, created_at: daysAgo(0.01) }),
      makeRun({ id: 902, workflow_id: 2, status: 'queued', conclusion: null, created_at: daysAgo(0.02) }),
      makeRun({ id: 999, workflow_id: 3, status: 'completed', conclusion: 'success', created_at: daysAgo(0.03) }),
      // 5 workflows x 1 newest success each = 5 completed runs kept before MAX_TOTAL_RUNS.
      makeRun({ id: 1, workflow_id: 1, conclusion: 'success', created_at: daysAgo(1) }), // keep #1
      makeRun({ id: 2, workflow_id: 2, conclusion: 'success', created_at: daysAgo(2) }), // keep #2
      makeRun({ id: 3, workflow_id: 3, conclusion: 'success', created_at: daysAgo(3) }), // keep #3
      makeRun({ id: 4, workflow_id: 4, conclusion: 'success', created_at: daysAgo(4) }), // trim (oldest)
      makeRun({ id: 5, workflow_id: 5, conclusion: 'success', created_at: daysAgo(5) }), // trim (oldest)
    ];

    const { toDelete, kept, skippedActive } = selectRunsToDelete(runs, {
      keepSuccess: 1,
      maxTotalRuns: 3,
      currentRunId: 999,
      nowMs: NOW_MS,
    });

    expect(skippedActive.map((r) => r.id).sort((a, b) => a - b)).toEqual([901, 902, 999]);
    expect(kept.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(toDelete.map((r) => r.id).sort((a, b) => a - b)).toEqual([4, 5]);
  });

  test('reserves 1 success slot for currentRunId on Cleanup workflow runs only', () => {
    const runs = [
      makeRun({ id: 900, workflow_id: 77, name: 'Cleanup workflow runs', status: 'in_progress', conclusion: null, created_at: daysAgo(0) }),
      makeRun({ id: 901, workflow_id: 77, name: 'Cleanup workflow runs', conclusion: 'success', created_at: daysAgo(0.1) }), // keep #1 (prior)
      makeRun({ id: 902, workflow_id: 77, name: 'Cleanup workflow runs', conclusion: 'success', created_at: daysAgo(0.2) }), // delete (current run becomes #2)
      makeRun({ id: 101, workflow_id: 1, name: 'Build Morphe-patched apps', conclusion: 'success', created_at: daysAgo(1) }), // keep #1
      makeRun({ id: 102, workflow_id: 1, name: 'Build Morphe-patched apps', conclusion: 'success', created_at: daysAgo(2) }), // keep #2
      makeRun({ id: 103, workflow_id: 1, name: 'Build Morphe-patched apps', conclusion: 'success', created_at: daysAgo(3) }), // delete
    ];

    const { toDelete, kept } = selectRunsToDelete(runs, {
      keepSuccess: 2,
      currentRunId: 900,
      selfWorkflowName: 'Cleanup workflow runs',
      nowMs: NOW_MS,
    });

    expect(kept.map((r) => r.id).sort((a, b) => a - b)).toEqual([101, 102, 901]);
    expect(toDelete.map((r) => r.id).sort((a, b) => a - b)).toEqual([103, 902]);
  });

  test('returns empty arrays for empty input', () => {
    expect(selectRunsToDelete([], { nowMs: NOW_MS })).toEqual({
      toDelete: [],
      kept: [],
      skippedActive: [],
    });
  });

  test('applies per-workflow overrides while keeping global defaults for other workflows', () => {
    const buildName = 'Build Morphe-patched apps';
    const runs = [
      // 7 successful build runs -> keep newest 6, delete oldest 1.
      ...Array.from({ length: 7 }, (_, i) => makeRun({
        id: 100 + i,
        workflow_id: 10,
        name: buildName,
        conclusion: 'success',
        created_at: daysAgo(i * 0.2),
      })),
      // 4 recent failed build runs + 1 expired (>7d) -> keep newest 3, delete 4th and expired.
      makeRun({ id: 201, workflow_id: 10, name: buildName, conclusion: 'failure', created_at: daysAgo(1) }),
      makeRun({ id: 202, workflow_id: 10, name: buildName, conclusion: 'failure', created_at: daysAgo(2) }),
      makeRun({ id: 203, workflow_id: 10, name: buildName, conclusion: 'timed_out', created_at: daysAgo(3) }),
      makeRun({ id: 204, workflow_id: 10, name: buildName, conclusion: 'failure', created_at: daysAgo(4) }),
      makeRun({ id: 205, workflow_id: 10, name: buildName, conclusion: 'failure', created_at: daysAgo(8) }),
      // Other workflow (CI): stays on defaults (2 passed, 1 recent failed).
      makeRun({ id: 301, workflow_id: 20, name: 'CI', conclusion: 'success', created_at: daysAgo(0.1) }),
      makeRun({ id: 302, workflow_id: 20, name: 'CI', conclusion: 'success', created_at: daysAgo(0.2) }),
      makeRun({ id: 303, workflow_id: 20, name: 'CI', conclusion: 'success', created_at: daysAgo(0.3) }),
      makeRun({ id: 304, workflow_id: 20, name: 'CI', conclusion: 'failure', created_at: daysAgo(1) }),
      makeRun({ id: 305, workflow_id: 20, name: 'CI', conclusion: 'failure', created_at: daysAgo(2) }),
    ];

    const { toDelete, kept } = selectRunsToDelete(runs, {
      keepSuccess: 2,
      keepFailed: 1,
      keepFailedDays: 7,
      maxTotalRuns: 60,
      workflowOverrides: {
        [buildName]: { keepSuccess: 6, keepFailed: 3 },
      },
      nowMs: NOW_MS,
    });

    expect(toDelete.map((r) => r.id).sort((a, b) => a - b)).toEqual([106, 204, 205, 303, 305]);
    expect(kept).toHaveLength(12);
  });
});

// ---------------------------------------------------------------------------
// 4. API Pagination & Dry-Run Execution Tests
// ---------------------------------------------------------------------------

describe('runCleanup', () => {
  test('dryRun lists runs and reports deletions without calling DELETE', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        total_count: 3,
        workflow_runs: [
          makeRun({ id: 1, workflow_id: 1, conclusion: 'failure', created_at: daysAgo(1) }),
          makeRun({ id: 2, workflow_id: 1, conclusion: 'failure', created_at: daysAgo(2) }),
          makeRun({ id: 99, workflow_id: 2, status: 'in_progress', conclusion: null, created_at: daysAgo(0) }),
        ],
      }),
    }));

    const result = await runCleanup({
      repo: 'sahyadrix/AutoMorpheBuilder',
      token: 'test-token',
      dryRun: true,
      currentRunId: 99,
      nowMs: NOW_MS,
      fetchImpl,
    });

    expect(result.dryRun).toBe(true);
    expect(result.deleted).toEqual([2]);
    expect(result.kept).toBe(1);
    expect(result.active).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].method).toBe('GET');
  });

  test('deletes selected runs and never deletes active or current run', async () => {
    const calls = [];
    const fetchImpl = jest.fn(async (url, init) => {
      calls.push({ url, method: init.method });
      if (init.method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            total_count: 3,
            workflow_runs: [
              makeRun({ id: 1, workflow_id: 1, conclusion: 'timed_out', created_at: daysAgo(1) }),
              makeRun({ id: 2, workflow_id: 1, conclusion: 'cancelled', created_at: daysAgo(3) }),
              makeRun({ id: 50, workflow_id: 9, conclusion: 'success', created_at: daysAgo(0) }),
            ],
          }),
        };
      }
      return { ok: true, status: 204 };
    });

    const result = await runCleanup({
      repo: 'sahyadrix/AutoMorpheBuilder',
      token: 'test-token',
      dryRun: false,
      currentRunId: 50,
      nowMs: NOW_MS,
      fetchImpl,
    });

    expect(result.deleted).toEqual([2]);
    expect(result.failedDeletes).toEqual([]);
    expect(result.skipped).toBe(false);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url)).toEqual([
      'https://api.github.com/repos/sahyadrix/AutoMorpheBuilder/actions/runs/2',
    ]);
  });

  test('onlyWhenExceeded skips other workflows when completed <= maxTotalRuns but self-prunes old cleanup runs', async () => {
    const calls = [];
    const fetchImpl = jest.fn(async (url, init) => {
      calls.push({ url, method: init.method });
      if (url.includes('status=completed&per_page=1&page=1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ total_count: 60, workflow_runs: [] }),
        };
      }
      if (url.includes('/workflows/cleanup-runs.yml/runs')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            total_count: 5,
            workflow_runs: [
              makeRun({ id: 200, workflow_id: 77, name: 'Cleanup workflow runs', conclusion: 'success', created_at: daysAgo(0) }), // currentRunId (protected)
              makeRun({ id: 201, workflow_id: 77, name: 'Cleanup workflow runs', conclusion: 'success', created_at: daysAgo(0.1) }), // keep #1
              makeRun({ id: 202, workflow_id: 77, name: 'Cleanup workflow runs', conclusion: 'success', created_at: daysAgo(0.2) }), // keep #2
              makeRun({ id: 203, workflow_id: 77, name: 'Cleanup workflow runs', conclusion: 'success', created_at: daysAgo(0.5) }), // delete (3rd success)
              makeRun({ id: 204, workflow_id: 77, name: 'Cleanup workflow runs', conclusion: 'cancelled', created_at: daysAgo(0.05) }), // delete (cancelled)
            ],
          }),
        };
      }
      return { ok: true, status: 204 };
    });

    const result = await runCleanup({
      repo: 'sahyadrix/AutoMorpheBuilder',
      token: 'test-token',
      maxTotalRuns: 60,
      onlyWhenExceeded: true,
      currentRunId: 200,
      nowMs: NOW_MS,
      fetchImpl,
    });

    expect(result.skipped).toBe(true);
    // Reserves 1 slot for currentRunId (200), keeping 1 prior success (201) -> 2 visible after finish.
    expect(result.kept).toBe(1);
    expect(result.deleted.sort((a, b) => a - b)).toEqual([202, 203, 204]);
    expect(calls.some((c) => c.url.includes('/actions/runs?per_page=100'))).toBe(false);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url).sort()).toEqual([
      'https://api.github.com/repos/sahyadrix/AutoMorpheBuilder/actions/runs/202',
      'https://api.github.com/repos/sahyadrix/AutoMorpheBuilder/actions/runs/203',
      'https://api.github.com/repos/sahyadrix/AutoMorpheBuilder/actions/runs/204',
    ]);
  });

  test('onlyWhenExceeded runs full cleanup when completed runs > maxTotalRuns', async () => {
    const calls = [];
    const fetchImpl = jest.fn(async (url, init) => {
      calls.push({ url, method: init.method });
      if (url.includes('status=completed&per_page=1&page=1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ total_count: 61, workflow_runs: [] }),
        };
      }
      if (init.method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            total_count: 3,
            workflow_runs: [
              makeRun({ id: 1, workflow_id: 1, conclusion: 'failure', created_at: daysAgo(1) }),
              makeRun({ id: 2, workflow_id: 1, conclusion: 'failure', created_at: daysAgo(2) }),
              makeRun({ id: 3, workflow_id: 1, conclusion: 'failure', created_at: daysAgo(9) }),
            ],
          }),
        };
      }
      return { ok: true, status: 204 };
    });

    const result = await runCleanup({
      repo: 'sahyadrix/AutoMorpheBuilder',
      token: 'test-token',
      maxTotalRuns: 60,
      onlyWhenExceeded: true,
      nowMs: NOW_MS,
      fetchImpl,
    });

    expect(result.skipped).toBe(false);
    expect(result.deleted.sort((a, b) => a - b)).toEqual([2, 3]);
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(2);
  });
});
