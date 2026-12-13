import * as NodeEvents from "node:events";
import { assert, it } from "@effect/vitest";
import { DesktopWebAppSignInStatusSchema } from "@t3tools/contracts";
import {
  isGoogleAuthorization,
  slackAuthorization,
} from "@t3tools/shared/panther/providerAuthorization";
import type { BrowserWindowConstructorOptions, Session } from "electron";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as BrowserImport from "../preview/BrowserImport/BrowserImport.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import { onePasswordMenuItems } from "./OnePassword.ts";
import {
  cancelSlackConnect,
  connectSlack,
  getWebAppSignInStatus,
  importWebAppCookies,
  signOutWebApp,
} from "./WebAppAuth.ts";

const { createWindow, fromId, getAllWebContents, accessibility, openExternal } = vi.hoisted(() => ({
  createWindow: vi.fn<(options: BrowserWindowConstructorOptions) => unknown>(),
  fromId: vi.fn(),
  getAllWebContents: vi.fn<() => unknown[]>(),
  accessibility: { features: [] as string[] },
  openExternal: vi.fn(async (_url: string) => {}),
}));
vi.mock("electron", () => ({
  app: {
    getAccessibilitySupportFeatures: () => accessibility.features,
    setAccessibilitySupportFeatures: (features: string[]) => {
      accessibility.features = features;
    },
  },
  shell: { openExternal },
  BrowserWindow: function (options: BrowserWindowConstructorOptions) {
    return createWindow(options);
  },
  webContents: { fromId, getAllWebContents },
}));

it("offers temporary native field access only in a focused HTTPS frame and hands off only its origin", () => {
  vi.useFakeTimers();
  vi.stubGlobal("process", Object.create(process, { getSystemVersion: { value: () => "26.0" } }));
  const window = { isFocused: () => true, isDestroyed: () => false };
  const frame = {
    origin: "https://login.example.test",
    url: "https://login.example.test/secret?state=private",
    detached: false,
    isDestroyed: () => false,
  };
  const contents = Object.assign(new NodeEvents.EventEmitter(), window, {
    mainFrame: frame,
    focusedFrame: frame,
  });
  const menu = () =>
    onePasswordMenuItems(
      window as Electron.BrowserWindow,
      contents as unknown as Electron.WebContents,
      { frame, isEditable: true, menuSourceType: "mouse" } as Electron.ContextMenuParams,
    );
  const click = (item: Electron.MenuItemConstructorOptions) =>
    item.click?.({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent);
  try {
    accessibility.features = ["html"];
    const items = menu();
    const enable = items.find((item) => item.label?.startsWith("Enable accessibility"))!;
    const browser = items.find((item) => item.label?.includes("default browser"))!;
    contents.mainFrame = { ...frame, origin: "https://other.example.test" };
    assert.isEmpty(menu());
    click(enable);
    click(browser);
    assert.deepStrictEqual(accessibility.features, ["html"]);
    assert.isEmpty(openExternal.mock.calls);
    contents.mainFrame = frame;
    click(browser);
    assert.deepStrictEqual(openExternal.mock.calls, [["https://login.example.test/"]]);
    click(enable);
    assert.deepStrictEqual(accessibility.features, ["html", "nativeAPIs", "webContents"]);
    contents.emit("did-navigate");
    assert.deepStrictEqual(accessibility.features, ["html"]);
    click(enable);
    vi.advanceTimersByTime(60_000);
    assert.deepStrictEqual(accessibility.features, ["html"]);
    click(enable);
    accessibility.features = ["nativeAPIs", "webContents", "screenReader"];
    contents.emit("destroyed");
    assert.include(accessibility.features, "screenReader");
  } finally {
    contents.emit("destroyed");
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

function profile(name: "d" | "SID") {
  const session = {
    cookies: {
      get: vi.fn(async () => [{ name, value: `private-${name}` }]),
    },
    closeAllConnections: vi.fn(async () => {}),
    clearAuthCache: vi.fn(async () => {}),
  };
  const view = (type: "window" | "webview") => ({
    session,
    isDestroyed: () => false,
    getType: () => type,
    getURL: vi.fn(() => "about:blank"),
    close: vi.fn(),
  });
  return { session, window: view("window"), webview: view("webview") };
}

function desktop() {
  const google = profile("SID");
  const slack = profile("d");
  const unrelated = profile("SID");
  const apps = { google, slack };
  const profiles = new Map([
    ["panther-slack", slack],
    ["panther-meetings", google],
  ]);
  getAllWebContents.mockReturnValue(
    [google, slack, unrelated].flatMap(({ window, webview }) => [window, webview]),
  );
  const clearCookies = vi.fn((partitions?: readonly string[]) =>
    Effect.sync(() => {
      for (const [scope, profile] of profiles) {
        if (partitions?.includes(`persist:${scope}`)) {
          profile.session.cookies.get.mockResolvedValue([]);
        }
      }
    }),
  );
  const clearCache = vi.fn((_partitions?: readonly string[]) => Effect.void);
  const manager: Partial<PreviewManager.PreviewManager["Service"]> = {
    getBrowserSession: (scope, persistent) => {
      assert.strictEqual(persistent, true);
      return Effect.succeed(profiles.get(scope!)!.session as unknown as Session);
    },
    getBrowserPartition: (scope, persistent) => {
      assert.strictEqual(persistent, true);
      return Effect.succeed(`persist:${scope}`);
    },
    clearCookies,
    clearCache,
  };
  const provide = Effect.provideService(
    PreviewManager.PreviewManager,
    manager as PreviewManager.PreviewManager["Service"],
  );
  return {
    apps,
    profiles,
    provide,
    unrelated,
    clearCookies,
    clearCache,
    status: getWebAppSignInStatus
      .handler(undefined)
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(DesktopWebAppSignInStatusSchema)), provide),
    clear: (input: unknown) => signOutWebApp.handler(input).pipe(provide),
  };
}

it.effect("rejects a stale saved login when the embedded app sends the user back to sign-in", () =>
  Effect.gen(function* () {
    const { apps, status, clear } = desktop();
    apps.slack.webview.getURL.mockReturnValue("https://titlecat.slack.com/signin");
    apps.google.webview.getURL.mockReturnValue("https://accounts.google.com/ServiceLogin");
    const challenged = yield* status;
    assert.isFalse(challenged.slack);
    assert.isFalse(challenged.google);
    apps.google.webview.getURL.mockReturnValue("https://calendar.google.com/calendar/u/0/r");
    assert.isTrue((yield* status).google);
    assert.isTrue(yield* clear({ app: "slack", loginId: challenged.loginIds.slack }));
  }),
);

it.effect("only dismisses a parked login prompt for the app whose login the import replaced", () =>
  Effect.gen(function* () {
    const { apps, provide } = desktop();
    apps.slack.webview.getURL.mockReturnValue("https://titlecat.slack.com/signin");
    apps.google.webview.getURL.mockReturnValue("https://accounts.google.com/ServiceLogin");
    const imported = yield* importWebAppCookies
      .handler({ sourceId: "chrome", sourceProfileDirectory: "Default", target: "both" })
      .pipe(
        provide,
        Effect.provideService(BrowserImport.BrowserImport, {
          listSources: Effect.succeed([]),
          importCookies: () => Effect.die("Unexpected generic profile import"),
          importCookiesToTargets: () =>
            Effect.sync(() => {
              apps.google.session.cookies.get.mockResolvedValue([{ name: "SID", value: "fresh" }]);
              return { imported: 2, skipped: 0, skippedDomains: [] };
            }),
        }),
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.Struct({ status: DesktopWebAppSignInStatusSchema })),
        ),
      );
    assert.isTrue(imported.status.google);
    assert.isFalse(imported.status.slack);
  }),
);

it.effect.each(["google", "slack"] as const)(
  "forgets only the confirmed %s partition and closes its guest and call windows",
  (app) =>
    Effect.gen(function* () {
      const { apps, unrelated, status, clear, clearCookies, clearCache } = desktop();
      const before = yield* status;
      assert.isFalse(JSON.stringify(before).includes("private-"));
      assert.isTrue(yield* clear({ app, loginId: before.loginIds[app] }));
      const expected = app === "slack" ? "persist:panther-slack" : "persist:panther-meetings";
      assert.deepStrictEqual(clearCookies.mock.calls, [[[expected]]]);
      assert.deepStrictEqual(clearCache.mock.calls, [[[expected]]]);
      assert.strictEqual(apps[app].webview.close.mock.calls.length, 1);
      assert.strictEqual(apps[app].window.close.mock.calls.length, 1);
      assert.strictEqual(apps[app].session.clearAuthCache.mock.calls.length, 1);
      const other = app === "slack" ? "google" : "slack";
      for (const untouched of [unrelated, apps[other]]) {
        assert.strictEqual(untouched.window.close.mock.calls.length, 0);
        assert.strictEqual(untouched.webview.close.mock.calls.length, 0);
        assert.strictEqual(untouched.session.closeAllConnections.mock.calls.length, 0);
        assert.strictEqual(untouched.session.clearAuthCache.mock.calls.length, 0);
      }
      const after = yield* status;
      assert.isFalse(after[app]);
      assert.isNull(after.loginIds[app]);
      assert.isTrue(after[other]);
      assert.strictEqual(after.loginIds[other], before.loginIds[other]);
    }),
);

it.effect("rejects a stale confirmation, an ID from another app and an arbitrary partition", () =>
  Effect.gen(function* () {
    const { apps, status, clear, clearCookies, clearCache } = desktop();
    const before = yield* status;
    apps.google.session.cookies.get.mockResolvedValue([{ name: "SID", value: "next-account" }]);
    assert.isFalse(yield* clear({ app: "google", loginId: before.loginIds.google }));
    assert.isFalse(yield* clear({ app: "slack", loginId: before.loginIds.google }));
    assert.isTrue(
      yield* Effect.isFailure(clear({ app: "preview", loginId: before.loginIds.google })),
    );
    assert.strictEqual(clearCookies.mock.calls.length, 0);
    assert.strictEqual(clearCache.mock.calls.length, 0);
    assert.strictEqual(apps.google.webview.close.mock.calls.length, 0);
    assert.strictEqual(apps.slack.window.close.mock.calls.length, 0);
  }),
);

const callback = "https://app.titlecat.com/session-archive/plugin/connections/slack/callback";
const consent = `https://slack.com/oauth/v2/authorize?${new URLSearchParams({
  client_id: "123.456",
  redirect_uri: callback,
  state: "one-time-state",
  user_scope: "search:read,channels:read",
})}`;

it("accepts only Slack OAuth v2 with a single registered TitleCat callback", () => {
  assert.strictEqual(slackAuthorization(consent)?.url, consent);
  for (const invalid of [
    consent.replace("https:", "http:"),
    consent.replace("slack.com", "slack.com.example.org"),
    consent.replace("slack.com", "user@slack.com"),
    consent.replace("slack.com", "slack.com:8443"),
    consent.replace("/oauth/v2", "/oauth"),
    consent.replace("app.titlecat.com", "app.titlecat.com.example.org"),
    consent.replace("callback", "callback%2Fmore"),
    consent.replace("one-time-state", ""),
    `${consent}&redirect_uri=https://example.org`,
    `${consent}#ignored`,
  ]) {
    assert.isNull(slackAuthorization(invalid));
  }
});

it("keeps Google Workspace consent on the PKCE flow with one TitleCat email callback", () => {
  const google = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: "fixture",
    redirect_uri: "https://app.titlecat.com/titlecat-email/oauth/callback",
    response_type: "code",
    scope: "openid email",
    state: "one-time-state",
    nonce: "one-time-nonce",
    code_challenge_method: "S256",
    code_challenge: "a".repeat(43),
  })}`;
  assert.isTrue(isGoogleAuthorization(google));
  for (const invalid of [
    consent,
    google.replace("accounts.google.com", "accounts.google.com.example.org"),
    google.replace("titlecat-email", "another"),
    google.replace("S256", "plain"),
    google.replace("one-time-state", ""),
    `${google}&redirect_uri=https://example.org`,
    `${google}&state=second`,
  ]) {
    assert.isFalse(isGoogleAuthorization(invalid));
  }
});

const slackFlow = Effect.fn(function* (link: string) {
  const { apps, profiles, provide } = desktop();
  const owner = Object.assign(new NodeEvents.EventEmitter(), { isDestroyed: () => false });
  fromId.mockReturnValue(owner);
  const opened = yield* Deferred.make<void>();
  const contents = Object.assign(new NodeEvents.EventEmitter(), {
    setWindowOpenHandler: vi.fn<(handler: (details: { url: string }) => unknown) => void>(),
  });
  let closed = false;
  const loads: string[] = [];
  const window = Object.assign(new NodeEvents.EventEmitter(), {
    webContents: contents,
    isDestroyed: () => closed,
    destroy: () => {
      closed = true;
      window.emit("closed");
    },
    loadURL: async (url: string) => {
      loads.push(url);
      Deferred.doneUnsafe(opened, Effect.void);
    },
  });
  createWindow.mockReturnValueOnce(window);
  const path = yield* Path.Path;
  const result = yield* connectSlack.handler(link, { sender: { id: 1 } }).pipe(
    provide,
    Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
      path,
      platform: "linux",
      preloadPath: "/app/preload.cjs",
    } as DesktopEnvironment.DesktopEnvironment["Service"]),
    Effect.provideService(PreviewPasskeys.PreviewPasskeys, {
      bridgeEnabled: false,
      configure: Effect.void,
      installSessionHandlers: () => {},
      attachGuest: () => () => {},
    }),
    Effect.tapCause((cause) => Deferred.die(opened, cause)),
    Effect.forkChild,
  );
  yield* Deferred.await(opened);
  return { apps, profiles, owner, loads, window, contents, result };
});

it.effect(
  "uses one sandboxed Slack session and waits for close even after the callback loads",
  () =>
    Effect.gen(function* () {
      const link = `${consent}&team=T1`;
      const { apps, owner, loads, window, contents, result } = yield* slackFlow(link);
      const preferences = createWindow.mock.lastCall?.[0].webPreferences;
      assert.strictEqual<unknown>(preferences?.session, apps.slack.session);
      assert.isTrue(preferences?.sandbox);
      assert.isTrue(preferences?.contextIsolation);
      assert.isFalse(preferences?.nodeIntegration);
      const block = vi.fn();
      contents.emit("will-redirect", {
        isMainFrame: true,
        url: "https://example.org",
        preventDefault: block,
      });
      assert.strictEqual(block.mock.calls.length, 1);
      const popup = contents.setWindowOpenHandler.mock.lastCall![0];
      assert.deepStrictEqual(popup({ url: "https://example.org" }), { action: "deny" });
      contents.emit("did-navigate-in-page", {}, "https://app.slack.com/client/T1", false);
      contents.emit("did-navigate", {}, "https://app.slack.com/client/T2");
      contents.emit("did-navigate", {}, "https://titlecat.slack.com/ssb/redirect?team=T2");
      assert.deepStrictEqual(loads, ["https://titlecat.slack.com/"]);
      contents.emit("did-navigate", {}, "https://app.slack.com/client/T1");
      contents.emit("did-navigate-in-page", {}, "https://app.slack.com/client/T1/C2", true);
      for (const state of ["other", "one-time-state&state=other"]) {
        contents.emit("will-redirect", {
          isMainFrame: true,
          url: `${callback}?state=${state}`,
          preventDefault: block,
        });
      }
      assert.strictEqual(block.mock.calls.length, 3);
      for (const url of [
        `${callback}?state=one-time-state&code=fixture`,
        "https://app.titlecat.com/titlecat-email/slack/oauth/callback?state=one-time-state&code=fixture",
      ]) {
        contents.emit("will-redirect", { isMainFrame: true, url, preventDefault: block });
        contents.emit("did-navigate", {}, url);
      }
      assert.strictEqual(block.mock.calls.length, 3);
      assert.deepStrictEqual(loads, ["https://titlecat.slack.com/", link]);
      assert.isUndefined(result.pollUnsafe());
      assert.strictEqual(apps.slack.session.cookies.get.mock.calls.length, 0);
      apps.slack.session.cookies.get.mockResolvedValue([]);
      window.destroy();
      const status = yield* Fiber.join(result).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(DesktopWebAppSignInStatusSchema)),
      );
      assert.isFalse(status.slack);
      assert.isTrue(status.google);
      assert.isEmpty(owner.eventNames());
    }).pipe(Effect.provide(Path.layer)),
);

it.effect("abandons pending Slack approval on account change or renderer reload", () =>
  Effect.gen(function* () {
    const first = yield* slackFlow(consent);
    first.contents.emit("did-navigate", {}, "https://titlecat.slack.com/ssb/signin_redirect");
    assert.deepStrictEqual(first.loads, ["https://titlecat.slack.com/", consent]);
    yield* cancelSlackConnect.handler(undefined);
    assert.isTrue(first.window.isDestroyed());
    assert.isTrue(yield* Effect.isFailure(Fiber.join(first.result)));
    const second = yield* slackFlow(consent);
    second.owner.emit("did-navigate");
    assert.isTrue(second.window.isDestroyed());
    assert.isTrue(yield* Effect.isFailure(Fiber.join(second.result)));
    assert.deepStrictEqual(second.loads, ["https://titlecat.slack.com/"]);
    const third = yield* slackFlow(consent);
    const replacement = profile("d");
    third.profiles.set("panther-slack", replacement);
    third.window.destroy();
    assert.isTrue(yield* Effect.isFailure(Fiber.join(third.result)));
    assert.strictEqual(replacement.session.cookies.get.mock.calls.length, 0);
  }).pipe(Effect.provide(Path.layer)),
);
