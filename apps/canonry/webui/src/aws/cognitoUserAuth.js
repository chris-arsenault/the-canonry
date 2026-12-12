// Sign-in on the Ahara pool's managed login pages (authorization code with
// PKCE), so one Ahara session covers Canonry and the other Ahara apps. The ID
// token goes to the identity pool for S3 credentials; the refresh token keeps
// the session across reloads.

export const DEFAULT_COGNITO_DOMAIN = "auth.services.ahara.io";

const PENDING_KEY = "canonry.aws.signIn";

function signInOrigin(config) {
  const domain = (config?.cognitoDomain || DEFAULT_COGNITO_DOMAIN).trim();
  return `https://${domain.replace(/^https?:\/\//, "").replace(/\/$/, "")}`;
}

function clientId(config) {
  const id = config?.cognitoClientId?.trim();
  if (!id) throw new Error("Enter the App Client ID first.");
  return id;
}

function redirectUri() {
  return `${window.location.origin}${window.location.pathname}`;
}

function base64Url(bytes) {
  let text = "";
  bytes.forEach((byte) => {
    text += String.fromCharCode(byte);
  });
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}

function randomToken(length) {
  return base64Url(crypto.getRandomValues(new Uint8Array(length)));
}

async function challengeFor(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

function jwtPayload(token) {
  const part = token?.split(".")[1] || "";
  try {
    return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return {};
  }
}

export function usernameFromTokens(tokens) {
  return tokens?.idToken ? jwtPayload(tokens.idToken)["cognito:username"] || "" : "";
}

function tokensFromResponse(body, previousRefreshToken) {
  if (!body?.id_token) throw new Error("Sign-in returned no ID token.");
  const expiresAt = (jwtPayload(body.id_token).exp || 0) * 1000 || null;
  return {
    idToken: body.id_token,
    accessToken: body.access_token || null,
    refreshToken: body.refresh_token || previousRefreshToken || null,
    tokenType: "Bearer",
    expiresAt,
  };
}

async function postTokenForm(config, form) {
  const response = await fetch(`${signInOrigin(config)}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  if (!response.ok) throw new Error(`Sign-in failed (${response.status}). Sign in again.`);
  return response.json();
}

export async function beginSignIn(config) {
  const verifier = randomToken(32);
  const state = randomToken(16);
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ verifier, state, hash: window.location.hash }));
  const url = new URL(`${signInOrigin(config)}/oauth2/authorize`);
  url.search = new URLSearchParams({
    client_id: clientId(config),
    response_type: "code",
    scope: "openid email profile",
    redirect_uri: redirectUri(),
    state,
    code_challenge: await challengeFor(verifier),
    code_challenge_method: "S256",
  }).toString();
  window.location.assign(url.toString());
}

function takePending() {
  const saved = sessionStorage.getItem(PENDING_KEY);
  sessionStorage.removeItem(PENDING_KEY);
  try {
    return saved ? JSON.parse(saved) : null;
  } catch {
    return null;
  }
}

/** Finishes a sign-in redirect; returns tokens, or null on an ordinary load. */
export async function completeSignInIfCallback(config) {
  const params = new URLSearchParams(window.location.search);
  if (!params.has("state") || !(params.has("code") || params.has("error"))) return null;
  const pending = takePending();
  history.replaceState(null, document.title, `${window.location.pathname}${pending?.hash || ""}`);
  const code = params.get("code");
  if (!pending || !code || params.get("state") !== pending.state) {
    throw new Error("This sign-in response does not match a sign-in started here. Sign in again.");
  }
  const body = await postTokenForm(config, {
    grant_type: "authorization_code",
    client_id: clientId(config),
    code,
    redirect_uri: redirectUri(),
    code_verifier: pending.verifier,
  });
  return tokensFromResponse(body, null);
}

export async function refreshTokens(config, tokens) {
  if (!tokens?.refreshToken) return null;
  const body = await postTokenForm(config, {
    grant_type: "refresh_token",
    client_id: clientId(config),
    refresh_token: tokens.refreshToken,
  });
  return tokensFromResponse(body, tokens.refreshToken);
}

/** Ends the Ahara session in this browser and returns here. */
export function signOutOfAhara(config) {
  const url = new URL(`${signInOrigin(config)}/logout`);
  url.search = new URLSearchParams({
    client_id: clientId(config),
    logout_uri: redirectUri(),
  }).toString();
  window.location.assign(url.toString());
}
