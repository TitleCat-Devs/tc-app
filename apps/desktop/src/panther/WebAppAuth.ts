import { TITLECAT_SLACK_HOSTNAME, TITLECAT_SLACK_WORKSPACE_URL } from "@t3tools/shared/forkBrand";
import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ElectronShell from "../electron/ElectronShell.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import * as PreviewManager from "../preview/Manager.ts";
import {
  PANTHER_WEB_APP_SIGN_IN_CHANNEL,
  PANTHER_WEB_APP_SIGN_IN_STATUS_CHANNEL,
} from "./channels.ts";
import { MEETING_BROWSER_SCOPE } from "./MeetingWindow.ts";
import { SLACK_BROWSER_SCOPE } from "./SlackWebview.ts";
import { prepareWebAppPasskeys } from "./WebAppPasskeys.ts";

const WebAppKindSchema = Schema.Literals(["slack", "google"]);
type WebAppKind = typeof WebAppKindSchema.Type;

const WebAppSignInStatusSchema = Schema.Struct({
  slack: Schema.Boolean,
  google: Schema.Boolean,
});
type WebAppSignInStatus = typeof WebAppSignInStatusSchema.Type;

const GOOGLE_CALENDAR_SIGN_IN_URL =
  "https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fcalendar.google.com%2Fcalendar%2Fu%2F0%2Fr";

const GOOGLE_AUTH_COOKIE_NAMES = new Set(["SAPISID", "__Secure-3PAPISID", "SID"]);

const signInWindows = new Map<WebAppKind, Electron.BrowserWindow>();

async function isSlackSessionSignedIn(session: Electron.Session): Promise<boolean> {
  const cookies = await session.cookies.get({ domain: "slack.com", name: "d" });
  return cookies.some((cookie) => cookie.value.length > 0);
}

async function isGoogleSessionSignedIn(session: Electron.Session): Promise<boolean> {
  const cookies = await session.cookies.get({ domain: "google.com" });
  return cookies.some(
    (cookie) => GOOGLE_AUTH_COOKIE_NAMES.has(cookie.name) && cookie.value.length > 0,
  );
}

const readWebAppSignInStatus = Effect.fn("panther.readWebAppSignInStatus")(function* () {
  const manager = yield* PreviewManager.PreviewManager;
  const slackSession = yield* manager.getBrowserSession(SLACK_BROWSER_SCOPE, true);
  const googleSession = yield* manager.getBrowserSession(MEETING_BROWSER_SCOPE, true);
  const [slack, google] = yield* Effect.promise(() =>
    Promise.all([
      isSlackSessionSignedIn(slackSession).catch(() => false),
      isGoogleSessionSignedIn(googleSession).catch(() => false),
    ]),
  );
  return { slack, google } satisfies WebAppSignInStatus;
});

function hasReachedSignedInApp(app: WebAppKind, rawUrl: string): boolean {
  const parsed = URL.parse(rawUrl);
  if (parsed === null || parsed.protocol !== "https:") return false;
  if (app === "slack") {
    return (
      (parsed.hostname === "app.slack.com" && /^\/client\/[TE][A-Z0-9]+/.test(parsed.pathname)) ||
      (parsed.hostname === TITLECAT_SLACK_HOSTNAME && parsed.pathname.startsWith("/ssb/redirect"))
    );
  }
  return parsed.hostname === "calendar.google.com";
}

/**
 * Opens a focused Electron sign-in window on Panther's dedicated Slack (`panther-slack`) or
 * Google Calendar & Meet (`panther-meetings`) session, closing automatically once sign-in finishes.
 */
const openWebAppSignInWindow = Effect.fn("panther.openWebAppSignInWindow")(function* (
  app: WebAppKind,
) {
  const existing = signInWindows.get(app);
  if (existing !== undefined && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return yield* readWebAppSignInStatus();
  }

  const manager = yield* PreviewManager.PreviewManager;
  const shell = yield* ElectronShell.ElectronShell;
  const runFork = Effect.runForkWith(yield* Effect.context<ElectronShell.ElectronShell>());
  const scope = app === "slack" ? SLACK_BROWSER_SCOPE : MEETING_BROWSER_SCOPE;
  const session = yield* manager.getBrowserSession(scope, true);
  yield* prepareWebAppPasskeys(session);
  const startUrl = app === "slack" ? TITLECAT_SLACK_WORKSPACE_URL : GOOGLE_CALENDAR_SIGN_IN_URL;

  yield* Effect.callback<void>((resume) => {
    const window = new Electron.BrowserWindow({
      width: 560,
      height: 760,
      minWidth: 420,
      minHeight: 540,
      title: app === "slack" ? "Sign in to TitleCat Slack" : "Sign in to Google Calendar & Meet",
      backgroundColor: "#ffffff",
      autoHideMenuBar: true,
      webPreferences: {
        session,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    signInWindows.set(app, window);

    let settled = false;
    let checking = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (signInWindows.get(app) === window) signInWindows.delete(app);
      resume(Effect.void);
    };

    const maybeCloseIfSignedIn = (url: string) => {
      if (checking || settled || !hasReachedSignedInApp(app, url)) return;
      checking = true;
      void (app === "slack" ? isSlackSessionSignedIn(session) : isGoogleSessionSignedIn(session))
        .then((signedIn) => {
          if (signedIn && !window.isDestroyed()) {
            window.close();
          }
        })
        .catch(() => undefined)
        .finally(() => {
          checking = false;
        });
    };

    window.webContents.on("did-navigate", (_event, url) => maybeCloseIfSignedIn(url));
    window.webContents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
      if (isMainFrame) maybeCloseIfSignedIn(url);
    });
    window.webContents.on("will-navigate", (event) => {
      if (!event.url.startsWith("https://")) event.preventDefault();
    });
    window.webContents.setWindowOpenHandler(({ url: targetUrl, disposition }) => {
      const parsed = URL.parse(targetUrl);
      if (parsed === null) return { action: "deny" };
      if (
        disposition === "new-window" &&
        (parsed.protocol === "https:" || targetUrl === "about:blank")
      ) {
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            width: 520,
            height: 680,
            autoHideMenuBar: true,
            webPreferences: {
              session,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          },
        };
      }
      if (Option.isSome(ElectronShell.parseWebExternalUrl(targetUrl))) {
        runFork(shell.openExternal(targetUrl));
      }
      return { action: "deny" };
    });
    window.once("closed", finish);

    void window.loadURL(startUrl).catch(() => {
      // Chromium renders its own retry page; user can reload or close the window.
    });
  });

  return yield* readWebAppSignInStatus();
});

export const getWebAppSignInStatus = DesktopIpc.makeIpcMethod({
  channel: PANTHER_WEB_APP_SIGN_IN_STATUS_CHANNEL,
  payload: Schema.Void,
  result: WebAppSignInStatusSchema,
  handler: readWebAppSignInStatus,
});

export const signInWebApp = DesktopIpc.makeIpcMethod({
  channel: PANTHER_WEB_APP_SIGN_IN_CHANNEL,
  payload: WebAppKindSchema,
  result: WebAppSignInStatusSchema,
  handler: openWebAppSignInWindow,
});
