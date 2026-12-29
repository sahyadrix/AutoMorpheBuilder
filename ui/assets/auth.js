/**
 * @file auth.js
 * @description
 * Zero-backend GitHub authentication and REST/Git Data API helpers for
 * AutoMorpheBuilder UI.
 *
 * Security model:
 *   - No token or OAuth client secret is ever embedded in this static site.
 *   - Visitors authenticate with their own fine-grained GitHub PAT
 *     (`contents: write`, plus optional `actions: write` for dispatching builds),
 *     scoped to their own repository.
 *   - Stored in `sessionStorage` by default (cleared on tab close), or
 *     `localStorage` only when the user ticks "Remember in this browser".
 *   - Sent exclusively to `https://api.github.com`.
 */

// ---------------------------------------------------------------------------
// 1. Token Storage Helpers
// ---------------------------------------------------------------------------

const SESSION_KEY = 'amb-ui-token';
const USER_KEY    = 'amb-ui-user';
const PERSIST_KEY = 'amb-ui-token-persist';

function storageFor(persist) {
  return persist ? localStorage : sessionStorage;
}

/**
 * Return the active GitHub token from session or local storage, or `null`.
 *
 * @returns {string|null}
 */
export function getToken() {
  try {
    return sessionStorage.getItem(SESSION_KEY) || localStorage.getItem(SESSION_KEY) || null;
  } catch {
    return null;
  }
}

/**
 * Persist token and cached user metadata.
 *
 * @param {string} token
 * @param {object|null} user
 * @param {boolean} [persist=false]
 */
export function setToken(token, user, persist = false) {
  clearToken();
  try {
    const store = storageFor(persist);
    store.setItem(SESSION_KEY, token);
    if (user) store.setItem(USER_KEY, JSON.stringify(user));
    localStorage.setItem(PERSIST_KEY, persist ? '1' : '0');
  } catch {
    // Ignore storage errors.
  }
}

/** Clear stored token and cached user profile from both storages. */
export function clearToken() {
  try {
    sessionStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(USER_KEY);
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(PERSIST_KEY);
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Return cached GitHub user object (`{ login, avatar_url, html_url }`), or `null`.
 *
 * @returns {object|null}
 */
export function getUser() {
  try {
    const raw = sessionStorage.getItem(USER_KEY) || localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** @returns {boolean} True when a GitHub token is currently loaded. */
export function isAuthenticated() {
  return Boolean(getToken());
}

/**
 * Validate and store a fine-grained GitHub PAT by calling `GET /user`.
 *
 * @param {string} rawToken
 * @param {boolean} [persist=false]
 * @returns {Promise<{ token: string, user: object }>}
 */
export async function signInWithToken(rawToken, persist = false) {
  const token = String(rawToken || '').trim();
  if (!token) throw new Error('Enter a GitHub personal access token.');
  const user = await ghFetch('/user', token);
  const profile = { login: user.login, avatar_url: user.avatar_url, html_url: user.html_url };
  setToken(token, profile, persist);
  return { token, user: profile };
}

/** Sign out and remove the stored PAT. */
export function signOut() {
  clearToken();
}

// ---------------------------------------------------------------------------
// 2. GitHub API Helper
// ---------------------------------------------------------------------------

/**
 * Perform a GitHub REST API call.
 *
 * @param {string} path Relative API path (e.g. `/repos/owner/repo`) or full URL.
 * @param {string|null} token
 * @param {RequestInit} [init={}]
 * @returns {Promise<any>}
 */
export async function ghFetch(path, token, init = {}) {
  const url = path.startsWith('http') ? path : `https://api.github.com${path}`;
  const r = await fetch(url, {
    ...init,
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {}),
    },
  });
  if (!r.ok) {
    let detail = '';
    try { detail = (await r.json()).message || ''; } catch { /* ignore */ }
    throw new Error(`GitHub API ${r.status}: ${detail || r.statusText}`);
  }
  if (r.status === 204) return null;
  return r.json();
}

// ---------------------------------------------------------------------------
// 3. Atomic Dual-File Commit & Pull Request Helpers
// ---------------------------------------------------------------------------

/**
 * Percent-encode each segment of a Git branch name while preserving `/`
 * separators required by GitHub's `/git/ref/heads/...` endpoints.
 *
 * @param {string} branch
 * @returns {string}
 */
function encodeBranchPath(branch) {
  return String(branch || '').split('/').map(encodeURIComponent).join('/');
}

/**
 * Create a single atomic commit containing all provided files directly on
 * `branch` using the Git Data API (1 CI run, 1 CodeQL run, zero partial state).
 *
 * @param {object} params
 * @param {string} params.repo `owner/repo`
 * @param {string} [params.branch] Defaults to repository default branch.
 * @param {string} params.token
 * @param {Record<string, string>} params.files Map of repo-relative path -> content.
 * @param {string} params.message Commit message.
 * @returns {Promise<{ sha: string, html_url: string, branch: string }>}
 */
export async function commitFiles({ repo, branch, token, files, message }) {
  const entries = Object.entries(files || {});
  if (!entries.length) throw new Error('No files to commit.');

  const headers = { 'content-type': 'application/json' };
  let targetBranch = branch;
  if (!targetBranch) {
    const meta = await ghFetch(`/repos/${repo}`, token);
    targetBranch = meta.default_branch;
  }
  const branchRef = encodeBranchPath(targetBranch);

  // 1. Resolve current branch tip and its base tree.
  const refData = await ghFetch(`/repos/${repo}/git/ref/heads/${branchRef}`, token);
  const parentSha = refData.object.sha;
  const parentCommit = await ghFetch(`/repos/${repo}/git/commits/${parentSha}`, token);

  // 2. Upload all modified files as UTF-8 blobs in parallel.
  const treeEntries = await Promise.all(
    entries.map(async ([filePath, content]) => {
      const blob = await ghFetch(`/repos/${repo}/git/blobs`, token, {
        method: 'POST',
        headers,
        body: JSON.stringify({ content, encoding: 'utf-8' }),
      });
      return { path: filePath, mode: '100644', type: 'blob', sha: blob.sha };
    }),
  );

  // 3. Create one tree and one commit referencing parentSha.
  const newTree = await ghFetch(`/repos/${repo}/git/trees`, token, {
    method: 'POST',
    headers,
    body: JSON.stringify({ base_tree: parentCommit.tree.sha, tree: treeEntries }),
  });

  const commit = await ghFetch(`/repos/${repo}/git/commits`, token, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      message: message || 'chore: update config.json and patches.json via UI',
      tree: newTree.sha,
      parents: [parentSha],
    }),
  });

  // 4. Fast-forward the target branch ref (never force-push).
  await ghFetch(`/repos/${repo}/git/refs/heads/${branchRef}`, token, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ sha: commit.sha, force: false }),
  });

  return {
    sha: commit.sha,
    html_url: `https://github.com/${repo}/commit/${commit.sha}`,
    branch: targetBranch,
  };
}

/**
 * Commit `files` together on a new branch and open a pull request against the
 * default branch.
 *
 * @param {object} params
 * @returns {Promise<object>} Created PR object from GitHub API.
 */
export async function pushAsPR({ repo, branch, baseBranch, token, files, title, body }) {
  const headers = { 'content-type': 'application/json' };
  let base = baseBranch;
  if (!base) {
    const meta = await ghFetch(`/repos/${repo}`, token);
    base = meta.default_branch;
  }

  const baseRefPath = encodeBranchPath(base);
  const branchRefPath = encodeBranchPath(branch);
  const baseRef = await ghFetch(`/repos/${repo}/git/ref/heads/${baseRefPath}`, token);
  const refSha = baseRef.object.sha;

  try {
    await ghFetch(`/repos/${repo}/git/refs/heads/${branchRefPath}`, token);
  } catch {
    await ghFetch(`/repos/${repo}/git/refs`, token, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: refSha }),
    });
  }

  const baseCommit = await ghFetch(`/repos/${repo}/git/commits/${refSha}`, token);
  const tree = await Promise.all(
    Object.entries(files).map(async ([filePath, content]) => {
      const blob = await ghFetch(`/repos/${repo}/git/blobs`, token, {
        method: 'POST',
        headers,
        body: JSON.stringify({ content, encoding: 'utf-8' }),
      });
      return { path: filePath, mode: '100644', type: 'blob', sha: blob.sha };
    }),
  );

  const newTree = await ghFetch(`/repos/${repo}/git/trees`, token, {
    method: 'POST',
    headers,
    body: JSON.stringify({ base_tree: baseCommit.tree.sha, tree }),
  });

  const commit = await ghFetch(`/repos/${repo}/git/commits`, token, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      message: title || 'UI: update AutoMorpheBuilder config',
      tree: newTree.sha,
      parents: [refSha],
    }),
  });

  await ghFetch(`/repos/${repo}/git/refs/heads/${branchRefPath}`, token, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ sha: commit.sha, force: true }),
  });

  return ghFetch(`/repos/${repo}/pulls`, token, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      title: title || 'UI: update AutoMorpheBuilder config',
      head: branch,
      base,
      body: body || 'Generated by AutoMorpheBuilder UI.',
      maintainer_can_modify: true,
    }),
  });
}

// ---------------------------------------------------------------------------
// 4. Workflow Dispatch & Status Helpers
// ---------------------------------------------------------------------------

/**
 * Trigger a `workflow_dispatch` workflow (e.g. `morphe-build.yml`).
 *
 * @param {object} params
 * @param {string} params.repo
 * @param {string} params.workflowFile
 * @param {string} [params.ref='main']
 * @param {Record<string, string|boolean>} [params.inputs={}]
 * @param {string} params.token
 */
export async function dispatchWorkflow({ repo, workflowFile, ref = 'main', inputs = {}, token }) {
  await ghFetch(`/repos/${repo}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`, token, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ref, inputs }),
  });
}

/**
 * Fetch the latest run of `morphe-build.yml` (and total completed run count)
 * for the header status strip. Works unauthenticated on public repos.
 *
 * @param {string} repo
 * @param {string|null} [token=null]
 * @returns {Promise<{ latestBuild: object|null, completedRuns: number|null }>}
 */
export async function fetchRepoStatus(repo, token = null) {
  let latestBuild = null;
  let completedRuns = null;
  try {
    const buildRes = await ghFetch(`/repos/${repo}/actions/workflows/morphe-build.yml/runs?per_page=1`, token);
    latestBuild = buildRes?.workflow_runs?.[0] || null;
  } catch {
    // Non-fatal; strip falls back cleanly.
  }
  try {
    const countRes = await ghFetch(`/repos/${repo}/actions/runs?status=completed&per_page=1`, token);
    const n = Number(countRes?.total_count);
    if (Number.isFinite(n)) completedRuns = n;
  } catch {
    // Non-fatal.
  }
  return { latestBuild, completedRuns };
}
