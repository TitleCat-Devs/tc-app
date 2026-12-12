import { FORK_APP_NAME } from "@t3tools/shared/forkBrand";
import * as Electron from "electron";
import { MAC_PERMISSION_SETTINGS_URLS } from "../permissions/MacPermission.ts";

const SLACK_ORIGIN = "https://app.slack.com";
const screenSharingViews = new WeakMap<Electron.WebContents, string>();

// Sign-in windows and Calendar share the same sessions as Slack and Meet.
export function registerScreenSharingView(
  contents: Electron.WebContents,
  origin: typeof SLACK_ORIGIN | "https://meet.google.com",
) {
  screenSharingViews.set(contents, origin);
}

function registeredForScreenSharing(contents: Electron.WebContents, origin: string) {
  return (
    !contents.isDestroyed() &&
    screenSharingViews.get(contents) === origin &&
    !contents.mainFrame.detached &&
    contents.mainFrame.origin === origin
  );
}

function matchesOrigin(raw: string, origin: string) {
  const url = URL.parse(raw);
  return url?.protocol === "https:" && url.origin === origin;
}

export function isScreenSharingView(
  contents: Electron.WebContents | null,
  origin: string,
  details: Electron.PermissionCheckHandlerHandlerDetails,
) {
  if (!details.isMainFrame || !contents || !registeredForScreenSharing(contents, origin)) {
    return false;
  }
  if (details.securityOrigin !== undefined && !matchesOrigin(details.securityOrigin, origin)) {
    return false;
  }
  // A huddle pop-out can inherit Slack's origin while its URL is still about:blank.
  if (details.requestingUrl === "about:blank") {
    return (
      origin === SLACK_ORIGIN &&
      contents.mainFrame.url === "about:blank" &&
      contents.opener?.origin === origin
    );
  }
  return details.requestingUrl === undefined || matchesOrigin(details.requestingUrl, origin);
}

function sharingContext(contents: Electron.WebContents) {
  const frame = contents.mainFrame;
  const origin = frame.origin;
  const viaPopup = !contents.isFocused();
  const owner = viaPopup
    ? Electron.BrowserWindow.getFocusedWindow()
    : Electron.BrowserWindow.fromWebContents(contents.hostWebContents ?? contents);
  if (!owner || owner.isDestroyed()) return null;

  // A control in a huddle pop-out can call getDisplayMedia on its opener.
  const ownerFrame = owner.webContents.mainFrame;
  const current = () =>
    registeredForScreenSharing(contents, origin) &&
    contents.mainFrame === frame &&
    !owner.isDestroyed() &&
    owner.webContents.mainFrame === ownerFrame &&
    (!viaPopup ||
      (origin === SLACK_ORIGIN &&
        registeredForScreenSharing(owner.webContents, origin) &&
        owner.webContents.session === contents.session &&
        owner.webContents.opener === frame));
  return current()
    ? { owner, current, frame, origin, app: origin === SLACK_ORIGIN ? "Slack" : "Google Meet" }
    : null;
}

type SharingContext = NonNullable<ReturnType<typeof sharingContext>>;

async function chooseSource(context: SharingContext, sources: Electron.DesktopCapturerSource[]) {
  const { promise, resolve } = Promise.withResolvers<Electron.Streams | null>();
  const cancel = () => resolve(null);
  const menu = Electron.Menu.buildFromTemplate([
    { label: `Share in ${context.app}`, enabled: false },
    ...sources.map((source) => ({
      label: source.id.startsWith("screen:")
        ? `Entire display · ${source.name}`
        : `Window · ${source.name}`,
      click: () => resolve({ video: source }),
    })),
    { type: "separator" },
    { label: "Cancel", click: cancel },
  ]);
  // macOS can drop a queued menu before presentation if its window closes.
  context.owner.once("closed", cancel);
  try {
    menu.popup({ window: context.owner, callback: cancel });
    return await promise;
  } finally {
    context.owner.off("closed", cancel);
  }
}

export function installDisplayCapture(
  session: Electron.Session,
  platform: NodeJS.Platform,
  supportsPicker: boolean,
) {
  let promptOpen = false;
  let explained = false;
  let approved: SharingContext | null = null;
  let useSystemPicker = supportsPicker;

  async function explainScreenAccess({ owner }: SharingContext) {
    if (platform !== "darwin" || explained) return;
    explained = true;
    const { response } = await Electron.dialog.showMessageBox(owner, {
      type: "info",
      message: `${FORK_APP_NAME} needs Screen Recording access to list your windows`,
      detail: `In System Settings, open Privacy & Security, then ${supportsPicker ? "Screen & System Audio Recording" : "Screen Recording"}. Add or enable ${FORK_APP_NAME}, then quit and reopen it.`,
      buttons: ["Open System Settings", "Cancel"],
      defaultId: 1,
      cancelId: 1,
    });
    if (response === 0) {
      await Electron.shell.openExternal(MAC_PERMISSION_SETTINGS_URLS["screen-recording"]);
    }
  }

  async function fallback(context: SharingContext) {
    const sources = await Electron.desktopCapturer
      .getSources({
        types: ["screen", "window"],
        thumbnailSize: { width: 0, height: 0 },
      })
      .catch(() => []);
    if (!context.current()) return null;
    if (Electron.systemPreferences.getMediaAccessStatus("screen") !== "granted") {
      await explainScreenAccess(context);
      return null;
    }
    if (sources.length === 0) {
      await Electron.dialog.showMessageBox(context.owner, {
        type: "info",
        message: "No screens or windows are available to share",
        detail: `Try again or open ${context.app} in Chrome to share your screen.`,
        buttons: ["OK"],
      });
      return null;
    }
    return chooseSource(context, sources);
  }

  const displayHandler: NonNullable<
    Parameters<Electron.Session["setDisplayMediaRequestHandler"]>[0]
  > = (request, callback) => {
    const context = approved;
    approved = null;
    if (
      !context ||
      !request.videoRequested ||
      request.frame !== context.frame ||
      !matchesOrigin(request.securityOrigin, context.origin) ||
      !context.current()
    ) {
      callback(null);
      return;
    }
    promptOpen = true;
    void fallback(context)
      .catch(() => null)
      .then((streams) => {
        promptOpen = false;
        callback(streams && context.current() ? streams : null);
      });
  };
  session.setDisplayMediaRequestHandler(displayHandler, { useSystemPicker });

  async function confirm(contents: Electron.WebContents) {
    const context = sharingContext(contents);
    if (!context) return null;
    const { owner, app } = context;
    const windowsSlack = platform === "win32" && context.origin === SLACK_ORIGIN;
    if (platform !== "darwin" && !windowsSlack) {
      if (!explained) {
        explained = true;
        await Electron.dialog.showMessageBox(owner, {
          type: "info",
          message: `Open ${app} in Chrome to share your screen on this device.`,
          buttons: ["OK"],
        });
      }
      return null;
    }
    if (!useSystemPicker) {
      const status = Electron.systemPreferences.getMediaAccessStatus("screen");
      if (status === "denied" || status === "restricted") {
        await explainScreenAccess(context);
        return null;
      }
      if (status === "granted") explained = false;
    }

    // Electron also uses this permission for legacy capture requests that skip the picker.
    const { response, checkboxChecked } = await Electron.dialog.showMessageBox(owner, {
      type: "question",
      message: `Allow ${app} to share your screen?`,
      ...(useSystemPicker && context.origin === SLACK_ORIGIN
        ? {
            detail: `If the macOS picker doesn’t open, try ${FORK_APP_NAME}’s list of windows and screens.`,
            checkboxLabel: `Use ${FORK_APP_NAME}’s list until restart`,
          }
        : {}),
      buttons: ["Allow Once", "Cancel"],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0 || !context.current()) return null;
    if (useSystemPicker && checkboxChecked) {
      if (Electron.systemPreferences.getMediaAccessStatus("screen") !== "granted") {
        await explainScreenAccess(context);
        return null;
      }
      // Electron can crash switching back to the system picker after a custom capture
      // (electron/electron#51571). Keep the user's choice for this session.
      session.setDisplayMediaRequestHandler(displayHandler, { useSystemPicker: false });
      useSystemPicker = false;
    }
    return context;
  }

  return (contents: Electron.WebContents, callback: (allowed: boolean) => void) => {
    if (promptOpen) {
      callback(false);
      return;
    }
    promptOpen = true;
    void confirm(contents)
      .catch(() => null)
      .then((context) => {
        promptOpen = false;
        // Electron 44 calls the display handler synchronously inside this callback, or
        // skips it for the system picker and legacy capture. Never carry consent forward.
        approved = context;
        try {
          callback(context !== null);
        } finally {
          approved = null;
        }
      });
  };
}
