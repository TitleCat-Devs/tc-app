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

  it("never revives a signed-out employee on a late token response", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(expiredAuth));
    const requested = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<Response>();
    const fetch = vi.fn(() => {
      requested.resolve();
      return gate.promise;
    });
    vi.stubGlobal("fetch", fetch);
    const { requestTitlecat, signOutOfTitlecat, isTitlecatSignInRequired, isTitlecatSignedIn } =
      await load();
    const read = requestTitlecat("/api/a").catch((error: unknown) => error);
    await requested.promise;
    signOutOfTitlecat();
    gate.resolve(Response.json({ access_token: "late", refresh_token: "replacement" }));
    expect(isTitlecatSignInRequired(await read)).toBe(true);
    expect(isTitlecatSignedIn()).toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("drops queued writes and in-flight reads after an account switch", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify({ ...signedIn, sessionId: "old" }));
    const occupied = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const paths: string[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      paths.push(url.pathname);
      if (paths.length === 6) occupied.resolve();
      await gate.promise;
      return Response.json({ ok: true });
    });
    const { requestTitlecat, isTitlecatSignInRequired } = await load();
    const reads = Array.from({ length: 6 }, () => requestTitlecat("/api/a"));
    await occupied.promise;
    const queued = requestTitlecat("/api/write", { method: "POST" });
    local.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...signedIn, sessionId: "new", accessToken: "second" }),
    );
    gate.resolve();
    const results = await Promise.allSettled([...reads, queued]);
    expect(
      results.every(
        (result) => result.status === "rejected" && isTitlecatSignInRequired(result.reason),
      ),
    ).toBe(true);
    expect(paths).toHaveLength(6);
    expect(await requestTitlecat("/api/b")).toEqual({ ok: true });
    expect(paths.at(-1)).toMatch(/\/api\/b$/);
  });

  it("does not resubmit a rate-limited write", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(signedIn));
    const fetch = vi.fn(async () => Response.json({ code: "rate_limited" }, { status: 429 }));
    vi.stubGlobal("fetch", fetch);
    const { requestTitlecat, titlecatErrorStatus } = await load();
    const failure = await requestTitlecat("/api/support-mail/drafts/test/send", {
      method: "POST",
    }).catch((error: unknown) => error);
    expect(titlecatErrorStatus(failure)).toBe(429);
    expect(fetch).toHaveBeenCalledOnce();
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

  it.each([400, 408, 429, 502, 503])(
    "keeps the employee and drafts on a transient refresh failure (%i)",
    async (status) => {
      local.setItem(STORAGE_KEY, JSON.stringify(expiredAuth));
      vi.stubGlobal("fetch", async () =>
        Response.json({ error: "temporarily_unavailable" }, { status }),
      );
      const { accessToken, titlecatErrorStatus } = await load();
      const error = await accessToken().catch((cause: unknown) => cause);
      expect(titlecatErrorStatus(error)).toBe(status);
      expect(storedAuth()).toEqual(expiredAuth);
    },
  );

  it("only lets the latest sign-in across windows change the employee, even after sign-out", async () => {
    const first = sessionStorage;
    const second = createMemoryStorage();
    const callbacks: URLSearchParams[] = [];
    vi.stubGlobal("window", {
      location: { origin: "http://localhost:5733" },
      desktopBridge: {
        openExternal: (url: string) => {
          callbacks.push(
            new URLSearchParams({ state: new URL(url).searchParams.get("state")!, code: "code" }),
          );
        },
      },
    });
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/register")
        ? Response.json({ client_id: "client" })
        : Response.json({ access_token: "second" }),
    );
    vi.stubGlobal("fetch", fetch);
    const auth = await load();
    await auth.startTitlecatSignIn("/mail");
    vi.stubGlobal("sessionStorage", second);
    await auth.startTitlecatSignIn("/crm");
    const result = auth.completeTitlecatSignIn(callbacks[1]!);
    expect(auth.completeTitlecatSignIn(callbacks[1]!)).toBe(result);
    expect(await result).toBe("/crm");
    vi.stubGlobal("sessionStorage", first);
    await expect(auth.completeTitlecatSignIn(callbacks[0]!)).rejects.toThrow("Start again");
    expect(storedAuth().accessToken).toBe("second");
    vi.stubGlobal("sessionStorage", second);
    auth.signOutOfTitlecat();
    vi.stubGlobal("sessionStorage", first);
    await expect(auth.completeTitlecatSignIn(callbacks[0]!)).rejects.toThrow("Start again");
    expect(auth.isTitlecatSignedIn()).toBe(false);
    expect(fetch.mock.calls.filter(([url]) => url.endsWith("/token"))).toHaveLength(1);
  });

  it("discards a registration and an exchange superseded in another window", async () => {
    const registered = Promise.withResolvers<Response>();
    const exchanged = Promise.withResolvers<Response>();
    const requests: URLSearchParams[] = [];
    vi.stubGlobal("window", {
      location: { origin: "http://localhost:5733" },
      desktopBridge: {
        openExternal: (url: string) => {
          requests.push(
            new URLSearchParams({ state: new URL(url).searchParams.get("state")!, code: "code" }),
          );
        },
      },
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockReturnValueOnce(registered.promise)
        .mockResolvedValueOnce(Response.json({ client_id: "second" }))
        .mockReturnValueOnce(exchanged.promise),
    );
    const auth = await load();
    const old = auth.startTitlecatSignIn();
    await auth.startTitlecatSignIn();
    registered.resolve(Response.json({ client_id: "old" }));
    await expect(old).rejects.toThrow("Sign in");
    expect(requests).toHaveLength(1);
    const response = auth.completeTitlecatSignIn(requests[0]!);
    vi.stubGlobal("sessionStorage", createMemoryStorage());
    auth.signOutOfTitlecat();
    exchanged.resolve(Response.json({ access_token: "stale" }));
    await expect(response).rejects.toThrow("Sign in");
    expect(auth.isTitlecatSignedIn()).toBe(false);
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

  it("reads the error code the server sends, never guessing from text", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(signedIn));
    const responses: Record<string, readonly [number, unknown]> = {
      "/api/workspace": [409, { error: "Connect Google first.", code: "not_connected" }],
      "/api/crm": [409, { error: "Version mismatch, missing_scope" }],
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
