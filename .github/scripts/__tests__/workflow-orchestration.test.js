'use strict';

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const workflow = name => yaml.load(fs.readFileSync(path.join(__dirname, '../../workflows', name), 'utf8'));

test('CI shares one validation job without checking out workflow_run head data', () => {
  const ci = workflow('ci.yml');
  expect(Object.keys(ci.jobs)).toEqual(['test']);
  expect(ci.jobs.test.if).toContain("github.event.workflow_run.conclusion == 'success'");
  expect(ci.jobs.test.if).toContain('github.event.workflow_run.head_repository.full_name == github.repository');
  const checkouts = ci.jobs.test.steps.filter(step => step.uses?.startsWith('actions/checkout@'));
  expect(checkouts).toHaveLength(2);
  expect(checkouts[0].if).toContain("github.event_name != 'workflow_run'");
  expect(checkouts[1].if).toContain("github.event_name == 'workflow_run'");
  expect(checkouts[1].with.ref).toBe('refs/heads/main');
  for (const checkout of checkouts) expect(checkout.with['persist-credentials']).toBe(false);
  const setup = ci.jobs.test.steps.find(step => step.uses?.startsWith('actions/setup-node@'));
  expect(setup.with.cache).toBe('npm');
});

test('main metadata updates and release publishing share a non-cancelling write lock', () => {
  const update = workflow('update-patches.yml');
  const release = workflow('morphe-build.yml').jobs['create-release'];
  expect(release.concurrency).toEqual({ group: 'morphe-writes-to-main', 'cancel-in-progress': false });
  expect(update.concurrency.group).toBe(`\${{ github.ref_name == 'main' && '${release.concurrency.group}' || format('morphe-patch-sync-{0}', github.ref) }}`);
  expect(update.concurrency['cancel-in-progress']).toBe(false);
  expect(update.permissions).toEqual({ contents: 'read' });
  expect(update.jobs['update-patches'].permissions).toEqual({ contents: 'write' });
});

test('build avoids recompressing APKs and skips redundant npm audit requests', () => {
  const build = workflow('morphe-build.yml');
  const upload = build.jobs['check-versions'].steps.find(step => step.name === 'Upload pre-downloaded APKs (per app)');
  expect(upload.uses).toBe('./.github/actions/upload-pre-downloaded-apks');
  const action = yaml.load(fs.readFileSync(path.join(__dirname, '../../actions/upload-pre-downloaded-apks/action.yml'), 'utf8'));
  expect(action.runs.using).toBe('node24');
  expect(action.runs.main).toContain('upload-pre-downloaded-apks.js');
  const uploader = fs.readFileSync(path.join(__dirname, '../pipeline/upload-pre-downloaded-apks.js'), 'utf8');
  expect(uploader).toContain('compressionLevel: 0');
  for (const job of Object.values(build.jobs)) {
    for (const step of job.steps) {
      if (step.run?.startsWith('npm ci')) expect(step.run).toContain('--no-audit --no-fund');
    }
  }
});

test('a default-branch fork publish refreshes the README without making publishing depend on it', () => {
  const release = workflow('morphe-build.yml').jobs['create-release'];
  const refresh = release.steps.at(-1);
  expect(refresh.if).toContain('github.event.repository.fork');
  expect(refresh.if).toContain('github.event.repository.default_branch');
  expect(refresh.if).toContain("steps.published.outputs.tags != ''");
  expect(refresh['continue-on-error']).toBe(true);
  expect(refresh.run).toContain('node scripts/generate-readme-tables.js');
});

test('a manual metadata refresh also regenerates Obtainium links', () => {
  const steps = workflow('update-patches.yml').jobs['update-patches'].steps;
  const refresh = steps.find(step => step.run === 'node scripts/generate-readme-tables.js --fetch-icons');
  expect(refresh).toBeDefined();
  expect(refresh.if).toBeUndefined();
});

test('config pushes on dev and main refresh metadata even if only a branch changed', () => {
  const update = workflow('update-patches.yml');
  expect(update.on.push.branches).toEqual(expect.arrayContaining(['dev', 'main']));
  expect(update.on.push.paths).toContain('config.json');
  const sync = update.jobs['update-patches'].steps.find(step => step.run === 'bash scripts/sync-patches.sh');
  expect(sync.if).toBeUndefined();
});
