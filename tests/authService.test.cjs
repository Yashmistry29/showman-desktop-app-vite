const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const vm = require('node:vm');

const serviceModule = import(pathToFileURL(path.resolve(__dirname, '../electron/authService.js')));
const token = (role, id = 1) =>
  `header.${Buffer.from(JSON.stringify({ role, id })).toString('base64url')}.signature`;
const response = (status, data, retryAfter = null) => ({
  status, ok: status >= 200 && status < 300,
  json: async () => data,
  headers: { get: () => retryAfter }
});
const loginData = { success: true, token: token('admin'), refreshToken: 'refresh-secret-1' };

async function setup(t, fetchRequest) {
  const { createAuthService } = await serviceModule;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'showman-auth-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const key = randomBytes(32);
  const encryption = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'test-keyring',
    encryptString(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    decryptString(value) {
      const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8');
    }
  };
  const states = [];
  const options = {
    storagePath: path.join(directory, 'auth-session.bin'),
    encryption, fetchRequest, onStateChanged: state => states.push(state)
  };
  const service = createAuthService(options);
  const login = () => service.request({ endpoint: '/user/sessions', method: 'POST', body: { username: 'test', password: 'test' } });
  return { service, login, states, options, createAuthService, directory };
}

// Persist ciphertext only and restore the same session without exposing credentials to React.
test('encrypted persistence survives restart and returns only non-secret state/results', async t => {
  const context = await setup(t, async (_url, options) => {
    assert.equal(options.redirect, 'error');
    return response(200, loginData);
  });
  const result = await context.login();
  assert.deepEqual(result, { success: true });
  const saved = await fs.readFile(context.options.storagePath);
  assert.equal(saved.includes(Buffer.from(loginData.token)), false);
  assert.equal(saved.includes(Buffer.from(loginData.refreshToken)), false);
  const restored = context.createAuthService(context.options);
  const state = await restored.getAuthState();
  assert.equal(state.authenticated, true);
  assert.equal(state.role, 'admin');
  assert.deepEqual(Object.keys(state).sort(), ['authenticated', 'expired', 'revision', 'role']);
});

// Multiple windows receiving 401s must share one rotation and retry with the new token.
test('concurrent 401s rotate once and synchronize the refreshed role', async t => {
  let rotations = 0;
  let retries = 0;
  const nextToken = token('user', 2);
  const context = await setup(t, async (url, options) => {
    if (url.endsWith('/user/sessions')) return response(200, loginData);
    if (url.endsWith('/user/tokens/refresh')) {
      rotations++;
      assert.equal(JSON.parse(options.body).refreshToken, loginData.refreshToken);
      await new Promise(resolve => setTimeout(resolve, 10));
      return response(200, { success: true, token: nextToken, refreshToken: 'rotated-secret' });
    }
    if (options.headers.Authorization === `Bearer ${nextToken}`) {
      retries++;
      return response(200, { success: true });
    }
    return response(401, { success: false });
  });
  await context.login();
  const results = await Promise.all(Array.from({ length: 5 }, () => context.service.request({ endpoint: '/price' })));
  assert.equal(rotations, 1);
  assert.equal(retries, 5);
  assert.ok(results.every(result => result.success));
  assert.equal(context.states.at(-1).role, 'user');
});

// A transient outage retains the session for retry; rejected refresh credentials clear it.
test('refresh server errors surface without logout; invalid refresh expires the session', async t => {
  let refreshStatus = 503;
  const context = await setup(t, async url => {
    if (url.endsWith('/user/sessions')) return response(200, loginData);
    if (url.endsWith('/user/tokens/refresh')) return response(refreshStatus, { success: false, message: 'Refresh failed' });
    return response(401, { success: false });
  });
  await context.login();
  await assert.rejects(context.service.request({ endpoint: '/price' }), /Refresh failed/);
  assert.equal((await context.service.getAuthState()).authenticated, true);
  refreshStatus = 401;
  await context.service.request({ endpoint: '/price' });
  assert.equal(context.states.at(-1).expired, true);
  assert.equal((await context.service.getAuthState()).authenticated, false);
  await assert.rejects(fs.readFile(context.options.storagePath), { code: 'ENOENT' });
});

// Signing out removes local credentials even if the revocation server cannot be reached.
test('logout revokes the main-owned refresh token and clears disk before network failure', async t => {
  let revoked = false;
  const context = await setup(t, async (_url, options) => {
    if (options.method === 'POST') return response(200, loginData);
    assert.equal(JSON.parse(options.body).refreshToken, loginData.refreshToken);
    await assert.rejects(fs.readFile(context.options.storagePath), { code: 'ENOENT' });
    revoked = true;
    throw new Error('Offline');
  });
  await context.login();
  await assert.rejects(context.service.request({ endpoint: '/user/sessions', method: 'DELETE' }), /Offline/);
  assert.equal(revoked, true);
  assert.equal((await context.service.getAuthState()).authenticated, false);
});

// Never attach local-backend credentials to the deployed server or arbitrary URLs.
test('backend binding, relative paths and internal refresh restrictions are enforced', async t => {
  let calls = 0;
  const context = await setup(t, async () => {
    calls++;
    return response(200, loginData);
  });
  await context.login();
  await assert.rejects(context.service.request({ endpoint: '/price', test: false }), /different backend/);
  for (const endpoint of ['https://example.invalid', '//example.invalid', '/\\example.invalid', '/price#fragment']) {
    await assert.rejects(context.service.request({ endpoint }), /Invalid API request/);
  }
  await assert.rejects(context.service.request({ endpoint: '/user/tokens/refresh', method: 'POST' }), /main process/);
  assert.equal(calls, 1);
});

// Unavailable keyrings and corrupted ciphertext are explicit startup failures, not new sessions.
test('encryption and decryption failures never fall back to plaintext', async t => {
  const context = await setup(t, async () => response(200, loginData));
  const unavailable = context.createAuthService({
    ...context.options, encryption: { isEncryptionAvailable: () => false }
  });
  await assert.rejects(unavailable.getAuthState(), /encryption is unavailable/);
  await fs.writeFile(context.options.storagePath, 'invalid ciphertext');
  const corrupt = context.createAuthService(context.options);
  await assert.rejects(corrupt.getAuthState());
  assert.equal(await fs.readFile(context.options.storagePath, 'utf8'), 'invalid ciphertext');
});

// A failed encrypted write cannot produce a successful login or leave credentials in memory.
test('storage errors reject login and attempt revocation of the unsaved session', async t => {
  let revoked = false;
  const context = await setup(t, async (_url, options) => {
    if (options.method === 'DELETE') revoked = true;
    return response(200, loginData);
  });
  await context.service.getAuthState();
  context.options.encryption.encryptString = () => { throw new Error('Encryption failed'); };
  await assert.rejects(context.login(), /Encryption failed/);
  assert.equal(revoked, true);
  assert.equal((await context.service.getAuthState()).authenticated, false);
});

// A logout queued behind rotation must win, including when a protected response arrives late.
test('logout during refresh cannot resurrect a session from an in-flight request', async t => {
  let releaseRefresh;
  let refreshStarted;
  const started = new Promise(resolve => { refreshStarted = resolve; });
  const blocked = new Promise(resolve => { releaseRefresh = resolve; });
  let revokedToken;
  const context = await setup(t, async (url, options) => {
    if (url.endsWith('/user/sessions') && options.method === 'POST') return response(200, loginData);
    if (url.endsWith('/user/sessions')) {
      revokedToken = JSON.parse(options.body).refreshToken;
      return response(200, { success: true });
    }
    if (url.endsWith('/user/tokens/refresh')) {
      refreshStarted();
      await blocked;
      return response(200, { success: true, token: token('user', 2), refreshToken: 'rotated-before-logout' });
    }
    return response(401, { success: false });
  });
  await context.login();
  const pendingRequest = context.service.request({ endpoint: '/price' });
  await started;
  const logout = context.service.request({ endpoint: '/user/sessions', method: 'DELETE' });
  releaseRefresh();
  await Promise.all([pendingRequest, logout]);
  assert.equal(revokedToken, 'rotated-before-logout');
  assert.equal((await context.service.getAuthState()).authenticated, false);
  await assert.rejects(fs.readFile(context.options.storagePath), { code: 'ENOENT' });
});

// Rotation invalidates the old server credential; a failed write must discard its saved copy.
test('failed persistence after rotation expires and deletes the old session', async t => {
  const context = await setup(t, async url => {
    if (url.endsWith('/user/sessions')) return response(200, loginData);
    if (url.endsWith('/user/tokens/refresh')) {
      context.options.encryption.encryptString = () => { throw new Error('Keyring failed'); };
      return response(200, { success: true, token: token('user', 2), refreshToken: 'not-persisted' });
    }
    return response(401, { success: false });
  });
  await context.login();
  await assert.rejects(context.service.request({ endpoint: '/price' }), /Sign in again/);
  assert.equal(context.states.at(-1).expired, true);
  assert.equal((await context.service.getAuthState()).authenticated, false);
  await assert.rejects(fs.readFile(context.options.storagePath), { code: 'ENOENT' });
});

// A 401 after the one permitted retry clears credentials instead of looping refresh forever.
test('retry rejection expires the session after exactly one refresh', async t => {
  let rotations = 0;
  const context = await setup(t, async url => {
    if (url.endsWith('/user/sessions')) return response(200, loginData);
    if (url.endsWith('/user/tokens/refresh')) {
      rotations++;
      return response(200, { success: true, token: token('user', 2), refreshToken: 'retry-secret' });
    }
    return response(401, { success: false });
  });
  await context.login();
  assert.deepEqual(await context.service.request({ endpoint: '/price' }), { success: false });
  assert.equal(rotations, 1);
  assert.equal(context.states.at(-1).expired, true);
  assert.equal((await context.service.getAuthState()).authenticated, false);
});

// Rate-limit metadata must reach the existing login countdown unchanged.
test('login 429 retains Retry-After without creating a session', async t => {
  const context = await setup(t, async () => response(429, { success: false, message: 'Try later' }, '45'));
  assert.deepEqual(await context.login(), { success: false, message: 'Try later', retryAfter: 45 });
  assert.equal((await context.service.getAuthState()).authenticated, false);
});

// Bridge callbacks receive only state, and their cleanup never returns Electron objects.
test('preload exposes state and request actions without token getters or event objects', async () => {
  let bridge;
  const listeners = new Map();
  const invokes = [];
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../electron/preload.cjs'), 'utf8'), {
    require() {
      return {
        contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
        ipcRenderer: {
          send() {},
          invoke(channel, args) { invokes.push({ channel, args }); return Promise.resolve(); },
          on(channel, callback) { listeners.set(channel, callback); },
          removeListener(channel) { listeners.delete(channel); return { notCloneable() {} }; }
        }
      };
    }
  });
  assert.equal(bridge.setAuthRole, undefined);
  assert.equal(bridge.getToken, undefined);
  let callbackArgs;
  const remove = bridge.onAuthChanged((...args) => { callbackArgs = args; });
  const state = { authenticated: true, role: 'admin', revision: 1 };
  listeners.get('AuthStateChanged')({ secret: 'event' }, state);
  assert.deepEqual(callbackArgs, [state]);
  assert.equal(remove(), undefined);
  assert.equal(listeners.size, 0);
  await bridge.request('/price', 'GET', undefined, true);
  assert.equal(invokes[0].channel, 'ApiRequest');
  assert.equal(invokes[0].args.endpoint, '/price');
});

// Renderer initialization discards legacy credentials and rejects stale cross-window state.
test('renderer removes legacy tokens and stays synchronized even when logout fails remotely', async t => {
  const previousWindow = global.window;
  const previousStorage = global.localStorage;
  t.after(() => {
    if (previousWindow === undefined) delete global.window;
    else global.window = previousWindow;
    if (previousStorage === undefined) delete global.localStorage;
    else global.localStorage = previousStorage;
  });
  const storage = new Map([
    ['showmanAccessToken', 'legacy-access'],
    ['showmanRefreshToken', 'legacy-refresh'],
    ['unrelated', 'preserve']
  ]);
  global.localStorage = { removeItem: key => storage.delete(key) };
  global.window = new EventTarget();
  let stateListener;
  let current = { authenticated: false, role: 'user', revision: 1 };
  global.window.showman = {
    onAuthChanged(callback) { stateListener = callback; },
    getAuthState: async () => current,
    async request(endpoint) {
      if (endpoint === '/user/sessions') {
        current = { authenticated: true, role: 'admin', revision: 2 };
        return { data: { success: true }, authState: current };
      }
      current = { authenticated: false, role: 'user', revision: 3 };
      throw new Error('Remote revocation unavailable');
    }
  };
  const helpers = await import(pathToFileURL(path.resolve(__dirname, '../src/utils/Helpers/HelpersMethod.js')));
  await helpers.initializeAuthState();
  assert.deepEqual([...storage], [['unrelated', 'preserve']]);
  assert.equal(helpers.hasAuthTokens(), false);
  assert.deepEqual(await helpers.sendRequest('/user/sessions', 'POST'), { success: true });
  assert.equal(helpers.hasAuthTokens(), true);
  assert.equal(helpers.getAuthRole(), 'admin');
  await assert.rejects(helpers.sendRequest('/logout', 'DELETE'), /Remote revocation unavailable/);
  assert.equal(helpers.hasAuthTokens(), false);
  stateListener({ authenticated: true, role: 'admin', revision: 2 });
  assert.equal(helpers.hasAuthTokens(), false);
});
