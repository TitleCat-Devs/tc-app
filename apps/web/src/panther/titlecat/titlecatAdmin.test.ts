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
const savedAuth = {
  ...expiredAuth,
  sessionId: "employee-session",
  expiresAt: Number.MAX_SAFE_INTEGER,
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
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("TitleCat session", () => {
  it("keeps old Chrome grants scoped and uses the workspace APIs after consent", async () => {
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        location: new URL("chrome-extension://panther/index.html"),
        chrome: { runtime: { id: "panther" } },
      }),
    );
    const stored = Promise.withResolvers<{ id: string; records: boolean; workspace: boolean }>();
    const response = Promise.withResolvers<Response>();
    const requested = Promise.withResolvers<void>();
    const fetch = vi.fn((_url: URL, _init: RequestInit) => {
      requested.resolve();
      return response.promise;
    });
    vi.stubGlobal("fetch", fetch);
    vi.resetModules();
    const account = await import("../chrome-extension/chromeTitlecatAccount");
    const getChromeTitlecatSession = vi
      .spyOn(account, "getChromeTitlecatSession")
      .mockReturnValue(stored.promise);
    vi.spyOn(account, "getChromeTitlecatAccessToken").mockImplementation(
      async (id) => `${id}-token`,
    );
    const subscribeChromeTitlecatSession = vi
      .spyOn(account, "subscribeChromeTitlecatSession")
      .mockReturnValue(() => undefined);
    const auth = await import("./titlecatAdmin");
    const { titlecatSessionEpoch } = await import("./titlecatSession");
    expect(auth.titlecatSessionId()).toBeNull();
    stored.resolve({ id: "restored", records: true, workspace: false });
    await auth.titlecatAuthReady;
    expect(titlecatSessionEpoch()).toBe(0);
    expect(auth.titlecatSessionId()).toBe("restored");
    expect(auth.isTitlecatSignedIn()).toBe(false);

    await expect(auth.requestTitlecat("/api/crm/records/order/42")).rejects.toSatisfy(
      auth.isTitlecatSignInRequired,
    );
    await expect(auth.requestTitlecat("/api/item-sessions", { method: "PUT" })).rejects.toSatisfy(
      auth.isTitlecatSignInRequired,
    );
    const { signal } = new AbortController();
    await expect(auth.openTitlecatStream("/api/events", signal)).rejects.toSatisfy(
      auth.isTitlecatSignInRequired,
    );
    await expect(auth.openTitlecatStream("/api/sessions/read-live", signal, {})).rejects.toSatisfy(
      auth.isTitlecatSignInRequired,
    );
    expect(fetch).not.toHaveBeenCalled();

    fetch.mockResolvedValueOnce(Response.json({ ok: true }));
    await expect(
      auth.requestTitlecat("/api/panther-records/links", { method: "PUT" }),
    ).resolves.toEqual({
      ok: true,
    });

    const lookup = auth.requestTitlecat("/api/panther-records/order/42");
    await requested.promise;
    expect(fetch).toHaveBeenCalledWith(
      expect.objectContaining({ pathname: "/titlecat-admin/api/panther-records/order/42" }),
      expect.objectContaining({
        credentials: "omit",
        headers: { Authorization: "Bearer restored-token" },
      }),
    );
    getChromeTitlecatSession.mockResolvedValue({ id: "workspace", records: true, workspace: true });
    response.resolve(Response.json({ record: { id: "42" } }));
    await expect(lookup).rejects.toSatisfy(auth.isTitlecatSignInRequired);

    const notified = Promise.withResolvers<void>();
    const unsubscribe = auth.subscribeTitlecatAuth(() => notified.resolve());
    subscribeChromeTitlecatSession.mock.calls[0]?.[0]();
    await notified.promise;
    unsubscribe();
    expect(auth.titlecatSessionId()).toBe("workspace");
    expect(titlecatSessionEpoch()).toBe(1);
    expect(auth.isTitlecatSignedIn()).toBe(true);

    fetch.mockResolvedValueOnce(Response.json({ employee: "teammate@example.test" }));
    await expect(auth.requestTitlecat("/api/identity")).resolves.toEqual({
      employee: "teammate@example.test",
    });
    const shared = { id: "thread:" + "a".repeat(32), op: "stream", target: "" };
    fetch.mockResolvedValueOnce(new Response("shared transcript"));
    const stream = await auth.openTitlecatStream("/api/sessions/read-live", signal, shared);
    expect(await stream.text()).toBe("shared transcript");
    expect(fetch).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/titlecat-admin\/api\/sessions\/read-live$/),
      expect.objectContaining({
        body: JSON.stringify(shared),
        credentials: "omit",
        headers: expect.objectContaining({ Authorization: "Bearer workspace-token" }),
        method: "POST",
      }),
    );
  });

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

  it("renews a saved session once when parallel reads reject its access token after reload", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(savedAuth));
    const fetch = vi.fn(async (url: string | URL, init: RequestInit) => {
      if (String(url).endsWith("/token")) {
        expect(new URLSearchParams(String(init.body)).get("refresh_token")).toBe("refresh-1");
        return Response.json({
          access_token: "renewed",
          refresh_token: "refresh-2",
          expires_in: 3600,
        });
      }
      const bearer = new Headers(init.headers).get("Authorization");
      return Response.json({ bearer }, { status: bearer === "Bearer renewed" ? 200 : 401 });
    });
    vi.stubGlobal("fetch", fetch);
    const { requestTitlecat, titlecatSessionId } = await load();
    expect(titlecatSessionId()).toBe(savedAuth.sessionId);

    const reads = await Promise.all([
      requestTitlecat("/api/connections"),
      requestTitlecat("/api/people"),
    ]);
    expect(reads).toEqual([{ bearer: "Bearer renewed" }, { bearer: "Bearer renewed" }]);

    const reloaded = await load();
    expect(reloaded.titlecatSessionId()).toBe(savedAuth.sessionId);
    await expect(reloaded.requestTitlecat("/api/connections")).resolves.toEqual(reads[0]);
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith("/token"))).toHaveLength(1);
    expect(storedAuth()).toMatchObject({
      sessionId: savedAuth.sessionId,
      refreshToken: "refresh-2",
    });
  });

  it.each([
    { method: "GET", attempts: 2 },
    { method: "POST", attempts: 1 },
  ] as const)(
    "keeps the session when a $method request returns 401",
    async ({ method, attempts }) => {
      local.setItem(STORAGE_KEY, JSON.stringify(savedAuth));
      const fetch = vi.fn(async (url: string | URL) =>
        String(url).endsWith("/token")
          ? Response.json({ access_token: "renewed", refresh_token: "refresh-2", expires_in: 3600 })
          : Response.json({ error: "Request rejected" }, { status: 401 }),
      );
      vi.stubGlobal("fetch", fetch);
      const { requestTitlecat, titlecatErrorStatus, isTitlecatSignInRequired, titlecatSessionId } =
        await load();

      const error = await requestTitlecat("/api/action", { method }).catch(
        (cause: unknown) => cause,
      );

      expect(titlecatErrorStatus(error)).toBe(401);
      expect(isTitlecatSignInRequired(error)).toBe(false);
      expect(titlecatSessionId()).toBe(savedAuth.sessionId);
      expect(storedAuth()).toMatchObject({ accessToken: "renewed", refreshToken: "refresh-2" });
      expect(fetch.mock.calls.filter(([url]) => String(url).endsWith("/api/action"))).toHaveLength(
        attempts,
      );
    },
  );

  it("never revives a signed-out employee on a late token response", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(expiredAuth));
    const requested = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<Response>();
    const fetch = vi.fn((url: string, _init: RequestInit) => {
      if (url.endsWith("/revoke")) return Promise.resolve(Response.json({}));
      requested.resolve();
      return gate.promise;
    });
    vi.stubGlobal("fetch", fetch);
    const { requestTitlecat, signOutOfTitlecat, isTitlecatSignInRequired, isTitlecatSignedIn } =
      await load();
    const read = requestTitlecat("/api/a").catch((error: unknown) => error);
    await requested.promise;
    await signOutOfTitlecat();
    gate.resolve(Response.json({ access_token: "late", refresh_token: "replacement" }));
    expect(isTitlecatSignInRequired(await read)).toBe(true);
    expect(isTitlecatSignedIn()).toBe(false);
    const revocations = fetch.mock.calls.filter(([url]) => url.endsWith("/revoke"));
    expect(revocations.map(([, init]) => String(init.body))).toEqual([
      "client_id=client&token=refresh-1",
      "client_id=client&token=replacement",
    ]);
    expect(fetch).toHaveBeenCalledTimes(3);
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

  it("retries rejected Gmail labels at both limits without retrying sends or uncertain edits", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(signedIn));
    await load();
    const { workspaceRequest } = await import("./workspaceApi");
    vi.useFakeTimers();
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(
        Response.json({ code: "rate_limited" }, { status: 429, headers: { "Retry-After": "8" } }),
      )
      .mockResolvedValueOnce(
        Response.json({ code: "provider_error", providerStatus: 429 }, { status: 502 }),
      )
      .mockResolvedValueOnce(Response.json({ id: "aa" }))
      .mockRejectedValueOnce(new TypeError("disconnected"))
      .mockResolvedValueOnce(Response.json({ code: "rate_limited" }, { status: 429 }));
    vi.stubGlobal("fetch", fetch);
    const edit = {
      service: "gmail",
      method: "POST",
      path: "/gmail/v1/users/me/threads/aa/modify",
      body: { removeLabelIds: ["UNREAD"] },
    } as const;
    const pending = workspaceRequest(edit);
    await vi.advanceTimersByTimeAsync(7_999);
    expect(fetch).toHaveBeenCalledOnce();
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual({ id: "aa" });
    await expect(workspaceRequest(edit)).rejects.toThrow("disconnected");
    await expect(
      workspaceRequest({ ...edit, path: "/gmail/v1/users/me/drafts/send" }),
    ).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it("distinguishes Gmail quota 403s from a denied grant and stops speculative work on throttles", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(signedIn));
    await load();
    const { workspaceRequest } = await import("./workspaceApi");
    const { canPrefetchMail, mailUsageSnapshot } = await import("../mail/mailUsage");
    vi.useFakeTimers();
    const failure = (providerReason: string) =>
      Response.json(
        {
          code: "provider_error",
          providerStatus: 403,
          providerReason,
          retryAfterSeconds: 4,
        },
        { status: 502 },
      );
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(failure("userRateLimitExceeded"))
      .mockResolvedValueOnce(failure("rateLimitExceeded"))
      .mockResolvedValueOnce(Response.json({ id: "thread" }))
      .mockResolvedValueOnce(failure("insufficientPermissions"))
      .mockResolvedValueOnce(failure("rateLimitExceeded"));
    vi.stubGlobal("fetch", fetch);
    const request = {
      service: "gmail",
      method: "POST",
      path: "/gmail/v1/users/me/threads/sensitive-value/modify",
      body: { removeLabelIds: ["UNREAD"] },
    } as const;
    const pending = workspaceRequest(request);
    await vi.advanceTimersByTimeAsync(3999);
    expect(fetch).toHaveBeenCalledOnce();
    expect(canPrefetchMail()).toBe(false);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual({ id: "thread" });
    await expect(workspaceRequest(request)).rejects.toMatchObject({
      cause: { providerReason: "insufficientPermissions" },
    });
    await expect(
      workspaceRequest({ ...request, path: "/gmail/v1/users/me/drafts/send" }),
    ).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(mailUsageSnapshot()).toMatchObject([
      { operation: "threads.modify", attempts: 4, estimatedUnits: 40, throttles: 2 },
      { operation: "drafts.send", attempts: 1, estimatedUnits: 100, throttles: 1 },
    ]);
    expect(JSON.stringify(mailUsageSnapshot())).not.toContain("sensitive-value");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(canPrefetchMail()).toBe(true);
  });

  it("reserves foreground slots for clicks and writes when background work is queued", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(signedIn));
    const { requestTitlecat } = await load();
    const occupied = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const paths: string[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      paths.push(url.pathname);
      if (paths.length === 4) occupied.resolve();
      if (url.pathname.endsWith("/background")) await gate.promise;
      return Response.json({ ok: true });
    });
    const background = Array.from({ length: 10 }, () =>
      requestTitlecat("/api/background", { priority: "background" }),
    );
    await occupied.promise;
    await Promise.all(
      ["click", "write"].map((kind) =>
        requestTitlecat("/api/" + kind, { priority: "interactive" }),
      ),
    );
    expect(paths.map((path) => path.split("/").at(-1))).toEqual([
      "background",
      "background",
      "background",
      "background",
      "click",
      "write",
    ]);
    gate.resolve();
    await Promise.all(background);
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
    expect(failure).toMatchObject({
      message: "TitleCat has received too many requests. Wait a moment.",
    });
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

  it("keeps the saved grant when a startup refresh gets a non-OAuth 401", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(savedAuth));
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ code: "unauthorized" }, { status: 401 }))
      .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    const { isTitlecatSignedIn, requestTitlecat, titlecatErrorStatus } = await load();
    const error = await requestTitlecat("/api/connections").catch((cause: unknown) => cause);

    expect(titlecatErrorStatus(error)).toBe(503);
    expect(isTitlecatSignedIn()).toBe(true);
    expect(storedAuth()).toEqual(savedAuth);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  async function desktopLogin() {
    const openExternal = vi.fn(async (_url: string) => true);
    Object.assign(window, {
      location: { origin: "panther://app" },
      desktopBridge: { openExternal },
    });
    const revoked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/register")) return Response.json({ client_id: "client" });
      const body = new URLSearchParams(String(init.body));
      if (url.endsWith("/revoke")) {
        revoked.push(body.get("token")!);
        return Response.json({});
      }
      return Response.json({ access_token: `access-${body.get("code")}` });
    });
    const auth = await load();
    const approvals: string[] = [];
    auth.subscribeTitlecatAuth((includeTools) => {
      if (includeTools) approvals.push(storedAuth().accessToken);
    });
    const callback = (code: string) => {
      const state = new URL(openExternal.mock.lastCall![0]).searchParams.get("state")!;
      return auth.completeTitlecatSignIn(new URLSearchParams({ state, code, agentTools: "true" }));
    };
    return { auth, approvals, callback, revoked, openExternal };
  }

  it("retires a failed desktop browser launch without clearing a newer login", async () => {
    const { auth, approvals, callback, openExternal } = await desktopLogin();
    openExternal.mockResolvedValueOnce(false);
    await expect(auth.startTitlecatSignIn("/setup", true)).rejects.toThrow("open your browser");
    expect(sessionStorage.getItem("panther:titlecat-auth-pending")).toBeNull();
    expect(local.getItem("panther:titlecat-auth-pending")).toBeNull();
    expect(local.getItem("panther:titlecat-agent-consent")).toBeNull();
    await expect(callback("failed")).rejects.toThrow("Start again");

    const launched = Promise.withResolvers<void>();
    const first = Promise.withResolvers<boolean>();
    openExternal.mockImplementationOnce(() => {
      launched.resolve();
      return first.promise;
    });
    const earlier = auth.startTitlecatSignIn("/mail", true);
    await launched.promise;
    await auth.startTitlecatSignIn("/setup", true);
    first.resolve(false);
    await expect(earlier).rejects.toThrow("open your browser");
    await expect(callback("newer")).resolves.toBe("/setup");
    expect(approvals).toEqual(["access-newer"]);
  });

  it("keeps agent approval local to one desktop login and revokes it on account switch", async () => {
    const { auth, approvals, callback, revoked } = await desktopLogin();
    await auth.startTitlecatSignIn("/mail", true);
    await Promise.all([callback("first"), callback("first")]);
    window.dispatchEvent(Object.assign(new Event("storage"), { key: STORAGE_KEY }));
    expect(approvals).toEqual(["access-first"]);
    await auth.startTitlecatSignIn("/mail", false);
    await callback("second");
    expect(storedAuth().accessToken).toBe("access-second");
    expect(revoked).toEqual(["access-first"]);
    await auth.signOutOfTitlecat();
    expect(approvals).toEqual(["access-first"]);
    expect(revoked).toEqual(["access-first", "access-second"]);
  });

  it.each(["registration", "exchange"])(
    "honors withdrawn agent consent during %s without cancelling workspace sign-in",
    async (phase) => {
      const { auth, approvals, callback } = await desktopLogin();
      const start = auth.startTitlecatSignIn("/mail", true);
      if (phase === "registration") auth.withdrawPendingAgentConsent();
      await start;
      const finish = callback("first");
      if (phase === "exchange") auth.withdrawPendingAgentConsent();
      expect(await finish).toBe("/mail");
      expect(storedAuth().accessToken).toBe("access-first");
      expect(approvals).toEqual([]);

      await auth.startTitlecatSignIn("/mail", true);
      await callback("next");
      expect(approvals).toEqual(["access-next"]);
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

  it("keeps malformed document contents out of employee-facing errors", async () => {
    local.setItem(STORAGE_KEY, JSON.stringify(signedIn));
    vi.stubGlobal("fetch", async () => new Response("Confidential draft"));
    const { requestTitlecat } = await load();
    await expect(requestTitlecat("/api/crm")).rejects.toMatchObject({
      message: "Panther couldn’t read the response from TitleCat.",
      cause: { source: "/api/crm" },
    });
  });

  it("checks a response against its schema without dropping fields Panther doesn't model", async () => {
    const { decodeTitlecatResponse } = await load();
    const Label = Schema.Struct({ id: Schema.String, name: Schema.NullOr(Schema.String) });
    const label = { id: "l1", name: null, color: "#fff" };

    expect(decodeTitlecatResponse(Label, label, "CRM GET /labels")).toBe(label);
    expect(() => decodeTitlecatResponse(Label, { id: 1, name: null }, "CRM GET /labels")).toThrow(
      expect.objectContaining({
        message: "Panther couldn’t read the response from TitleCat.",
        cause: { source: "CRM GET /labels" },
      }),
    );
  });
});
