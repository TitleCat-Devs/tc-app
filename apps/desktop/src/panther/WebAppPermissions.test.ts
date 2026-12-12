import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import type {
  MediaAccessPermissionRequest,
  MessageBoxOptions,
  Session,
  WebContents,
} from "electron";
import { vi } from "vite-plus/test";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import {
  isTrustedMeetMediaOrigin,
  isTrustedSlackMediaOrigin,
  prepareWebAppPermissions,
  registerScreenSharingView,
} from "./WebAppPermissions.ts";

const { getMediaAccessStatus, showMessageBox } = vi.hoisted(() => ({
  getMediaAccessStatus: vi.fn((_device: string) => "denied"),
  showMessageBox: vi.fn(async (_owner: unknown, _options: MessageBoxOptions) => ({ response: 1 })),
}));
vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: () => ({}) },
  dialog: { showMessageBox },
  systemPreferences: { getMediaAccessStatus },
}));

const slack = "https://app.slack.com";
const meet = "https://meet.google.com";

const setup = Effect.fn(function* (origin: typeof slack | typeof meet = slack, kernel = "24.0.0") {
  getMediaAccessStatus.mockReset();
  showMessageBox.mockReset();
  const session = {
    setPermissionRequestHandler: vi.fn<Session["setPermissionRequestHandler"]>(),
    setPermissionCheckHandler: vi.fn<Session["setPermissionCheckHandler"]>(),
    setDisplayMediaRequestHandler: vi.fn<Session["setDisplayMediaRequestHandler"]>(),
  };
  yield* prepareWebAppPermissions(
    session as unknown as Session,
    origin === slack ? isTrustedSlackMediaOrigin : isTrustedMeetMediaOrigin,
  ).pipe(
    Effect.provideService(HostProcess.KernelRelease, kernel),
    Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
      platform: "darwin",
    } as DesktopEnvironment.DesktopEnvironment["Service"]),
  );
  const view = {
    isDestroyed: () => false,
    isFocused: () => true,
    mainFrame: { origin: String(origin) },
  };
  const contents = view as unknown as WebContents;
  registerScreenSharingView(contents, origin);
  const handler = session.setPermissionRequestHandler.mock.lastCall![0]!;
  const request = (
    permission: "media" | "display-capture",
    details: Partial<MediaAccessPermissionRequest> = {},
    sender = contents,
  ) =>
    Effect.callback<boolean>((resume) => {
      handler(sender, permission, (allowed) => resume(Effect.succeed(allowed)), {
        requestingUrl: `${origin}/client/T1`,
        securityOrigin: `${origin}/`,
        isMainFrame: true,
        ...details,
      });
    });
  const check = session.setPermissionCheckHandler.mock.lastCall![0]!;
  return { session, request, check, view, contents };
});

it.effect(
  "lets Slack request the picker in Electron 44 even when camera and microphone are denied",
  () =>
    Effect.gen(function* () {
      const { request, session } = yield* setup();
      showMessageBox.mockResolvedValueOnce({ response: 0 });
      assert.isTrue(yield* request("media", { mediaTypes: [] }));
      assert.isEmpty(getMediaAccessStatus.mock.calls);
      const [fallback, options] = session.setDisplayMediaRequestHandler.mock.lastCall!;
      assert.isTrue(options?.useSystemPicker);
      const respond = vi.fn();
      fallback!(
        {
          frame: null,
          securityOrigin: slack,
          userGesture: true,
          videoRequested: true,
          audioRequested: true,
        },
        respond,
      );
      assert.deepStrictEqual(respond.mock.calls, [[null]]);

      assert.isFalse(yield* request("media", { mediaTypes: ["video"] }));
      assert.deepStrictEqual(getMediaAccessStatus.mock.calls, [["camera"]]);
    }),
);

it.effect(
  "requires fresh consent, defaults to cancel and drops stale answers after navigation",
  () =>
    Effect.gen(function* () {
      const { request, view } = yield* setup(meet);
      const share = request("display-capture", { mediaTypes: ["video", "audio"] });
      showMessageBox.mockResolvedValueOnce({ response: 0 });
      assert.isTrue(yield* share);
      assert.isFalse(yield* share);
      const options = showMessageBox.mock.lastCall![1];
      assert.strictEqual(options.defaultId, 1);
      assert.strictEqual(options.cancelId, 1);
      showMessageBox.mockImplementationOnce(async () => {
        view.mainFrame = { origin: "https://calendar.google.com" };
        return { response: 0 };
      });
      assert.isFalse(yield* share);
      assert.isEmpty(getMediaAccessStatus.mock.calls);
    }),
);

it.effect(
  "rejects sign-in windows, subframes, background views and other origins without prompting",
  () =>
    Effect.gen(function* () {
      const { contents, request, view, check } = yield* setup();
      const signIn = { ...contents } as WebContents;
      assert.isTrue(check(contents, "display-capture", slack, { isMainFrame: true }));
      assert.isFalse(check(signIn, "display-capture", slack, { isMainFrame: true }));
      assert.isFalse(yield* request("display-capture", {}, signIn));
      assert.isFalse(yield* request("media", { mediaTypes: [], isMainFrame: false }));
      assert.isFalse(
        yield* request("display-capture", { securityOrigin: "https://unrelated.test" }),
      );
      assert.isFalse(
        yield* request("display-capture", { requestingUrl: "https://unrelated.test" }),
      );
      view.isFocused = () => false;
      assert.isFalse(yield* request("media", { mediaTypes: [] }));
      view.isFocused = () => true;
      for (const origin of [
        "https://other.slack.com",
        "https://app.slack.com:8443",
        "http://app.slack.com",
      ]) {
        view.mainFrame.origin = origin;
        assert.isFalse(check(contents, "display-capture", origin, { isMainFrame: true }));
        assert.isFalse(
          yield* request("media", {
            mediaTypes: [],
            securityOrigin: origin,
            requestingUrl: origin,
          }),
        );
      }
      assert.isEmpty(showMessageBox.mock.calls);
      assert.isEmpty(getMediaAccessStatus.mock.calls);
    }),
);

it.effect("declines with guidance instead of offering screen access without a macOS picker", () =>
  Effect.gen(function* () {
    const { request } = yield* setup(slack, "23.6.0");
    showMessageBox.mockResolvedValueOnce({ response: 0 });
    assert.isFalse(yield* request("media", { mediaTypes: [] }));
    assert.strictEqual(showMessageBox.mock.lastCall![1].type, "info");
    assert.isEmpty(getMediaAccessStatus.mock.calls);
  }),
);
