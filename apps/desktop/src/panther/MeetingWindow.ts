import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import { PANTHER_OPEN_MEETING_CHANNEL } from "./channels.ts";
import { installGranolaCompanion } from "./GranolaCompanion.ts";
import { installWebAppEditMenu } from "./OnePassword.ts";
import { prepareWebAppPasskeys } from "./WebAppPasskeys.ts";
import {
  isTrustedMeetMediaOrigin,
  prepareWebAppPermissions,
  registerScreenSharingView,
} from "./WebAppPermissions.ts";

const MEET_HOST = "meet.google.com";
const GOOGLE_AUTH_HOST = "accounts.google.com";
const GOOGLE_REDIRECT_HOSTS = new Set(["www.google.com", "google.com"]);
/** A meeting's own address, as opposed to Meet's landing page or `/new`. */
const MEETING_PATH = /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
/** Meetings get their own browser profile, so its extensions and screen sharing stay out of previews. */
export const MEETING_BROWSER_SCOPE = "panther-meetings";

const POPUP_WINDOW_OPTIONS = {
  webPreferences: {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  },
} satisfies Electron.BrowserWindowConstructorOptions;

const parseMeetUrl = (raw: string): URL | null => {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.host === MEET_HOST ? url : null;
  } catch {
    return null;
  }
};

export const isMeetUrl = (raw: string): boolean => parseMeetUrl(raw) !== null;

/** Unwraps Google Calendar's `/url?q=...` redirects so Meet links in descriptions still open here. */
const resolveMeetUrl = (raw: string): string | null => {
  const direct = parseMeetUrl(raw);
  if (direct !== null) return direct.href;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      !GOOGLE_REDIRECT_HOSTS.has(url.host) ||
      url.pathname !== "/url"
    ) {
      return null;
    }
    const target = url.searchParams.get("q") ?? url.searchParams.get("url");
    return target === null ? null : (parseMeetUrl(target)?.href ?? null);
  } catch {
    return null;
  }
};

const isGoogleAuthUrl = (raw: string): boolean => {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.host === GOOGLE_AUTH_HOST;
  } catch {
    return false;
  }
};

const meetingUrl = (raw: string): string | null => {
  const url = parseMeetUrl(raw);
  return url !== null && MEETING_PATH.test(url.pathname) ? `${url.origin}${url.pathname}` : null;
};

class GranolaCompanionError extends Schema.TaggedError<GranolaCompanionError>()(
  "GranolaCompanionError",
  { cause: Schema.Defect() },
) {}

const meetingWindows = new Map<string, Electron.BrowserWindow>();
const preparedSessions = new WeakSet<Electron.Session>();

const prepareMeetingSession = Effect.fn("panther.prepareMeetingSession")(function* (
  session: Electron.Session,
) {
  if (preparedSessions.has(session)) return;
  preparedSessions.add(session);
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  if (environment.platform !== "darwin") return;
  const { path } = environment;
  yield* Effect.tryPromise({
    try: () =>
      installGranolaCompanion(session, {
        homeDirectory: environment.homeDirectory,
        extensionsDirectory: path.join(Electron.app.getPath("userData"), "Extensions"),
        serviceWorkerPreloadPath: path.join(
          path.dirname(environment.preloadPath),
          "granola-sw-preload.cjs",
        ),
      }),
    catch: (cause) => new GranolaCompanionError({ cause }),
  }).pipe(
    Effect.tap((version) =>
      version === null
        ? Effect.logInfo("Granola's browser companion isn't installed; meetings run without it")
        : Effect.logInfo("Loaded Granola's browser companion", { version }),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("Couldn't load Granola's browser companion", { cause }),
    ),
  );
});

/**
 * Opens a Google Meet link in a Panther window, or focuses the one already showing that meeting.
 * Settles with the meeting's address once the window reaches one, which is how `/new` reports
 * the meeting it made, or null if the window closes first.
 */
export const openMeetingWindow = Effect.fn("panther.openMeetingWindow")(function* (rawUrl: string) {
  const url = parseMeetUrl(rawUrl);
  if (url === null) return null;
  const known = meetingUrl(url.href);
  const open = known === null ? undefined : meetingWindows.get(known);
  if (open !== undefined && !open.isDestroyed()) {
    if (open.isMinimized()) open.restore();
    open.focus();
    return known;
  }

  const manager = yield* PreviewManager.PreviewManager;
  const shell = yield* ElectronShell.ElectronShell;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const session = yield* manager.getBrowserSession(MEETING_BROWSER_SCOPE, true);
  yield* prepareWebAppPasskeys(session);
  yield* prepareWebAppPermissions(session, isTrustedMeetMediaOrigin);
  yield* prepareMeetingSession(session);
  const { platform } = yield* DesktopEnvironment.DesktopEnvironment;

  return yield* Effect.callback<string | null>((resume) => {
    const window = new Electron.BrowserWindow({
      width: 1280,
      height: 800,
      minWidth: 640,
      minHeight: 480,
      title: "Google Meet",
      backgroundColor: "#202124",
      autoHideMenuBar: true,
      webPreferences: {
        session,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // A call keeps running while its window sits behind others.
        backgroundThrottling: false,
      },
    });
    registerScreenSharingView(window.webContents, `https://${MEET_HOST}`);
    installWebAppEditMenu(window, platform);
    let settled = false;
    const settle = (value: string | null) => {
      if (settled) return;
      settled = true;
      resume(Effect.succeed(value));
    };
    const track = (address: string) => {
      const meeting = meetingUrl(address);
      if (meeting === null) return;
      meetingWindows.set(meeting, window);
      settle(meeting);
    };
    window.webContents.on("did-navigate", (_event, address) => track(address));
    window.webContents.on("did-navigate-in-page", (_event, address, isMainFrame) => {
      if (isMainFrame) track(address);
    });
    // Sign-in moves between Google's pages; anything that isn't a web page stays out.
    window.webContents.on("will-navigate", (event) => {
      if (!event.url.startsWith("https://")) event.preventDefault();
    });
    window.webContents.setWindowOpenHandler(({ url: target }) => {
      runFork(shell.openExternal(target));
      return { action: "deny" };
    });
    window.once("closed", () => {
      for (const [meeting, candidate] of meetingWindows) {
        if (candidate === window) meetingWindows.delete(meeting);
      }
      settle(null);
    });
    if (known !== null) meetingWindows.set(known, window);
    void window.loadURL(url.href).catch(() => {
      // Chromium shows its own error page; the window stays open to retry.
    });
  });
});

export const openMeeting = DesktopIpc.makeIpcMethod({
  channel: PANTHER_OPEN_MEETING_CHANNEL,
  payload: Schema.String,
  result: Schema.NullOr(Schema.String),
  handler: openMeetingWindow,
});

const attachMeetingWebview = (
  contents: Electron.WebContents,
  openMeet: (url: string) => void,
  openExternal: (url: string) => void,
): void => {
  contents.setWindowOpenHandler((details) => {
    const meetTarget = resolveMeetUrl(details.url);
    if (meetTarget !== null) {
      openMeet(meetTarget);
      return { action: "deny" };
    }
    // OAuth / SSO popups keep their opener on the shared session while staying sandboxed.
    if (
      details.disposition === "new-window" &&
      Option.isSome(ElectronShell.parseWebExternalUrl(details.url))
    ) {
      return { action: "allow", overrideBrowserWindowOptions: POPUP_WINDOW_OPTIONS };
    }
    // Account-switch and sign-in links that target a new tab stay inside the shared profile.
    if (isGoogleAuthUrl(details.url)) {
      void contents.loadURL(details.url).catch(() => undefined);
      return { action: "deny" };
    }
    if (Option.isSome(ElectronShell.parseWebExternalUrl(details.url))) {
      openExternal(details.url);
    }
    return { action: "deny" };
  });
  contents.on("did-create-window", (popup) => {
    popup.webContents.setWindowOpenHandler(({ url }) => {
      const meetTarget = resolveMeetUrl(url);
      if (meetTarget !== null) openMeet(meetTarget);
      return { action: "deny" };
    });
  });
  contents.on("will-navigate", (event, targetUrl) => {
    const meetTarget = resolveMeetUrl(targetUrl);
    if (meetTarget === null) return;
    event.preventDefault();
    openMeet(meetTarget);
  });
};

/**
 * Intercepts links and popups from embedded webviews sharing the `panther-meetings` browser
 * profile (such as Google Calendar): Meet links open in a Panther meeting window, Google sign-in
 * stays usable in-profile, and other web links open in the system browser.
 */
export const installMeetingWebviewLinks = Effect.fn("panther.installMeetingWebviewLinks")(
  function* () {
    const electronApp = yield* ElectronApp.ElectronApp;
    const manager = yield* PreviewManager.PreviewManager;
    const shell = yield* ElectronShell.ElectronShell;
    const context = yield* Effect.context<
      | DesktopEnvironment.DesktopEnvironment
      | ElectronShell.ElectronShell
      | PreviewManager.PreviewManager
      | PreviewPasskeys.PreviewPasskeys
    >();
    const runFork = Effect.runForkWith(context);
    const meetingSession = yield* manager.getBrowserSession(MEETING_BROWSER_SCOPE, true).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Couldn't prepare the meeting browser profile for webviews", {
          cause,
        }).pipe(Effect.as(null)),
      ),
    );
    if (meetingSession === null) return;
    yield* prepareWebAppPasskeys(meetingSession);
    yield* prepareWebAppPermissions(meetingSession, isTrustedMeetMediaOrigin);
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    meetingSession.registerPreloadScript({
      id: "panther-calendar-overlay",
      type: "frame",
      matches: ["https://calendar.google.com/calendar/*"],
      filePath: environment.path.join(
        environment.path.dirname(environment.preloadPath),
        "calendar-overlay-preload.cjs",
      ),
    });

    const openMeet = (target: string) => {
      runFork(
        openMeetingWindow(target).pipe(
          Effect.catchCause((cause) => Effect.logWarning("Couldn't open the meeting", { cause })),
        ),
      );
    };
    const openExternal = (target: string) => {
      runFork(shell.openExternal(target));
    };

    yield* electronApp.on("web-contents-created", (_event, contents: Electron.WebContents) => {
      if (contents.isDestroyed() || contents.getType() !== "webview") return;
      if (contents.session !== meetingSession) return;
      attachMeetingWebview(contents, openMeet, openExternal);
    });
  },
);
