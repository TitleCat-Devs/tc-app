import * as NodeURL from "node:url";
import { DesktopPreviewWebviewConfigSchema } from "@t3tools/contracts";
import {
  teamThreadAppPath,
  TITLECAT_ADMIN_HOSTNAME,
  TITLECAT_SLACK_HOSTNAME,
} from "@t3tools/shared/forkBrand";
import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import { WEB_LINK_OPEN_CHANNEL } from "../ipc/channels.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";
import { PREVIEW_WEBVIEW_PREFERENCES } from "../preview/WebviewPreferences.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import { PANTHER_GET_SLACK_WEBVIEW_CONFIG_CHANNEL } from "./channels.ts";
import { openWorkspaceLink, workspaceUrl } from "./WorkspaceLinks.ts";
import { isMeetUrl, openMeetingWindow } from "./MeetingWindow.ts";
import { attachSlackHuddleWindow } from "./SlackHuddleWindow.ts";
import { attachSlackLinkRouting } from "./SlackLinkRouting.ts";
import { launchGoogleChrome } from "./TitlecatChromeMenu.ts";
import { prepareWebAppPasskeys } from "./WebAppPasskeys.ts";
import { installWebAppShortcuts } from "./WebAppShortcuts.ts";
import {
  isTrustedSlackMediaOrigin,
  prepareWebAppPermissions,
  registerScreenSharingView,
} from "./WebAppPermissions.ts";

/** Dedicated persistent partition so Slack sign-in stays separate from agent previews and Meet. */
export const SLACK_BROWSER_SCOPE = "panther-slack";
const SLACK_OVERLAY_PRELOAD_ID = "panther-slack-overlay";
const SLACK_OVERLAY_PRELOAD_FILE = "slack-overlay-preload.cjs";

const SLACK_AUTH_OR_APP_PATH = /^\/(?:client|ssb|signin|workspace-signin|oauth|openid)(?:\/|$)/i;
const SLACK_APP_ORIGIN = "https://app.slack.com";
const SLACK_WEB_CLIENT_URL = `${SLACK_APP_ORIGIN}/client`;

const isSlackHost = (hostname: string): boolean =>
  hostname === "slack.com" || hostname.endsWith(".slack.com");

const isSlackDesktopHandoffUrl = (rawUrl: string): boolean => {
  const parsed = URL.parse(rawUrl);
  if (parsed === null || parsed.protocol !== "https:") return false;
  if (!isSlackHost(parsed.hostname)) return false;
  return (
    /^\/ssb\/(?:redirect|signin_redirect)(?:\/|$)/i.test(parsed.pathname) ||
    parsed.pathname === "/app_redirect"
  );
};

const shouldKeepInSlackWebview = (url: URL): boolean => {
  if (url.protocol !== "https:") return false;
  if (url.hostname === "app.slack.com" || url.hostname === TITLECAT_SLACK_HOSTNAME) return true;
  return isSlackHost(url.hostname) && SLACK_AUTH_OR_APP_PATH.test(url.pathname);
};

const preparedSessions = new WeakSet<Electron.Session>();
const attachedWebContents = new WeakSet<Electron.WebContents>();

const prepareSlackSession = Effect.fn("panther.prepareSlackSession")(function* (
  session: Electron.Session,
  preloadPath: string,
) {
  if (preparedSessions.has(session)) return;
  preparedSessions.add(session);
  yield* prepareWebAppPasskeys(session);
  yield* prepareWebAppPermissions(session, isTrustedSlackMediaOrigin);

  // A huddle can run in an about:blank popup that inherits Slack's origin.
  // The preload checks that origin before installing the Mac capture fix.
  session.registerPreloadScript({
    id: SLACK_OVERLAY_PRELOAD_ID,
    type: "frame",
    filePath: preloadPath,
    includeGlobs: ["https://app.slack.com/*", "about:blank"],
  });

  const shell = yield* ElectronShell.ElectronShell;
  const settings = yield* DesktopClientSettings.DesktopClientSettings;
  const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
  const runtime = yield* Effect.context<
    | DesktopEnvironment.DesktopEnvironment
    | ElectronShell.ElectronShell
    | PreviewManager.PreviewManager
    | PreviewPasskeys.PreviewPasskeys
  >();
  const runFork = Effect.runForkWith(runtime);
  const runPromise = Effect.runPromiseWith(runtime);

  const openMeet = (targetUrl: string) => {
    runFork(
      openMeetingWindow(targetUrl).pipe(
        Effect.catchCause((cause) => Effect.logWarning("Couldn't open the meeting", { cause })),
      ),
    );
  };

  const openExternal = (targetUrl: string) => {
    if (Option.isSome(ElectronShell.parseWebExternalUrl(targetUrl))) {
      runFork(shell.openExternal(targetUrl));
    }
  };

  Electron.app.on("web-contents-created", (_event, contents) => {
    if (contents.session !== session || attachedWebContents.has(contents)) return;
    attachedWebContents.add(contents);

    const enableHuddleAudio = () => {
      if (contents.isDestroyed()) return;
      contents.setAudioMuted(false);
      contents.setBackgroundThrottling(false);
    };

    const embedded = contents.getType() === "webview";
    const openFromClick = embedded
      ? attachSlackLinkRouting(
          contents,
          platform,
          async () => {
            const current = await runPromise(settings.get.pipe(Effect.option));
            return (
              Option.getOrNull(Option.flatten(current))?.pantherSlackLinkTarget ?? "persistent"
            );
          },
          (host, link) => {
            runFork(
              launchGoogleChrome(link.href).pipe(
                Effect.tap((result) =>
                  Effect.sync(() => {
                    if (result === "opened" || host.isDestroyed()) return;
                    const owner = Electron.BrowserWindow.fromWebContents(host);
                    if (!owner || owner.isDestroyed()) return;
                    void Electron.dialog.showMessageBox(owner, {
                      type: "warning",
                      message: "Couldn’t open Google Chrome",
                      detail: "Check that Google Chrome is installed on this device.",
                    });
                  }),
                ),
              ),
            );
          },
        )
      : undefined;
    if (embedded) {
      installWebAppShortcuts(contents, platform);
      registerScreenSharingView(contents, SLACK_APP_ORIGIN);
      contents.on("did-create-window", (popup) => {
        if (contents.mainFrame.origin === SLACK_APP_ORIGIN) {
          registerScreenSharingView(popup.webContents, SLACK_APP_ORIGIN);
          attachSlackHuddleWindow(popup, contents);
        }
      });
      // PreviewManager.prepareWebview mutes newly attached webviews; undo it for Slack huddles.
      const host = contents.hostWebContents;
      if (host && !host.isDestroyed()) {
        const onAttach = (_attachEvent: Electron.Event, attached: Electron.WebContents) => {
          if (attached !== contents) return;
          host.off("did-attach-webview", onAttach);
          queueMicrotask(enableHuddleAudio);
        };
        host.on("did-attach-webview", onAttach);
        contents.once("destroyed", () => {
          if (!host.isDestroyed()) host.off("did-attach-webview", onAttach);
        });
      }
      contents.once("dom-ready", enableHuddleAudio);
      // Skip Slack's "Launching TitleCat / Open Slack desktop app" handoff page in the embedded webview.
      contents.on("did-finish-load", () => {
        if (contents.isDestroyed() || !isSlackDesktopHandoffUrl(contents.getURL())) return;
        void contents
          .executeJavaScript(
            `(() => {
              const link = document.querySelector('a[href*="app.slack.com/client"]');
              return link instanceof HTMLAnchorElement ? link.href : null;
            })()`,
            false,
          )
          .then((href: unknown) => {
            if (contents.isDestroyed() || !isSlackDesktopHandoffUrl(contents.getURL())) return;
            const target =
              typeof href === "string" && href.startsWith(SLACK_WEB_CLIENT_URL)
                ? href
                : SLACK_WEB_CLIENT_URL;
            void contents.loadURL(target).catch(() => undefined);
          })
          .catch(() => {
            if (!contents.isDestroyed() && isSlackDesktopHandoffUrl(contents.getURL())) {
              void contents.loadURL(SLACK_WEB_CLIENT_URL).catch(() => undefined);
            }
          });
      });
    } else {
      contents.once("dom-ready", enableHuddleAudio);
    }

    const openLink = (raw: string) => {
      const host = contents.hostWebContents;
      if (!host || host.isDestroyed() || contents.mainFrame.origin !== SLACK_APP_ORIGIN)
        return false;
      const link = workspaceUrl(raw);
      if (!link || (shouldKeepInSlackWebview(link) && link.href === URL.parse(raw)?.href))
        return false;
      if (isMeetUrl(link.href)) {
        openMeet(link.href);
        return true;
      }
      if (teamThreadAppPath(link.href)) {
        host.send(WEB_LINK_OPEN_CHANNEL, link.href);
        return true;
      }
      return openWorkspaceLink(host, link.href, platform);
    };
    contents.on("will-navigate", (navEvent, targetUrl) => {
      if (openFromClick?.(targetUrl)) return navEvent.preventDefault();
      if (openLink(targetUrl)) return navEvent.preventDefault();
      if (isMeetUrl(targetUrl)) {
        navEvent.preventDefault();
        openMeet(targetUrl);
        return;
      }
      // Keep sign-in and Slack web on HTTPS; block slack:// native-app handoff prompts.
      if (!targetUrl.startsWith("https://")) {
        navEvent.preventDefault();
      }
    });

    contents.setWindowOpenHandler(({ url: targetUrl, disposition, postBody }) => {
      if (!postBody && openFromClick?.(targetUrl)) return { action: "deny" };
      if (
        (disposition !== "new-window" ||
          ["slack-redir.net", TITLECAT_ADMIN_HOSTNAME].includes(
            URL.parse(targetUrl)?.hostname ?? "",
          )) &&
        openLink(targetUrl)
      )
        return { action: "deny" };
      if (isMeetUrl(targetUrl)) {
        openMeet(targetUrl);
        return { action: "deny" };
      }
      const parsed = URL.parse(targetUrl);
      if (parsed === null) return { action: "deny" };

      // Allow OAuth/SSO popups and Slack huddle pop-outs in a hardened child window sharing this session.
      if (
        disposition === "new-window" &&
        (parsed.protocol === "https:" || targetUrl === "about:blank")
      ) {
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            width: 960,
            height: 720,
            autoHideMenuBar: true,
            webPreferences: {
              session,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
              backgroundThrottling: false,
            },
          },
        };
      }

      if (shouldKeepInSlackWebview(parsed)) {
        void contents.loadURL(parsed.href).catch(() => undefined);
        return { action: "deny" };
      }

      openExternal(parsed.href);
      return { action: "deny" };
    });
  });
});

export const getSlackWebviewConfig = DesktopIpc.makeIpcMethod({
  channel: PANTHER_GET_SLACK_WEBVIEW_CONFIG_CHANNEL,
  payload: Schema.Void,
  result: DesktopPreviewWebviewConfigSchema,
  handler: Effect.fn("panther.getSlackWebviewConfig")(function* () {
    const manager = yield* PreviewManager.PreviewManager;
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const preloadPath = environment.path.join(
      environment.path.dirname(environment.preloadPath),
      SLACK_OVERLAY_PRELOAD_FILE,
    );
    const session = yield* manager.getBrowserSession(SLACK_BROWSER_SCOPE, true);
    yield* prepareSlackSession(session, preloadPath);
    return {
      partition: yield* manager.getBrowserPartition(SLACK_BROWSER_SCOPE, true),
      webPreferences: PREVIEW_WEBVIEW_PREFERENCES,
      preloadUrl: NodeURL.pathToFileURL(preloadPath).href,
    };
  }),
});
