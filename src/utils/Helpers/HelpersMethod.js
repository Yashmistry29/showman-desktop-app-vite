let authState = { authenticated: false, role: 'user', revision: -1 };
let initialization;

const applyAuthState = (next) => {
  if (next.revision <= authState.revision) return;
  authState = next;
  window.dispatchEvent(new Event('showman:auth-changed'));
  if (next.expired) window.dispatchEvent(new Event('showman:auth-expired'));
};

export const initializeAuthState = () => {
  if (!initialization) {
    initialization = (async () => {
      localStorage.removeItem('showmanAccessToken');
      localStorage.removeItem('showmanRefreshToken');
      window.showman.onAuthChanged(applyAuthState);
      applyAuthState(await window.showman.getAuthState());
    })();
  }
  return initialization;
};

// These compatibility helpers expose presentation state, never authentication tokens.
export const getAuthRole = () => authState.role;
export const hasAuthTokens = () => authState.authenticated;

export const goToURL = (url, newTab = true) => {
  if (newTab) {
    window.open(url, "_blank")
  } else {
    window.open(url, "_self")
  }
}

export const sendRequest = async (endpoint = '', method = 'GET', body, useLocalServer = true) => {
  await initializeAuthState();
  try {
    const { data, authState: next } = await window.showman.request(endpoint, method, body, useLocalServer);
    applyAuthState(next);
    return data;
  } catch (error) {
    try {
      applyAuthState(await window.showman.getAuthState());
    } catch (stateError) {
      console.error('Unable to synchronize authentication after a request failure:', stateError);
    }
    throw error;
  }
};
