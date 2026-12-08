import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import * as Schema from "effect/Schema";

import { createMemoryStorage } from "../../lib/storage";

const STORAGE_KEY = "panther:titlecat-auth";
const signedIn = {
  clientId: "client",
  redirectUri: "http://localhost:5733/titlecat-callback",
  accessToken: "access",
};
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
  vi.useRealTimers();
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

describe("TitleCat requests", () => {
  it("retries a dropped read but never resends a write, which may already have reached Slack", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(signedIn));
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)).method);
        throw new TypeError("Failed to fetch");
      }),
    );
    vi.useFakeTimers();
    vi.resetModules();
    const { workspaceRequest } = await import("./workspaceApi");
    const send = (method: "GET" | "POST") =>
      workspaceRequest({ service: "slack", path: "chat.postMessage", method }).catch(
        (cause: unknown) => cause,
      );

    const results = Promise.all([send("POST"), send("GET")]);
    await vi.runAllTimersAsync();

    expect(await results).toEqual([expect.any(TypeError), expect.any(TypeError)]);
    expect(sent.filter((method) => method === "POST")).toHaveLength(1);
    expect(sent.filter((method) => method === "GET")).toHaveLength(3);
  });

  it("reads the error code, falling back to the status while the server rolls codes out", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(signedIn));
    const responses: Record<string, readonly [number, unknown]> = {
      "/api/workspace": [409, { error: "Connect Google first." }],
      "/api/crm": [409, { error: "Version mismatch." }],
      "/api/slack/sidebar": [409, { error: "Stale.", code: "conflict" }],
      "/api/connections": [
        403,
        { error: "missing_scope", code: "missing_scope", scope: "im:write" },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const [status, body] = responses[new URL(url).pathname.replace(/^.*(?=\/api\/)/, "")]!;
        return Response.json(body, { status });
      }),
    );
    const { requestTitlecat, titlecatErrorCode } = await load();
    const codeOf = (path: string) =>
      requestTitlecat(path).then(
        () => null,
        (error: unknown) => titlecatErrorCode(error),
      );

    expect(await codeOf("/api/workspace")).toBe("not_connected");
    expect(await codeOf("/api/crm")).toBe("conflict");
    expect(await codeOf("/api/slack/sidebar")).toBe("conflict");
    expect(await codeOf("/api/connections")).toBe("missing_scope");
  });

  it("checks a response against its schema without dropping fields Panther doesn't model", async () => {
    const { decodeTitlecatResponse } = await load();
    const Label = Schema.Struct({ id: Schema.String, name: Schema.NullOr(Schema.String) });
    const label = { id: "l1", name: null, color: "#fff" };

    expect(decodeTitlecatResponse(Label, label, "CRM GET /labels")).toBe(label);
    expect(() => decodeTitlecatResponse(Label, { id: 1, name: null }, "CRM GET /labels")).toThrow(
      /^CRM GET \/labels sent a response Panther can't read\./,
    );
  });
});
