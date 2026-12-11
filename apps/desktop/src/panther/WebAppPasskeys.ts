import * as Electron from "electron";
import * as Effect from "effect/Effect";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as PreviewPasskeys from "../preview/Passkeys.ts";

const PASSKEY_BRIDGE_PRELOAD_ID = "panther-webauthn-bridge";
const PASSKEY_BRIDGE_PRELOAD_FILE = "web-app-passkey-bridge-preload.cjs";
const WEBAUTHN_DISABLE_PRELOAD_ID = "panther-webauthn-disable";
const WEBAUTHN_DISABLE_PRELOAD_FILE = "web-app-webauthn-disable-preload.cjs";

const preparedSessions = new WeakSet<Electron.Session>();
const bridgedSessions = new WeakSet<Electron.Session>();
const attachedWebContents = new WeakSet<Electron.WebContents>();
let bridgeListenerInstalled = false;

/**
 * Bridges WebAuthn to macOS AuthenticationServices on entitled builds, or hides Chromium's
 * non-functional WebAuthn API on unentitled macOS builds so Google/SSO doesn't hang on passkeys.
 */
export const prepareWebAppPasskeys = Effect.fn("panther.prepareWebAppPasskeys")(function* (
  session: Electron.Session,
) {
  if (preparedSessions.has(session)) return;
  preparedSessions.add(session);

  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const passkeys = yield* PreviewPasskeys.PreviewPasskeys;
  const preloadDir = environment.path.dirname(environment.preloadPath);

  if (passkeys.bridgeEnabled) {
    bridgedSessions.add(session);
    if (typeof session.registerPreloadScript === "function") {
      session.registerPreloadScript({
        id: PASSKEY_BRIDGE_PRELOAD_ID,
        type: "frame",
        filePath: environment.path.join(preloadDir, PASSKEY_BRIDGE_PRELOAD_FILE),
        matches: ["https://*/*"],
      });
    }
    if (!bridgeListenerInstalled) {
      bridgeListenerInstalled = true;
      Electron.app.on("web-contents-created", (_event, contents) => {
        if (
          contents.isDestroyed() ||
          !bridgedSessions.has(contents.session) ||
          attachedWebContents.has(contents)
        ) {
          return;
        }
        attachedWebContents.add(contents);
        const detach = passkeys.attachGuest(contents);
        contents.once("destroyed", () => {
          if (!contents.isDestroyed()) detach();
        });
      });
    }
    return;
  }

  if (environment.platform === "darwin" && typeof session.registerPreloadScript === "function") {
    session.registerPreloadScript({
      id: WEBAUTHN_DISABLE_PRELOAD_ID,
      type: "frame",
      filePath: environment.path.join(preloadDir, WEBAUTHN_DISABLE_PRELOAD_FILE),
      matches: ["https://*/*"],
    });
  }
});
