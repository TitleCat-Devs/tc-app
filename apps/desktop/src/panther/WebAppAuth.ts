// oxlint-disable effecttsgo/node-builtin-import -- Check local login changes without sending cookie values across IPC.
import * as NodeCrypto from "node:crypto";
import {
  BrowserImportResult,
  BrowserImportSourceId,
  DesktopWebAppSchema,
  DesktopWebAppSignInStatusSchema,
  DesktopWebAppSignOutInputSchema,
  type DesktopWebApp,
} from "@t3tools/contracts";
import { TITLECAT_SLACK_WORKSPACE_URL } from "@t3tools/shared/forkBrand";
import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import * as BrowserImport from "../preview/BrowserImport/BrowserImport.ts";
import * as PreviewManager from "../preview/Manager.ts";
import {
  PANTHER_CANCEL_SLACK_CONNECT_CHANNEL,
  PANTHER_CONNECT_SLACK_CHANNEL,
  PANTHER_WEB_APP_IMPORT_COOKIES_CHANNEL,
  PANTHER_WEB_APP_SIGN_IN_CHANNEL,
  PANTHER_WEB_APP_SIGN_IN_STATUS_CHANNEL,
  PANTHER_WEB_APP_SIGN_OUT_CHANNEL,
} from "./channels.ts";
import { MEETING_BROWSER_SCOPE } from "./MeetingWindow.ts";
import { installWebAppEditMenu } from "./OnePassword.ts";
import { SLACK_BROWSER_SCOPE } from "./SlackWebview.ts";
import { slackAuthorization, startSlackConnect } from "./WebAppAuthSlack.ts";
import { prepareWebAppPasskeys } from "./WebAppPasskeys.ts";
import {
  isTrustedMeetMediaOrigin,
  isTrustedSlackMediaOrigin,
  prepareWebAppPermissions,
} from "./WebAppPermissions.ts";

const WebAppImportTargetSchema = Schema.Literals(["both", "google", "slack"]);

const WebAppImportCookiesInputSchema = Schema.Struct({
  sourceId: BrowserImportSourceId,
  sourceProfileDirectory: Schema.String,
  target: WebAppImportTargetSchema,
});

const WebAppImportCookiesResultSchema = Schema.Struct({
  result: BrowserImportResult,
  status: DesktopWebAppSignInStatusSchema,
});

const GOOGLE_CALENDAR_CONTINUE = encodeURIComponent("https://calendar.google.com/calendar/u/0/r");
const GOOGLE_CALENDAR_SIGN_IN_URL = `https://accounts.google.com/ServiceLogin?continue=${GOOGLE_CALENDAR_CONTINUE}`;
const GOOGLE_CALENDAR_SWITCH_URL = `https://accounts.google.com/AccountChooser?continue=${GOOGLE_CALENDAR_CONTINUE}`;

const GOOGLE_AUTH_COOKIE_NAMES = new Set(["SAPISID", "__Secure-3PAPISID", "SID"]);
const GOOGLE_COOKIE_SUFFIXES = [
  "google.com",
  "gstatic.com",
  "googleusercontent.com",
  "googleapis.com",
] as const;
const SLACK_COOKIE_SUFFIXES = ["slack.com", "slack-edge.com"] as const;

const signInWindows = new Map<DesktopWebApp, Electron.BrowserWindow>();
let cancelPendingSlackConnect: (() => void) | undefined;
const loginIdKey = NodeCrypto.randomBytes(32);

function hostMatchesSuffixes(host: string, suffixes: ReadonlyArray<string>): boolean {
  const normalized = host.toLowerCase().replace(/^\.+/, "");
  return suffixes.some((suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`));
}

async function getSlackAuthCookie(session: Electron.Session): Promise<string | null> {
  const cookies = await session.cookies.get({ domain: "slack.com", name: "d" });
  const match = cookies.find((cookie) => cookie.value.length > 0);
  return match?.value ?? null;
}

async function getGoogleAuthFingerprint(session: Electron.Session): Promise<string | null> {
  const cookies = await session.cookies.get({ domain: "google.com" });
  const auth = cookies
    .filter((cookie) => GOOGLE_AUTH_COOKIE_NAMES.has(cookie.name) && cookie.value.length > 0)
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .toSorted();
  return auth.length > 0 ? auth.join(";") : null;
}

const readLoginId = (app: DesktopWebApp, session: Electron.Session) =>
  Effect.tryPromise({
    try: async () => {
      const login = await (app === "slack"
        ? getSlackAuthCookie(session)
        : getGoogleAuthFingerprint(session));
      return login === null
        ? null
        : NodeCrypto.createHmac("sha256", loginIdKey).update(app).update(login).digest("hex");
    },
    catch: (cause) =>
      new PreviewManager.PreviewOperationError({ operation: "readWebAppLogin", cause }),
  });

const readWebAppSignInStatus = Effect.fn("panther.readWebAppSignInStatus")(function* (
  expectedSlackSession?: Electron.Session,
) {
  const manager = yield* PreviewManager.PreviewManager;
  const slackSession = yield* manager.getBrowserSession(SLACK_BROWSER_SCOPE, true);
  if (expectedSlackSession && slackSession !== expectedSlackSession) {
    return yield* slackConnectError("Slack browser profile changed.");
  }
  const googleSession = yield* manager.getBrowserSession(MEETING_BROWSER_SCOPE, true);
  const loginIds = yield* Effect.all(
    {
      slack: readLoginId("slack", slackSession),
      google: readLoginId("google", googleSession),
    },
    { concurrency: "unbounded" },
  );
  return { loginIds, slack: loginIds.slack !== null, google: loginIds.google !== null };
});

const clearWebAppLogin = Effect.fn("panther.clearWebAppLogin")(function* ({
  app,
  loginId,
}: typeof DesktopWebAppSignOutInputSchema.Type) {
  const manager = yield* PreviewManager.PreviewManager;
  const scope = app === "slack" ? SLACK_BROWSER_SCOPE : MEETING_BROWSER_SCOPE;
  const session = yield* manager.getBrowserSession(scope, true);
  const partition = yield* manager.getBrowserPartition(scope, true);
  if ((yield* readLoginId(app, session)) !== loginId) return false;
  if (app === "slack") cancelPendingSlackConnect?.();

  // Pop-outs, sign-in windows and calls can otherwise keep rendering the old account.
  yield* Effect.tryPromise({
    try: async () => {
      for (const contents of Electron.webContents.getAllWebContents()) {
        if (contents.isDestroyed() || contents.session !== session) continue;
        if (contents.getType() === "window" || contents.getType() === "webview") {
          contents.close({ waitForBeforeUnload: false });
        }
      }
      await session.closeAllConnections();
      await session.clearAuthCache();
    },
    catch: (cause) => new PreviewManager.PreviewOperationError({ operation: "closeWebApp", cause }),
  });
  yield* manager.clearCookies([partition]);
  yield* manager.clearCache([partition]);
  if ((yield* readLoginId(app, session)) !== null) {
    return yield* new PreviewManager.PreviewOperationError({
      operation: "clearWebAppLogin",
      cause: new Error("The desktop app is still signed in."),
    });
  }
  return true;
});

function hasReachedSignedInApp(app: DesktopWebApp, rawUrl: string): boolean {
  const parsed = URL.parse(rawUrl);
  if (parsed === null || parsed.protocol !== "https:") return false;
  if (app === "slack") {
    const isSlackHost = parsed.hostname === "slack.com" || parsed.hostname.endsWith(".slack.com");
    if (!isSlackHost) return false;
    if (parsed.hostname === "app.slack.com" && /^\/client\/[TE][A-Z0-9]+/.test(parsed.pathname)) {
      return true;
    }
    // Slack's post-auth desktop-app handoff ("Launching TitleCat — Click Open Slack...").
    return (
      /^\/ssb\/(?:redirect|signin_redirect)(?:\/|$)/i.test(parsed.pathname) ||
      parsed.pathname === "/app_redirect" ||
      parsed.pathname.startsWith("/checkcookie")
    );
  }
  return parsed.hostname === "calendar.google.com";
}

function createSignInWindow(
  app: DesktopWebApp,
  session: Electron.Session,
  platform: NodeJS.Platform,
) {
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
  installWebAppEditMenu(window, platform);
  signInWindows.set(app, window);
  window.once("closed", () => {
    if (signInWindows.get(app) === window) signInWindows.delete(app);
  });
  return window;
}

const slackConnectError = (reason: string) =>
  new PreviewManager.PreviewOperationError({ operation: "connectSlack", cause: new Error(reason) });

const openSlackConnect = Effect.fn("panther.openSlackConnect")(function* (
  raw: unknown,
  event?: DesktopIpc.DesktopIpcInvokeEvent,
) {
  const authorization = slackAuthorization(raw);
  if (!authorization) return yield* slackConnectError("Invalid Slack authorization link.");
  const owner = event && Electron.webContents.fromId(event.sender.id);
  if (!owner || owner.isDestroyed()) return yield* slackConnectError("Panther window closed.");
  const existing = signInWindows.get("slack");
  if (cancelPendingSlackConnect || existing) {
    existing?.focus();
    return yield* slackConnectError("Finish the open Slack sign-in first.");
  }

  // Register cancellation before the first asynchronous session lookup.
  let window: Electron.BrowserWindow | undefined;
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    if (window && !window.isDestroyed()) window.destroy();
  };
  cancelPendingSlackConnect = cancel;
  owner.on("did-navigate", cancel);
  owner.on("render-process-gone", cancel);
  owner.on("destroyed", cancel);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      owner.off("did-navigate", cancel);
      owner.off("render-process-gone", cancel);
      owner.off("destroyed", cancel);
      cancelPendingSlackConnect = undefined;
      cancel();
    }),
  );
  const manager = yield* PreviewManager.PreviewManager;
  const session = yield* manager.getBrowserSession(SLACK_BROWSER_SCOPE, true);
  yield* prepareWebAppPasskeys(session);
  yield* prepareWebAppPermissions(session, isTrustedSlackMediaOrigin);
  const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
  if (cancelled) return yield* slackConnectError("Slack connection cancelled.");
  yield* Effect.callback<void>((resume) => {
    window = createSignInWindow("slack", session, platform);
    window.once("closed", () => resume(Effect.void));
    startSlackConnect(window, authorization);
  });
  if (cancelled) return yield* slackConnectError("Slack connection cancelled.");
  const status = yield* readWebAppSignInStatus(session);
  if (cancelled) return yield* slackConnectError("Slack connection cancelled.");
  return status;
}, Effect.scoped);

const openWebAppSignInWindow = Effect.fn("panther.openWebAppSignInWindow")(function* (
  app: DesktopWebApp,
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
  yield* prepareWebAppPermissions(
    session,
    app === "slack" ? isTrustedSlackMediaOrigin : isTrustedMeetMediaOrigin,
  );

  const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
  const initialAuth = yield* Effect.promise(() =>
    (app === "slack" ? getSlackAuthCookie(session) : getGoogleAuthFingerprint(session)).catch(
      () => null,
    ),
  );
  const startUrl =
    app === "slack"
      ? TITLECAT_SLACK_WORKSPACE_URL
      : initialAuth !== null
        ? GOOGLE_CALENDAR_SWITCH_URL
        : GOOGLE_CALENDAR_SIGN_IN_URL;

  yield* Effect.callback<void>((resume) => {
    if (app === "slack" && cancelPendingSlackConnect) {
      resume(Effect.void);
      return;
    }
    const window = createSignInWindow(app, session, platform);

    let settled = false;
    let checking = false;
    let sawSignInFlow = initialAuth === null;

    const maybeCloseIfSignedIn = (url: string) => {
      if (checking || settled) return;
      if (!hasReachedSignedInApp(app, url)) {
        // Track that re-sign-in actually entered a login/account-chooser step before auto-closing.
        if (url.startsWith("https://")) sawSignInFlow = true;
        return;
      }
      checking = true;
      void (app === "slack" ? getSlackAuthCookie(session) : getGoogleAuthFingerprint(session))
        .then((currentAuth) => {
          if (currentAuth === null || window.isDestroyed()) return;
          const authChanged = initialAuth === null || currentAuth !== initialAuth;
          if (authChanged || sawSignInFlow) {
            window.close();
          }
        })
        .catch(() => undefined)
        .finally(() => {
          checking = false;
        });
    };

    const onCookieChanged = (
      _event: Electron.Event,
      cookie: Electron.Cookie,
      _cause: string,
      removed: boolean,
    ) => {
      if (removed || settled || window.isDestroyed()) return;
      const isAuthCookie =
        app === "slack"
          ? cookie.name === "d" && hostMatchesSuffixes(cookie.domain ?? "", ["slack.com"])
          : GOOGLE_AUTH_COOKIE_NAMES.has(cookie.name) &&
            hostMatchesSuffixes(cookie.domain ?? "", ["google.com"]);
      if (isAuthCookie) {
        maybeCloseIfSignedIn(window.webContents.getURL());
      }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      session.cookies.off("changed", onCookieChanged);
      resume(Effect.void);
    };

    session.cookies.on("changed", onCookieChanged);
    window.webContents.on("did-navigate", (_event, url) => maybeCloseIfSignedIn(url));
    window.webContents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
      if (isMainFrame) maybeCloseIfSignedIn(url);
    });
    window.webContents.on("did-redirect-navigation", (event) => {
      if (event.isMainFrame) maybeCloseIfSignedIn(event.url);
    });
    window.webContents.on("did-finish-load", () => {
      if (!window.isDestroyed()) maybeCloseIfSignedIn(window.webContents.getURL());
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

const runImportWebAppCookies = Effect.fn("panther.importWebAppCookies")(function* (
  input: typeof WebAppImportCookiesInputSchema.Type,
) {
  const browserImport = yield* BrowserImport.BrowserImport;
  const targets: Array<{
    readonly scope: string;
    readonly persistent: boolean;
    readonly matchesHost: (host: string) => boolean;
  }> = [];
  if (input.target === "both" || input.target === "google") {
    targets.push({
      scope: MEETING_BROWSER_SCOPE,
      persistent: true,
      matchesHost: (host) => hostMatchesSuffixes(host, GOOGLE_COOKIE_SUFFIXES),
    });
  }
  if (input.target === "both" || input.target === "slack") {
    cancelPendingSlackConnect?.();
    targets.push({
      scope: SLACK_BROWSER_SCOPE,
      persistent: true,
      matchesHost: (host) => hostMatchesSuffixes(host, SLACK_COOKIE_SUFFIXES),
    });
  }

  const result = yield* browserImport.importCookiesToTargets({
    input: {
      sourceId: input.sourceId,
      sourceProfileDirectory: input.sourceProfileDirectory,
    },
    targets,
  });
  const status = yield* readWebAppSignInStatus();
  return { result, status };
});

export const getWebAppSignInStatus = DesktopIpc.makeIpcMethod({
  channel: PANTHER_WEB_APP_SIGN_IN_STATUS_CHANNEL,
  payload: Schema.Void,
  result: DesktopWebAppSignInStatusSchema,
  handler: () => readWebAppSignInStatus(),
});

export const signInWebApp = DesktopIpc.makeIpcMethod({
  channel: PANTHER_WEB_APP_SIGN_IN_CHANNEL,
  payload: DesktopWebAppSchema,
  result: DesktopWebAppSignInStatusSchema,
  handler: openWebAppSignInWindow,
});

export const connectSlack = DesktopIpc.makeIpcMethod({
  channel: PANTHER_CONNECT_SLACK_CHANNEL,
  payload: Schema.Unknown,
  result: DesktopWebAppSignInStatusSchema,
  handler: openSlackConnect,
});

export const cancelSlackConnect = DesktopIpc.makeIpcMethod({
  channel: PANTHER_CANCEL_SLACK_CONNECT_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: () => Effect.sync(() => cancelPendingSlackConnect?.()),
});

export const signOutWebApp = DesktopIpc.makeIpcMethod({
  channel: PANTHER_WEB_APP_SIGN_OUT_CHANNEL,
  payload: DesktopWebAppSignOutInputSchema,
  result: Schema.Boolean,
  handler: clearWebAppLogin,
});

export const importWebAppCookies = DesktopIpc.makeIpcMethod({
  channel: PANTHER_WEB_APP_IMPORT_COOKIES_CHANNEL,
  payload: WebAppImportCookiesInputSchema,
  result: WebAppImportCookiesResultSchema,
  handler: runImportWebAppCookies,
});
