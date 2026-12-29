'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');

// ---------------------------------------------------------------------------
// 1. Constants & Helpers
// ---------------------------------------------------------------------------

const DEFAULT_INTERVAL_MS = 1500;
const DEFAULT_RETRY_AFTER_MS = 30000;
const LOCK_WAIT_SECONDS = '180';

/**
 * Parse an HTTP `Retry-After` header (seconds or HTTP-date) into milliseconds.
 * Falls back to 30s when absent/unparseable and saturates huge numeric values
 * to avoid overflowing `Date.now() + delay`.
 *
 * @param {string|number|null|undefined} value
 * @param {number} [now]
 * @returns {number}
 */
function retryAfterMs(value, now = Date.now()) {
  const text = String(value ?? '').trim();
  const delay = /^\d+$/.test(text)
    ? Number(text) * 1000
    : /^[A-Za-z]{3}, /.test(text)
      ? Date.parse(text) - now
      : NaN;

  if (Number.isNaN(delay)) {
    return DEFAULT_RETRY_AFTER_MS;
  }

  return Math.min(Number.MAX_SAFE_INTEGER - now, Math.max(0, delay));
}

/**
 * Resolve the job-local pacing directory shared across child downloaders.
 *
 * @param {object} [options]
 * @returns {string}
 */
function resolvePacingDir(options = {}) {
  if (options.dir) return options.dir;
  if (process.env.APKMIRROR_PACING_DIR) return process.env.APKMIRROR_PACING_DIR;

  const base = process.env.RUNNER_TEMP || os.tmpdir();
  const hash = createHash('sha256').update(process.cwd()).digest('hex').slice(0, 16);
  return path.join(base, `amb-apkmirror-${hash}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// 2. Lock & State Helpers
// ---------------------------------------------------------------------------

/**
 * Execute `work()` while holding an exclusive `flock` on `<dir>/lock`.
 * Closing stdin guarantees the lock is released even if Node exits unexpectedly.
 *
 * @template T
 * @param {string} dir
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
async function withFlock(dir, work) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });

  const lockFile = path.join(dir, 'lock');
  const lock = spawn(
    'flock',
    ['-w', LOCK_WAIT_SECONDS, lockFile, 'sh', '-c', 'printf ready; cat >/dev/null'],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  const exited = new Promise((resolve) => lock.once('exit', resolve));
  lock.stdin.on('error', () => {});

  try {
    await new Promise((resolve, reject) => {
      lock.once('error', reject);
      lock.stdout.once('data', resolve);
      lock.once('exit', (code) => {
        reject(new Error(`APKMirror pacing lock unavailable (${code})`));
      });
    });

    return await work();
  } finally {
    lock.stdin.end();
    if (lock.pid) await exited;
  }
}

/**
 * Read the shared pacing state JSON; returns `{}` if not yet created.
 *
 * @param {string} stateFile
 * @returns {Promise<{ next?: number, cooldown?: number }>}
 */
async function readState(stateFile) {
  try {
    return JSON.parse(await fs.readFile(stateFile, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

/**
 * Atomically persist pacing state via temp file + rename.
 *
 * @param {string} stateFile
 * @param {object} state
 */
async function writeState(stateFile, state) {
  const tmpFile = `${stateFile}.tmp`;
  await fs.writeFile(tmpFile, JSON.stringify(state), { mode: 0o600 });
  await fs.rename(tmpFile, stateFile);
}

// ---------------------------------------------------------------------------
// 3. Main Pacing Gate
// ---------------------------------------------------------------------------

/**
 * Run `fn({ cooldown })` with cross-process start-time pacing and shared
 * HTTP 429 cooldown enforcement.
 *
 * Slot-reservation design:
 *   The `flock` lock is held ONLY to read/reserve the next start timestamp
 *   slot in `state.json`, then released BEFORE `fn()` executes. That way
 *   concurrent APKMirror requests overlap in parallel while their launches
 *   remain spaced by `interval` ms (default 1500 ms).
 *
 * @template T
 * @param {(ctx: { cooldown: (value: any) => Promise<void> }) => Promise<T>} fn
 * @param {{ dir?: string, interval?: number }} [options]
 * @returns {Promise<T>}
 */
async function withApkmirrorPacing(fn, options = {}) {
  const dir = resolvePacingDir(options);
  const stateFile = path.join(dir, 'state.json');
  const interval = options.interval ?? DEFAULT_INTERVAL_MS;

  // Step 1: Briefly hold the lock to check cooldown and reserve a start slot.
  const waitMs = await withFlock(dir, async () => {
    const now = Date.now();
    const state = await readState(stateFile);

    if (state.cooldown > now) {
      throw Object.assign(new Error('APKMirror shared cooldown (HTTP 429)'), { status: 429 });
    }

    const scheduledStart = Math.max(now, state.next || 0);
    state.next = scheduledStart + interval;
    await writeState(stateFile, state);

    return scheduledStart - now;
  });

  // Step 2: Wait for our reserved slot *outside* the lock.
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  // Step 3: Execute the actual download concurrently with other workers.
  // Re-acquire the lock briefly only if this request hits an HTTP 429.
  return fn({
    cooldown: async (value) => {
      await withFlock(dir, async () => {
        const now = Date.now();
        const state = await readState(stateFile);
        state.cooldown = Math.max(state.cooldown || 0, now + Math.max(DEFAULT_INTERVAL_MS, retryAfterMs(value, now)));
        await writeState(stateFile, state);
      });
    },
  });
}

module.exports = { retryAfterMs, withApkmirrorPacing };
