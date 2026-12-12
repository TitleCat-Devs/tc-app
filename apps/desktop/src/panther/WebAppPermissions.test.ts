import * as NodeEvents from "node:events";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import type {
  DisplayMediaRequestHandlerHandlerRequest,
  MediaAccessPermissionRequest,
  MessageBoxOptions,
  Session,
  Streams,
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

type MenuEntry = { label?: string; click?: () => void };
type Owner = { webContents: WebContents; isDestroyed: () => boolean };

const {
  getFocusedWindow,
  getMediaAccessStatus,
  getSources,
  openExternal,
  showMenu,
  showMessageBox,
} = vi.hoisted(() => ({
  getFocusedWindow: vi.fn((): Owner | null => null),
  getMediaAccessStatus: vi.fn((_device: string) => "denied"),
  getSources: vi.fn(async () => [
    { id: "screen:1:0", name: "Screen 1" },
    { id: "window:2:0", name: "Draft" },
  ]),
  openExternal: vi.fn(async (_url: string) => undefined),
  showMenu: vi.fn((_items: MenuEntry[]) => {}),
  showMessageBox: vi.fn(
    async (
      _owner: unknown,
      _options: MessageBoxOptions,
    ): Promise<{ response: number; checkboxChecked?: boolean }> => ({ response: 1 }),
  ),
}));
vi.mock("electron", () => ({
  BrowserWindow: {
    fromWebContents: (webContents: WebContents) =>
      Object.assign(new NodeEvents.EventEmitter(), { webContents, isDestroyed: () => false }),
    getFocusedWindow,
  },
  desktopCapturer: { getSources },
  dialog: { showMessageBox },
  Menu: {
    buildFromTemplate: (entries: MenuEntry[]) => ({
      popup: ({ callback }: { callback: () => void }) => {
        showMenu(entries);
        callback();
      },
    }),
  },
  shell: { openExternal },
  systemPreferences: { getMediaAccessStatus },
}));

const slack = "https://app.slack.com";
const meet = "https://meet.google.com";

const setup = Effect.fn(function* (
  origin: typeof slack | typeof meet = slack,
  kernel = "24.0.0",
  platform: NodeJS.Platform = "darwin",
) {
  getFocusedWindow.mockReset();
  getSources.mockReset();
  showMenu.mockReset();
  openExternal.mockReset();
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
      platform,
    } as DesktopEnvironment.DesktopEnvironment["Service"]),
  );
  const view = {
    isDestroyed: () => false,
    isFocused: () => true,
    session,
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

  // Electron 44 calls the display handler inside the permission response.
  const share = (overrides: Partial<DisplayMediaRequestHandlerHandlerRequest> = {}) =>
    Effect.callback<Streams | null>((resume) => {
      const finish = (streams: Streams | null) => resume(Effect.succeed(streams));
      handler(
        contents,
        "media",
        (allowed) => {
          if (!allowed) return finish(null);
          const display = session.setDisplayMediaRequestHandler.mock.lastCall![0]!;
          display(
            {
              frame: contents.mainFrame,
              securityOrigin: origin,
              userGesture: true,
              videoRequested: true,
              audioRequested: true,
              ...overrides,
            },
            finish,
          );
        },
        { requestingUrl: origin, securityOrigin: origin, mediaTypes: [], isMainFrame: true },
      );
    });
  return { session, request, check, view, contents, share };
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
      assert.isFalse(yield* request("media", { mediaTypes: ["video"] }));
      assert.lengthOf(showMessageBox.mock.calls, 2);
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

it.effect(
  "accepts a registered Slack pop-out with an inherited origin, including calls on its opener",
  () =>
    Effect.gen(function* () {
      const { request, view, check } = yield* setup();
      const child = {
        ...view,
        mainFrame: { origin: slack, url: "about:blank" },
        opener: view.mainFrame,
      };
      const popup = child as unknown as WebContents;
      const owner = { webContents: popup, isDestroyed: () => false };
      const details = { mediaTypes: [], requestingUrl: "about:blank", securityOrigin: slack };
      view.isFocused = () => false;
      getFocusedWindow.mockReturnValue(owner);
      assert.isFalse(yield* request("media", details, popup));
      assert.isFalse(yield* request("media", { mediaTypes: [] }));
      registerScreenSharingView(popup, slack);
      assert.isTrue(check(popup, "display-capture", slack, { ...details, isMainFrame: true }));
      showMessageBox.mockResolvedValue({ response: 0 });
      assert.isTrue(yield* request("media", details, popup));
      assert.isTrue(yield* request("media", { mediaTypes: [] }));
      assert.strictEqual(showMessageBox.mock.lastCall![0], owner);

      child.opener = { origin: slack };
      assert.isFalse(yield* request("media", { mediaTypes: [] }));
      child.opener = { origin: "https://unrelated.test" };
      assert.isFalse(yield* request("media", details, popup));
      child.opener = view.mainFrame;
      showMessageBox.mockImplementationOnce(async () => {
        child.mainFrame = { origin: slack, url: "about:blank" };
        return { response: 0 };
      });
      assert.isFalse(yield* request("media", { mediaTypes: [] }));
      assert.lengthOf(showMessageBox.mock.calls, 3);
    }),
);

it.effect("requires both approval and an explicit Slack source on Windows", () =>
  Effect.gen(function* () {
    const { session, share, view } = yield* setup(slack, "10.0.0", "win32");
    assert.isFalse(session.setDisplayMediaRequestHandler.mock.lastCall![1]?.useSystemPicker);
    // Electron reports screen access as granted on Windows. The app must still ask each time.
    getMediaAccessStatus.mockReturnValue("granted");
    assert.isNull(yield* share());
    assert.isEmpty(getSources.mock.calls);
    showMessageBox.mockResolvedValue({ response: 0 });
    assert.isNull(yield* share({ securityOrigin: "https://other.slack.com" }));
    assert.isEmpty(getSources.mock.calls);
    showMenu.mockImplementationOnce((items) =>
      items.find((item) => item.label?.includes("Draft"))?.click?.(),
    );
    assert.deepStrictEqual(yield* share(), { video: { id: "window:2:0", name: "Draft" } });
    assert.isNull(yield* share());
    showMenu.mockImplementationOnce((items) => {
      view.mainFrame = { origin: slack };
      items.find((item) => item.label?.includes("Screen 1"))?.click?.();
    });
    assert.isNull(yield* share());
    assert.lengthOf(showMenu.mock.calls, 3);
    assert.lengthOf(showMessageBox.mock.calls, 5);
    assert.isTrue(showMessageBox.mock.calls.every(([, options]) => options.cancelId === 1));
    assert.isEmpty(openExternal.mock.calls);
  }),
);

it.effect(
  "offers Screen Recording settings once on older macOS, then allows a retry after access changes",
  () =>
    Effect.gen(function* () {
      const { request, session, share } = yield* setup(slack, "23.6.0");
      assert.isFalse(session.setDisplayMediaRequestHandler.mock.lastCall![1]?.useSystemPicker);
      showMessageBox.mockResolvedValue({ response: 0 });
      assert.isFalse(yield* request("media", { mediaTypes: [] }));
      assert.isFalse(yield* request("media", { mediaTypes: [] }));
      assert.lengthOf(showMessageBox.mock.calls, 1);
      assert.lengthOf(openExternal.mock.calls, 1);
      assert.isEmpty(getSources.mock.calls);
      getMediaAccessStatus.mockReturnValue("granted");
      showMenu.mockImplementationOnce((items) =>
        items.find((item) => item.label?.includes("Draft"))?.click?.(),
      );
      assert.deepStrictEqual(yield* share(), { video: { id: "window:2:0", name: "Draft" } });
      assert.isNull(yield* share());
      assert.lengthOf(showMenu.mock.calls, 2);
    }),
);

it.effect(
  "lets Slack switch to a list on newer macOS without reusing a selection or overriding a cancellation",
  () =>
    Effect.gen(function* () {
      const { share, session } = yield* setup();
      showMessageBox.mockResolvedValueOnce({ response: 1, checkboxChecked: true });
      assert.isNull(yield* share());
      showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: true });
      assert.isNull(yield* share());
      assert.isTrue(session.setDisplayMediaRequestHandler.mock.lastCall![1]?.useSystemPicker);
      assert.isEmpty(getSources.mock.calls);
      assert.isEmpty(openExternal.mock.calls);
      getMediaAccessStatus.mockReturnValue("granted");
      showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: true });
      showMenu.mockImplementationOnce((items) =>
        items.find((item) => item.label?.includes("Screen 1"))?.click?.(),
      );
      assert.deepStrictEqual(yield* share(), { video: { id: "screen:1:0", name: "Screen 1" } });
      assert.isFalse(session.setDisplayMediaRequestHandler.mock.lastCall![1]?.useSystemPicker);
      showMessageBox.mockResolvedValueOnce({ response: 0 });
      assert.isNull(yield* share());
      assert.lengthOf(showMenu.mock.calls, 2);
    }),
);

it.effect(
  "never passes a source after cancellation, a mismatched request or navigation during selection",
  () =>
    Effect.gen(function* () {
      const { view, share, contents } = yield* setup(slack, "23.0.0");
      getMediaAccessStatus.mockReturnValue("granted");
      assert.isNull(yield* share());
      showMessageBox.mockResolvedValue({ response: 0 });
      assert.isNull(yield* share({ securityOrigin: "https://other.slack.com" }));
      assert.isNull(yield* share({ frame: { ...contents.mainFrame } as WebContents["mainFrame"] }));
      assert.isEmpty(getSources.mock.calls);
      showMenu.mockImplementationOnce((items) => {
        view.mainFrame = { origin: slack };
        items.find((item) => item.label?.includes("Screen 1"))?.click?.();
      });
      assert.isNull(yield* share());
      assert.lengthOf(showMenu.mock.calls, 1);
    }),
);
