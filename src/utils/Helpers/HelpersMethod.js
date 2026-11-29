import { url, test_url } from "../Data/BaseURL"

const ACCESS_TOKEN_KEY = "showmanAccessToken";
const REFRESH_TOKEN_KEY = "showmanRefreshToken";
let refreshRequest = null;

const publicAuthRoutes = new Set([
  "POST /user/sessions",
  "POST /user/accounts",
  "POST /user/password-resets",
  "POST /user/tokens/refresh",
  "DELETE /user/sessions",
]);

export const storeAuthTokens = ({ token, refreshToken }) => {
  if (typeof token !== "string" || typeof refreshToken !== "string") {
    throw new Error("Login response did not include both authentication tokens");
  }
  localStorage.setItem(ACCESS_TOKEN_KEY, token);
  localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
};

export const clearAuthTokens = () => {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
};

export const hasAuthTokens = () =>
  Boolean(
    localStorage.getItem(ACCESS_TOKEN_KEY) ||
    localStorage.getItem(REFRESH_TOKEN_KEY)
  );

const parseResponse = async (response) => {
  try {
    return await response.json();
  } catch {
    return {
      success: false,
      message: `Server returned an invalid response (${response.status})`,
    };
  }
};

const buildRequestUrl = (baseUrl, endpoint, body, isReadRequest) => {
  const query = new URLSearchParams();
  if (isReadRequest && body) {
    Object.entries(body).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        query.append(key, String(value));
      }
    });
  }

  const queryString = query.toString();
  return `${baseUrl}${endpoint}${queryString ? `${endpoint.includes('?') ? '&' : '?'}${queryString}` : ''}`;
};

const request = async (requestUrl, httpMethod, body, token) => {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(requestUrl, {
    method: httpMethod,
    headers,
    body: httpMethod === "GET" || httpMethod === "HEAD"
      ? undefined
      : JSON.stringify(body),
  });
  return { response, data: await parseResponse(response) };
};

const refreshAccessToken = async (baseUrl) => {
  if (!refreshRequest) {
    refreshRequest = (async () => {
      const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
      if (!refreshToken) return false;

      const { response, data } = await request(
        `${baseUrl}/user/tokens/refresh`,
        "POST",
        { refreshToken }
      );

      if (!response.ok || !data.success) {
        if (response.status === 400 || response.status === 401) {
          clearAuthTokens();
          window.dispatchEvent(new Event("showman:auth-expired"));
        }
        return false;
      }

      storeAuthTokens(data);
      return true;
    })();
  }

  try {
    return await refreshRequest;
  } finally {
    refreshRequest = null;
  }
};

export const goToURL = (url, newTab = true) => {
  if (newTab) {
    window.open(url, "_blank")
  } else {
    window.open(url, "_self")
  }
}

export const sendRequest = async (endpoint = '', method = 'GET', body, test = true) => {
  const baseUrl = test ? test_url : url;
  const httpMethod = method.toUpperCase();
  const isReadRequest = httpMethod === 'GET' || httpMethod === 'HEAD';
  const requestUrl = buildRequestUrl(baseUrl, endpoint, body, isReadRequest);
  const route = `${httpMethod} ${new URL(requestUrl).pathname.toLowerCase()}`;
  const isPublicRoute = publicAuthRoutes.has(route);
  const accessToken = isPublicRoute
    ? null
    : localStorage.getItem(ACCESS_TOKEN_KEY);

  let result = await request(requestUrl, httpMethod, body, accessToken);
  if (result.response.status !== 401 || isPublicRoute) {
    return result.data;
  }

  let refreshed;
  try {
    refreshed = await refreshAccessToken(baseUrl);
  } catch {
    return result.data;
  }
  if (!refreshed) {
    if (!localStorage.getItem(REFRESH_TOKEN_KEY)) {
      clearAuthTokens();
      window.dispatchEvent(new Event("showman:auth-expired"));
    }
    return result.data;
  }

  result = await request(
    requestUrl,
    httpMethod,
    body,
    localStorage.getItem(ACCESS_TOKEN_KEY)
  );
  if (result.response.status === 401) {
    clearAuthTokens();
    window.dispatchEvent(new Event("showman:auth-expired"));
  }
  return result.data;
}