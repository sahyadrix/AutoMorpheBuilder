'use strict';

/**
 * .github/scripts/__tests__/cleanup-runs.test.js
 *
 * Structural and jq-filter tests for `.github/workflows/cleanup-runs.yml`.
 *
 * Verifies:
 *   1. Workflow is manual-only (`workflow_dispatch`) with least privilege (`actions: write`).
 *   2. Env defaults match fork policy (`KEEP_SUCCESS: '2'`, `KEEP_FAILED_DAYS: '7'`).
 *   3. The embedded `jq` filter keeps the 2 newest passed runs + recent failures,
 *      excludes the active cleanup run (`$self`), and handles empty results.
 */

/* ------------------------------------------------------------------ */
/* Imports                                                             */
/* ------------------------------------------------------------------ */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const yaml = require('js-yaml');

const workflowPath = path.resolve(__dirname, '../../workflows/cleanup-runs.yml');
const workflow = yaml.load(fs.readFileSync(workflowPath, 'utf8'));
const step = workflow.jobs.cleanup.steps[0];

/* ------------------------------------------------------------------ */
/* Structural workflow tests                                           */
/* ------------------------------------------------------------------ */

describe('cleanup-runs.yml configuration', () => {
  test('is manual-only with actions: write permission', () => {
    expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
    expect(workflow.permissions).toEqual({ actions: 'write' });
  });

  test('sets expected retention defaults and passes repo via env', () => {
    expect(step.env.KEEP_SUCCESS).toBe('2');
    expect(step.env.KEEP_FAILED_DAYS).toBe('7');
    expect(step.env.GH_REPO).toBe('${{ github.repository }}');
    expect(step.env.CURRENT_RUN_ID).toBe('${{ github.run_id }}');
  });
});

/* ------------------------------------------------------------------ */
/* Embedded jq selection filter tests                                  */
/* ------------------------------------------------------------------ */

describe('cleanup-runs.yml jq filter', () => {
  // Extract the single-quoted jq program directly from the workflow script.
  const match = step.run.match(/jq -s[^\n]*'([\s\S]*?)'/);
  const jqFilter = match ? match[1] : null;
  const hasJq = spawnSync('jq', ['--version']).status === 0;

  test('contains an extractable jq selection filter', () => {
    expect(jqFilter).not.toBeNull();
    expect(jqFilter).toContain('select(.id != $self)');
    expect(jqFilter).toContain('select(.conclusion == "success")');
    expect(jqFilter).toContain('select(.conclusion == "failure"');
  });

  (hasJq ? test : test.skip)('keeps 2 newest passed + failures < 7 days old and excludes $self', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const isoDaysAgo = (days) => new Date((nowSec - days * 86400) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

    const pages = JSON.stringify({
      workflow_runs: [
        { id: 1, conclusion: 'success', created_at: isoDaysAgo(1) }, // keep (newest pass #1)
        { id: 2, conclusion: 'success', created_at: isoDaysAgo(2) }, // keep (newest pass #2)
        { id: 3, conclusion: 'success', created_at: isoDaysAgo(5) }, // delete (older pass)
        { id: 4, conclusion: 'failure', created_at: isoDaysAgo(3) }, // keep (recent fail < 7d)
        { id: 5, conclusion: 'failure', created_at: isoDaysAgo(10) }, // delete (old fail > 7d)
        { id: 6, conclusion: 'cancelled', created_at: isoDaysAgo(1) }, // delete (cancelled)
        { id: 7, conclusion: 'skipped', created_at: isoDaysAgo(1) }, // delete (skipped)
        { id: 99, conclusion: 'success', created_at: isoDaysAgo(0) }, // exclude ($self)
      ],
    });

    const result = spawnSync(
      'jq',
      ['-s', '--argjson', 'keep', '2', '--argjson', 'fail_days', '7', '--argjson', 'self', '99', jqFilter],
      { input: pages, encoding: 'utf8' },
    );

    expect(result.status).toBe(0);
    const deleteIds = result.stdout.trim().split('\n').filter(Boolean).map(Number).sort((a, b) => a - b);
    expect(deleteIds).toEqual([3, 5, 6, 7]);
  });

  (hasJq ? test : test.skip)('outputs nothing for an empty run list', () => {
    const result = spawnSync(
      'jq',
      ['-s', '--argjson', 'keep', '2', '--argjson', 'fail_days', '7', '--argjson', 'self', '99', jqFilter],
      { input: JSON.stringify({ workflow_runs: [] }), encoding: 'utf8' },
    );

    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('');
  });
});
