import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CANONRY_APP_KEY,
  DEFAULT_COGNITO_CLIENT_ID,
  DEFAULT_COGNITO_DOMAIN,
  completeSignInIfCallback,
  refreshTokens,
  usernameFromTokens,
} from "./cognitoUserAuth";

function makeJwt(payload: Record<string, unknown>): string {
  const header = btoa(JSON.stringify({ alg: "RS256", typ: "JWT" }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
  const body = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(payload))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
  return `${header}.${body}.sig`;
}

describe("cognitoUserAuth", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    sessionStorage.clear();
    history.replaceState(null, "", "/");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("defaults to the shared ahara-auth-web client and domain", () => {
    expect(DEFAULT_COGNITO_DOMAIN).toBe("auth.services.ahara.io");
    expect(DEFAULT_COGNITO_CLIENT_ID).toBe("7706gb46cqen41i9ou13u67hag");
    expect(CANONRY_APP_KEY).toBe("canonry");
  });

  it("uses the profile name for social sign-in, including non-ASCII names", () => {
    const idToken = makeJwt({ name: " Zoë 林 ", "cognito:username": "Google_123456" });
    expect(usernameFromTokens({ idToken })).toBe("Zoë 林");
  });

  it("does not display provider IDs when the name is missing", () => {
    const idToken = makeJwt({ "cognito:username": "Google_123456", email: "zoe@example.org" });
    expect(usernameFromTokens({ idToken })).toBe("zoe@example.org");
    expect(usernameFromTokens(null)).toBe("");
  });

  it("completes PKCE callback when access token grants canonry for ahara-auth-web", async () => {
    sessionStorage.setItem(
      "canonry.aws.signIn",
      JSON.stringify({ verifier: "verifier-1", state: "state-1", hash: "#/world" }),
    );
    history.replaceState(null, "", "/?code=auth-code&state=state-1");

    const idToken = makeJwt({ "cognito:username": "chris", exp: 1_900_000_000 });
    const accessToken = makeJwt({
      token_use: "access",
      client_id: DEFAULT_COGNITO_CLIENT_ID,
      ahara_apps: ["account", "canonry"],
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          id_token: idToken,
          access_token: accessToken,
          refresh_token: "refresh-1",
        }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const tokens = (await completeSignInIfCallback({})) as {
      idToken: string;
      accessToken: string;
      refreshToken: string;
    };

    expect(tokens.idToken).toBe(idToken);
    expect(tokens.accessToken).toBe(accessToken);
    expect(tokens.refreshToken).toBe("refresh-1");
    expect(usernameFromTokens(tokens)).toBe("chris");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://auth.services.ahara.io/oauth2/token");
    expect(init.body).toContain(`client_id=${DEFAULT_COGNITO_CLIENT_ID}`);
  });

  it("rejects access tokens missing canonry in ahara_apps", async () => {
    const idToken = makeJwt({ "cognito:username": "other", exp: 1_900_000_000 });
    const accessToken = makeJwt({
      token_use: "access",
      client_id: DEFAULT_COGNITO_CLIENT_ID,
      ahara_apps: ["account", "pathiel"],
    });
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          id_token: idToken,
          access_token: accessToken,
        }),
    }) as unknown as typeof fetch;

    await expect(
      refreshTokens({}, { refreshToken: "refresh-1" }),
    ).rejects.toThrow("not authorized for Canonry");
  });

  it("rejects tokens with mismatched client_id", async () => {
    const idToken = makeJwt({ "cognito:username": "chris", exp: 1_900_000_000 });
    const accessToken = makeJwt({
      token_use: "access",
      client_id: "wrong-client-id",
      ahara_apps: ["canonry"],
    });
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          id_token: idToken,
          access_token: accessToken,
        }),
    }) as unknown as typeof fetch;

    await expect(
      refreshTokens({}, { refreshToken: "refresh-1" }),
    ).rejects.toThrow("not issued for the configured Cognito client");
  });
});
