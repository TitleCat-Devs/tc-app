import { WorkBrowserAction } from "@t3tools/contracts";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../../electron/ElectronProtocol.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import type { DesktopIpcInvokeEvent } from "../../ipc/DesktopIpc.ts";
import * as PreviewPasskeys from "../../preview/Passkeys.ts";
import { PANTHER_WORK_BROWSER } from "../channels.ts";
import { WorkBrowser } from "./browser.ts";
import { getWorkProfile } from "./profile.ts";

const decode = Schema.decodeUnknownOption(
  Schema.Struct({ key: Schema.String, action: WorkBrowserAction }),
);
const browsers = new WeakMap<Electron.BrowserWindow, WorkBrowser>();
const observed = new WeakSet<Electron.BrowserWindow>();

function dispose(window: Electron.BrowserWindow) {
  browsers.get(window)?.dispose();
  browsers.delete(window);
}

export const workBrowserHandler = {
  channel: PANTHER_WORK_BROWSER,
  handler: Effect.fn("panther.workBrowser")(function* (
    raw: unknown,
    event?: DesktopIpcInvokeEvent,
  ) {
    const env = yield* DesktopEnvironment.DesktopEnvironment;
    const localDesktop = env.isPackaged
      ? !env.isDevelopment && Option.isNone(env.devServerUrl)
      : env.isDevelopment &&
        Option.exists(env.devServerUrl, (url) => isLocalLoopbackHost(url.hostname));
    if (env.platform !== "darwin" || !localDesktop) return false;
    const windows = yield* ElectronWindow.ElectronWindow;
    const window = Option.getOrNull(yield* windows.main);
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return false;
    const frame = window.webContents.mainFrame;
    if (
      !event ||
      event.sender.id !== window.webContents.id ||
      frame !== event.senderFrame ||
      frame.detached ||
      !frame.url.startsWith(getDesktopUrl(env.isDevelopment))
    )
      return false;
    const request = Option.getOrNull(decode(raw));
    if (!request || !request.key || request.key.length > 128) return false;
    const { key, action } = request;
    const current = browsers.get(window);
    if (action.type === "attach") {
      if (action.login !== null && (!action.login || action.login.length > 256)) return false;
      const profile = getWorkProfile(action.login, env.path.dirname(env.preloadPath));
      if (!observed.has(window)) {
        observed.add(window);
        const reset = () => dispose(window);
        window.once("closed", reset);
        window.webContents.on("render-process-gone", reset);
        window.webContents.on("did-start-navigation", (event) => {
          if (event.isMainFrame && !event.isSameDocument) reset();
        });
      }
      if (current?.profile === profile) current.adopt(key, action.setup);
      else {
        dispose(window);
        const passkeys = yield* PreviewPasskeys.PreviewPasskeys;
        // Keep Chromium WebAuthn available here. The ordinary web app fallback removes it
        // on unsigned builds and prevents password-manager extensions handling passkeys.
        passkeys.installSessionHandlers(profile.session);
        browsers.set(window, new WorkBrowser(window, profile, key));
      }
      return true;
    }
    if (!current) return false;
    if (action.type === "detach") {
      if (current.release(key)) dispose(window);
      return true;
    }
    return yield* Effect.promise(() => current.perform(key, action).catch(() => false));
  }),
};
