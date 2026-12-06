import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createMemoryStorage } from "../../lib/storage";

const STORAGE_KEY = "panther:titlecat-auth";
const expiredAuth = {
  clientId: "client",
  redirectUri: "http://localhost:5733/titlecat-callback",
  accessToken: "old-access",
  refreshToken: "refresh-1",
  expiresAt: 0,
};

let local: ReturnType<typeof createMemoryStorage>;

async function load() {
  vi.resetModules();
  return import("./titlecatAdmin");
}

function storedAuth() {
  return JSON.parse(String(local.getItem(STORAGE_KEY)));
}

beforeEach(() => {
  local = createMemoryStorage();
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("sessionStorage", createMemoryStorage());
  vi.stubGlobal("window", new EventTarget());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("TitleCat session", () => {
  it("refreshes once for parallel requests, since the server rejects a reused refresh token", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(expiredAuth));
    const fetch = vi.fn(async (url: string | URL) =>
      String(url).endsWith("/token")
        ? Response.json({
            access_token: "new-access",
            refresh_token: "refresh-2",
            expires_in: 3600,
          })
        : Response.json({ ok: true }),
    );
    vi.stubGlobal("fetch", fetch);
    const { requestTitlecat } = await load();

    await Promise.all([requestTitlecat("/api/a"), requestTitlecat("/api/b")]);

    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith("/token"))).toHaveLength(1);
    expect(storedAuth()).toMatchObject({ accessToken: "new-access", refreshToken: "refresh-2" });
  });

  it("keeps the session when the refresh cannot reach the server", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(expiredAuth));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const { isTitlecatSignedIn, isTitlecatSignInRequired, requestTitlecat } = await load();

    const error = await requestTitlecat("/api/a").catch((cause: unknown) => cause);

    expect(isTitlecatSignInRequired(error)).toBe(false);
    expect(isTitlecatSignedIn()).toBe(true);
  });

  it("signs out on a rejected refresh but keeps the client registration", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(expiredAuth));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "invalid_grant" }, { status: 400 })),
    );
    const { isTitlecatSignedIn, isTitlecatSignInRequired, requestTitlecat, subscribeTitlecatAuth } =
      await load();
    const listener = vi.fn();
    subscribeTitlecatAuth(listener);

    const error = await requestTitlecat("/api/a").catch((cause: unknown) => cause);

    expect(isTitlecatSignInRequired(error)).toBe(true);
    expect(isTitlecatSignedIn()).toBe(false);
    expect(listener).toHaveBeenCalledOnce();
    expect(storedAuth()).toEqual({ clientId: "client", redirectUri: expiredAuth.redirectUri });
  });

  it("ignores a callback this app did not start, without showing its error text", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(expiredAuth));
    const { completeTitlecatSignIn } = await load();

    await expect(
      completeTitlecatSignIn(
        new URLSearchParams({ state: "forged", error_description: "Call this number" }),
      ),
    ).rejects.toThrow("TitleCat sign-in did not complete. Start again from Panther.");
  });
});
