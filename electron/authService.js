import fs from 'node:fs/promises';
import path from 'node:path';
import { url, test_url } from './apiConfig.js';

// These routes must not inherit the current Bearer token or trigger automatic
// refresh. Login and logout also have dedicated session-management branches.
const publicRoutes = new Set([
  'POST /user/sessions',
  'POST /user/password-resets',
  'DELETE /user/sessions'
]);

// Decode only for menus and UI visibility; this does not verify the JWT.
// The backend remains responsible for authentication and authorization.
const readRole = (token) => {
  if (!token) return 'user';
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return payload.role === 'admin' ? 'admin' : 'user';
  } catch (error) {
    console.error('Unable to read the authentication role:', error);
    return 'user';
  }
};

// Apply the same structural checks to decrypted files and server responses.
// Retain the backend with the credentials so they cannot be reused on the
// other configured server. Copy only fields that belong in the saved session.
const validateSession = (value) => {
  if (
    !value || typeof value.token !== 'string' || !value.token ||
    typeof value.refreshToken !== 'string' || !value.refreshToken ||
    ![url, test_url].includes(value.baseUrl)
  ) {
    throw new Error('Authentication data did not include a valid session');
  }
  return { token: value.token, refreshToken: value.refreshToken, baseUrl: value.baseUrl };
};

// Login/refresh use top-level token fields. Remove those fields before an API
// result crosses IPC; renderers should receive results, not session credentials.
const withoutTokens = (data) => {
  const { token: _token, refreshToken: _refreshToken, ...result } = data;
  return result;
};

/**
 * Own one application's session in the Electron main process.
 * `encryption` is Electron safeStorage; fetch and encryption can be substituted
 * in tests without real accounts or the application's saved-session file.
 * `onStateChanged` publishes non-secret state to native menus and open windows.
 * Credentials stay in this closure and in the encrypted file at `storagePath`.
 */
export const createAuthService = ({
  storagePath,
  encryption,
  onStateChanged,
  fetchRequest = globalThis.fetch
}) => {
  let session = null;
  // Changes on login/logout/expiry, but not rotation. In-flight requests use
  // this generation to avoid refreshing or clearing a replacement session.
  let epoch = 0;
  // Orders non-secret state notifications so renderers can ignore stale updates.
  let revision = 0;
  let initialization;
  let authQueue = Promise.resolve();
  let refreshJob = null;

  // "Authenticated" means a saved session exists, not that its access token
  // is unexpired. A protected request can refresh it when the server returns 401.
  // `expired` marks a forced-sign-out notification rather than stored token data.
  const getState = (expired = false) => ({
    authenticated: Boolean(session),
    role: readRole(session?.token),
    revision,
    expired
  });

  // Refuse to persist sessions without OS-backed encryption. On Linux,
  // basic_text is not a secure keyring even if encryption reports available.
  const checkEncryption = () => {
    if (
      !encryption.isEncryptionAvailable() ||
      (process.platform === 'linux' && encryption.getSelectedStorageBackend() === 'basic_text')
    ) {
      throw new Error('Secure token encryption is unavailable. No plaintext session will be stored.');
    }
  };

  // Share one startup read across callers. Only a missing file means "signed
  // out"; unreadable/corrupt files and decryption failures reject initialization.
  // The promise also retains failures so later callers cannot bypass startup.
  const initialize = () => {
    if (!initialization) {
      initialization = (async () => {
        checkEncryption();
        let encrypted;
        try {
          encrypted = await fs.readFile(storagePath);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        if (encrypted) {
          session = validateSession(JSON.parse(encryption.decryptString(encrypted)));
        }
        revision++;
        onStateChanged(getState());
      })();
    }
    return initialization;
  };

  // Serialize login, rotation, and logout so disk writes and credential changes
  // cannot overlap. Ordinary API calls remain concurrent. Recover only the
  // queue's tail after failure; the returned operation still rejects its caller.
  const serializeAuth = (operation) => {
    const result = authQueue.then(operation);
    authQueue = result.then(() => undefined, () => undefined);
    return result;
  };

  // Call from the auth queue. `replace` advances the session generation;
  // rotation keeps the generation so requests can retry with the refreshed token.
  const saveSession = async (next, { replace = false, expired = false } = {}) => {
    if (next) {
      checkEncryption();
      const encrypted = encryption.encryptString(JSON.stringify(next));
      await fs.mkdir(path.dirname(storagePath), { recursive: true });
      const temporaryPath = `${storagePath}.tmp`;
      // Persist ciphertext before publishing the new in-memory session. Renaming
      // a sibling temporary file avoids overwriting the saved file with partial data.
      try {
        await fs.writeFile(temporaryPath, encrypted, { mode: 0o600 });
        await fs.rename(temporaryPath, storagePath);
      } catch (error) {
        try {
          await fs.unlink(temporaryPath);
        } catch (cleanupError) {
          if (cleanupError.code !== 'ENOENT') {
            console.error('Unable to remove the encrypted temporary session:', cleanupError);
          }
        }
        throw error;
      }
    } else {
      // Treat an already-removed file as signed out, but propagate other delete
      // failures instead of claiming the persisted credentials were cleared.
      try {
        await fs.unlink(storagePath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    // Publish only after persistence succeeds, keeping memory and saved state aligned.
    session = next;
    if (replace) epoch++;
    revision++;
    onStateChanged(getState(expired));
  };

  // Internal transport: callers decide whether credentials belong on a request.
  // Redirects are rejected so a configured backend cannot redirect an
  // authenticated request/body to an unapproved destination.
  const request = async (requestUrl, method, body, token) => {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetchRequest(requestUrl, {
      method,
      headers,
      redirect: 'error',
      body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(body)
    });
    let data;
    try {
      data = await response.json();
    } catch (error) {
      throw new Error(`Server returned an invalid response (${response.status})`, { cause: error });
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error(`Server returned an invalid response (${response.status})`);
    }
    if (response.status === 429) {
      // Preserve the server's seconds-based cooldown for the existing login UI.
      const retryAfter = response.headers.get('Retry-After');
      if (retryAfter && /^\d+$/.test(retryAfter)) data.retryAfter = Number(retryAfter);
    }
    return { response, data };
  };

  // Deduplicate rotation across all windows, including delayed 401 responses.
  // A changed generation means another login/logout already replaced this
  // session; a changed token within the generation means rotation already won.
  const refresh = async (requestEpoch, oldToken) => {
    if (requestEpoch !== epoch) return false;
    if (session?.token !== oldToken) return Boolean(session);
    if (!refreshJob || refreshJob.epoch !== requestEpoch) {
      const job = {
        epoch: requestEpoch,
        promise: serializeAuth(async () => {
          // Recheck after waiting for the queue: login or logout may have run
          // since this caller first observed its 401.
          if (requestEpoch !== epoch) return false;
          if (session?.token !== oldToken) return Boolean(session);
          if (!session) return false;
          const { response, data } = await request(
            `${session.baseUrl}/user/tokens/refresh`, 'POST', { refreshToken: session.refreshToken }
          );
          if (!response.ok || !data.success) {
            if (response.status === 400 || response.status === 401) {
              // Rejected refresh credentials require sign-in again. Other HTTP
              // failures reject below without discarding a potentially valid session.
              await saveSession(null, { replace: true, expired: true });
              return false;
            }
            throw new Error(`Unable to refresh the session: ${data.message || `HTTP ${response.status}`}`);
          }
          try {
            const next = validateSession({ ...data, baseUrl: session.baseUrl });
            await saveSession(next);
          } catch (error) {
            // The server has rotated the refresh token; the old saved session is no longer usable.
            await saveSession(null, { replace: true, expired: true });
            throw new Error('Unable to securely save the refreshed session. Sign in again.', { cause: error });
          }
          return true;
        })
      };
      refreshJob = job;
    }
    const job = refreshJob;
    try {
      return await job.promise;
    } finally {
      // An older waiter must not erase the reference to a newer refresh job.
      if (refreshJob === job) refreshJob = null;
    }
  };

  // Renderer-facing request entry point. `test` preserves the existing helper
  // contract: true selects localhost; false selects the deployed backend.
  // Reject malformed destinations before attaching any session credentials.
  const requestAPI = async ({ endpoint = '', method = 'GET', body, test = true } = {}) => {
    await initialize();
    if (
      typeof endpoint !== 'string' || (endpoint && !endpoint.startsWith('/')) ||
      endpoint.startsWith('//') || /[\\#]/.test(endpoint) ||
      typeof method !== 'string' || typeof test !== 'boolean'
    ) {
      throw new Error('Invalid API request: use a relative backend path and a boolean server selection');
    }
    const httpMethod = method.toUpperCase();
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(httpMethod)) {
      throw new Error('Unsupported API request method');
    }
    const baseUrl = test ? test_url : url;
    const requestUrl = new URL(`${baseUrl}${endpoint || '/'}`);
    if (requestUrl.origin !== new URL(baseUrl).origin) {
      throw new Error('API requests must target the configured backend');
    }
    if ((httpMethod === 'GET' || httpMethod === 'HEAD') && body) {
      for (const [key, value] of Object.entries(body)) {
        if (value !== undefined && value !== null) requestUrl.searchParams.append(key, String(value));
      }
    }
    const route = `${httpMethod} ${requestUrl.pathname.toLowerCase()}`;
    if (requestUrl.pathname.toLowerCase() === '/user/tokens/refresh') {
      // Only the internal rotation path may supply the main-owned refresh token.
      throw new Error('Refresh tokens are managed by the main process');
    }
    if (route === 'POST /user/sessions') {
      return serializeAuth(async () => {
        const { response, data } = await request(requestUrl.href, httpMethod, body);
        if (response.ok && data.success) {
          const next = validateSession({ ...data, baseUrl });
          try {
            await saveSession(next, { replace: true });
          } catch (error) {
            // Login created a server session, but secure persistence failed.
            // Attempt to revoke that otherwise-orphaned session and still report
            // the original storage error instead of returning login success.
            try {
              await request(`${baseUrl}/user/sessions`, 'DELETE', { refreshToken: next.refreshToken });
            } catch (revokeError) {
              console.error('Unable to revoke the unsaved login session:', revokeError);
            }
            throw error;
          }
        }
        return withoutTokens(data);
      });
    }
    if (route === 'DELETE /user/sessions') {
      return serializeAuth(async () => {
        const previous = session;
        // Clear disk and memory before contacting the backend. A network outage
        // must not retain local credentials; revocation failures still surface.
        // Use the session's own backend even if the caller changed `test`.
        await saveSession(null, { replace: true });
        if (!previous) return { success: true, message: 'Already signed out' };
        try {
          const { data } = await request(
            `${previous.baseUrl}/user/sessions`, 'DELETE', { refreshToken: previous.refreshToken }
          );
          if (!data.success) console.error('Unable to revoke the refresh session:', data.message);
          return withoutTokens(data);
        } catch (error) {
          console.error('Unable to revoke the refresh session after clearing local tokens:', error);
          throw error;
        }
      });
    }
    const isPublic = publicRoutes.has(route);
    // Do not send a local-backend session to production, or vice versa.
    if (!isPublic && session && session.baseUrl !== baseUrl) {
      throw new Error('This session belongs to a different backend. Sign out and sign in to the selected backend.');
    }
    const requestEpoch = epoch;
    const oldToken = isPublic ? undefined : session?.token;
    let result = await request(requestUrl.href, httpMethod, body, oldToken);
    if (isPublic || result.response.status !== 401 || requestEpoch !== epoch) {
      return withoutTokens(result.data);
    }
    if (!session) {
      // No refresh credential exists; notify open windows to return to login.
      revision++;
      onStateChanged(getState(true));
      return withoutTokens(result.data);
    }
    if (!await refresh(requestEpoch, oldToken)) return withoutTokens(result.data);
    // Logout or another login may have completed while this request awaited
    // shared rotation. Never retry this old request using a replacement session.
    if (requestEpoch !== epoch) return withoutTokens(result.data);
    const retryToken = session.token;
    result = await request(requestUrl.href, httpMethod, body, retryToken);
    if (result.response.status === 401) {
      // Retry at most once. Clear only the credentials used by this retry;
      // a later successful rotation or replacement session must survive.
      await serializeAuth(async () => {
        if (requestEpoch === epoch && session?.token === retryToken) {
          await saveSession(null, { replace: true, expired: true });
        }
      });
    }
    return withoutTokens(result.data);
  };

  return {
    async getAuthState() {
      await initialize();
      return getState();
    },
    request: requestAPI
  };
};
