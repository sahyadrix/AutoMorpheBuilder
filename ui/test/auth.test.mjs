import test from 'node:test';
import assert from 'node:assert/strict';

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

globalThis.sessionStorage = makeStorage();
globalThis.localStorage = makeStorage();

const {
  getToken,
  getUser,
  isAuthenticated,
  signInWithToken,
  signOut,
  commitFiles,
  pushAsPR,
  dispatchWorkflow,
} = await import('../assets/auth.js');

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'ERR',
    json: async () => body,
  };
}

test('PAT storage defaults to sessionStorage and clears both stores on signOut', async () => {
  sessionStorage.clear();
  localStorage.clear();

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(url, 'https://api.github.com/user');
    return jsonResponse({ login: 'sahyadrix', avatar_url: 'https://example.com/a.png', html_url: 'https://github.com/sahyadrix' });
  };
  try {
    await signInWithToken('  ghp_test_session  ', false);
    assert.equal(isAuthenticated(), true);
    assert.equal(getToken(), 'ghp_test_session');
    assert.equal(sessionStorage.getItem('amb-ui-token'), 'ghp_test_session');
    assert.equal(localStorage.getItem('amb-ui-token'), null);
    assert.equal(getUser().login, 'sahyadrix');

    await signInWithToken('ghp_test_persist', true);
    assert.equal(localStorage.getItem('amb-ui-token'), 'ghp_test_persist');
    assert.equal(sessionStorage.getItem('amb-ui-token'), null);

    signOut();
    assert.equal(isAuthenticated(), false);
    assert.equal(getToken(), null);
    assert.equal(getUser(), null);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('signInWithToken rejects blank tokens before calling fetch', async () => {
  let called = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => { called = true; return jsonResponse({}); };
  try {
    await assert.rejects(() => signInWithToken('   '), /Enter a GitHub personal access token/);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('commitFiles bundles multiple files into one atomic commit and encodes branch segments', async () => {
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/git/ref/heads/feature/my%20branch')) return jsonResponse({ object: { sha: 'parent123' } });
    if (url.endsWith('/git/commits/parent123')) return jsonResponse({ tree: { sha: 'tree_base' } });
    if (url.endsWith('/git/blobs')) return jsonResponse({ sha: `blob_${calls.length}` });
    if (url.endsWith('/git/trees')) return jsonResponse({ sha: 'tree_new' });
    if (url.endsWith('/git/commits')) return jsonResponse({ sha: 'commit_new_sha' });
    if (url.endsWith('/git/refs/heads/feature/my%20branch') && init.method === 'PATCH') return jsonResponse({});
    throw new Error(`Unexpected fetch: ${init.method || 'GET'} ${url}`);
  };

  try {
    const res = await commitFiles({
      repo: 'sahyadrix/AutoMorpheBuilder',
      branch: 'feature/my branch',
      token: 'tok',
      files: { 'config.json': '{}', 'patches.json': '{}' },
      message: 'chore: update both files',
    });

    assert.equal(res.sha, 'commit_new_sha');
    assert.equal(res.branch, 'feature/my branch');
    assert.equal(res.html_url, 'https://github.com/sahyadrix/AutoMorpheBuilder/commit/commit_new_sha');

    const treeCall = calls.find((c) => c.url.endsWith('/git/trees'));
    assert.equal(treeCall.body.base_tree, 'tree_base');
    assert.deepEqual(treeCall.body.tree.map((t) => t.path).sort(), ['config.json', 'patches.json']);

    const patchCall = calls.find((c) => c.method === 'PATCH');
    assert.equal(patchCall.body.force, false);
    assert.equal(patchCall.body.sha, 'commit_new_sha');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('commitFiles throws when no files are provided', async () => {
  await assert.rejects(
    () => commitFiles({ repo: 'o/r', branch: 'main', token: 't', files: {}, message: 'm' }),
    /No files to commit/,
  );
});

test('pushAsPR creates branch when missing, commits files, and opens PR', async () => {
  const calls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/repos/sahyadrix/AutoMorpheBuilder') && !init.method) return jsonResponse({ default_branch: 'main' });
    if (url.endsWith('/git/ref/heads/main')) return jsonResponse({ object: { sha: 'base_sha' } });
    if (url.endsWith('/git/refs/heads/ui/update-1') && !init.method) return jsonResponse({ message: 'Not Found' }, 404);
    if (url.endsWith('/git/refs') && init.method === 'POST') return jsonResponse({});
    if (url.endsWith('/git/commits/base_sha')) return jsonResponse({ tree: { sha: 'base_tree' } });
    if (url.endsWith('/git/blobs')) return jsonResponse({ sha: `b_${calls.length}` });
    if (url.endsWith('/git/trees')) return jsonResponse({ sha: 'new_tree' });
    if (url.endsWith('/git/commits')) return jsonResponse({ sha: 'pr_commit' });
    if (url.endsWith('/git/refs/heads/ui/update-1') && init.method === 'PATCH') return jsonResponse({});
    if (url.endsWith('/pulls') && init.method === 'POST') return jsonResponse({ number: 7, html_url: 'https://github.com/sahyadrix/AutoMorpheBuilder/pull/7' });
    throw new Error(`Unexpected fetch: ${init.method || 'GET'} ${url}`);
  };

  try {
    const pr = await pushAsPR({
      repo: 'sahyadrix/AutoMorpheBuilder',
      branch: 'ui/update-1',
      token: 'tok',
      files: { 'config.json': '{}', 'patches.json': '{}' },
      title: 'chore: update via UI',
      body: 'Body text',
    });
    assert.equal(pr.number, 7);
    const prCall = calls.find((c) => c.url.endsWith('/pulls'));
    assert.equal(prCall.body.head, 'ui/update-1');
    assert.equal(prCall.body.base, 'main');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('dispatchWorkflow posts to workflow dispatches endpoint', async () => {
  let seen = null;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    seen = { url, method: init.method, body: JSON.parse(init.body) };
    return jsonResponse(null, 204);
  };
  try {
    await dispatchWorkflow({ repo: 'sahyadrix/AutoMorpheBuilder', workflowFile: 'morphe-build.yml', ref: 'main', token: 'tok' });
    assert.equal(seen.url, 'https://api.github.com/repos/sahyadrix/AutoMorpheBuilder/actions/workflows/morphe-build.yml/dispatches');
    assert.equal(seen.method, 'POST');
    assert.equal(seen.body.ref, 'main');
  } finally {
    globalThis.fetch = origFetch;
  }
});
