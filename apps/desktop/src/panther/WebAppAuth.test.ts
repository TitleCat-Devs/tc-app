import { assert, it } from "@effect/vitest";
import { DesktopWebAppSignInStatusSchema } from "@t3tools/contracts";
import type { Session } from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";

import * as PreviewManager from "../preview/Manager.ts";
import { getWebAppSignInStatus, signOutWebApp } from "./WebAppAuth.ts";

const { getAllWebContents } = vi.hoisted(() => ({
  getAllWebContents: vi.fn<() => unknown[]>(),
}));
vi.mock("electron", () => ({ webContents: { getAllWebContents } }));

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
    unrelated,
    clearCookies,
    clearCache,
    status: getWebAppSignInStatus
      .handler(undefined)
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(DesktopWebAppSignInStatusSchema)), provide),
    clear: (input: unknown) => signOutWebApp.handler(input).pipe(provide),
  };
}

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
