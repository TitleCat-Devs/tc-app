import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Electron from "electron";
import * as Effect from "effect/Effect";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { installDisplayCapture, isScreenSharingView } from "./WebAppDisplayCapture.ts";

export { registerScreenSharingView } from "./WebAppDisplayCapture.ts";

type MediaDevice = "camera" | "microphone";

const BASE_ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set([
  "clipboard-sanitized-write",
  "fullscreen",
  "pointerLock",
  "loopback-network",
]);

const TRUSTED_WEB_APP_PERMISSIONS: ReadonlySet<string> = new Set([
  ...BASE_ALLOWED_PERMISSIONS,
  "clipboard-read",
  "mediaKeySystem",
  "speaker-selection",
  "window-management",
]);

const installedSessions = new WeakSet<Electron.Session>();
const inflightMediaAccess = new Map<MediaDevice, Promise<boolean>>();

const parseOrigin = (rawUrl: string | undefined): URL | null => {
  if (!rawUrl) return null;
  const parsed = URL.parse(rawUrl);
  return parsed !== null && parsed.protocol === "https:" ? parsed : null;
};

const mediaDevicesFromRequest = (
  mediaTypes: ReadonlyArray<string> | undefined,
): ReadonlyArray<MediaDevice> => {
  const devices = new Set<MediaDevice>();
  for (const mediaType of mediaTypes ?? []) {
    if (mediaType === "audio") devices.add("microphone");
    else if (mediaType === "video") devices.add("camera");
  }
  return [...devices];
};

const isMacDeviceAvailableForCheck = (device: MediaDevice): boolean => {
  const status = Electron.systemPreferences.getMediaAccessStatus(device);
  // Electron's check handler is boolean; returning false on "not-determined" makes
  // navigator.permissions.query report "denied", preventing Slack/Meet from calling getUserMedia.
  return status !== "denied" && status !== "restricted";
};

const requestMacMediaDevice = (device: MediaDevice): Promise<boolean> => {
  const status = Electron.systemPreferences.getMediaAccessStatus(device);
  if (status === "granted") return Promise.resolve(true);
  if (status !== "not-determined") return Promise.resolve(false);
  const existing = inflightMediaAccess.get(device);
  if (existing !== undefined) return existing;
  const pending = Electron.systemPreferences
    .askForMediaAccess(device)
    .catch(() => false)
    .finally(() => {
      if (inflightMediaAccess.get(device) === pending) {
        inflightMediaAccess.delete(device);
      }
    });
  inflightMediaAccess.set(device, pending);
  return pending;
};

const ensureSystemMediaAccess = async (
  platform: NodeJS.Platform,
  devices: ReadonlyArray<MediaDevice>,
): Promise<ReadonlyArray<MediaDevice>> => {
  if (platform !== "darwin") return [];
  const results = await Promise.all(devices.map((device) => requestMacMediaDevice(device)));
  return devices.filter((_device, index) => !results[index]);
};

const hostWindowFor = (
  contents: Electron.WebContents | null,
): Electron.BrowserWindow | undefined => {
  if (contents === null || contents.isDestroyed()) return undefined;
  const host = contents.hostWebContents ?? contents;
  if (host.isDestroyed()) return undefined;
  return Electron.BrowserWindow.fromWebContents(host) ?? undefined;
};

const blockedDevicesMessage = (devices: ReadonlyArray<MediaDevice>): string =>
  devices.length === 2
    ? "macOS blocked Panther from using your camera and microphone"
    : devices[0] === "microphone"
      ? "macOS blocked Panther from using your microphone"
      : "macOS blocked Panther from using your camera";

export const isTrustedSlackMediaOrigin = (url: URL): boolean =>
  url.hostname === "app.slack.com" || url.hostname.endsWith(".slack.com");

export const isTrustedMeetMediaOrigin = (url: URL): boolean =>
  url.hostname === "meet.google.com" || url.hostname === "calendar.google.com";

/**
 * Grants Slack and Google Meet direct macOS media/speaker/display checks on their dedicated
 * sessions so huddles and calls can enumerate devices without Electron reporting them as denied.
 */
export const prepareWebAppPermissions = Effect.fn("panther.prepareWebAppPermissions")(function* (
  session: Electron.Session,
  isTrustedOrigin: (url: URL) => boolean,
) {
  if (installedSessions.has(session)) return;
  installedSessions.add(session);
  if (typeof session.setPermissionRequestHandler !== "function") return;

  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const platform = environment.platform;
  // Electron's native display picker starts with macOS 15 (Darwin 24).
  const supportsPicker =
    platform === "darwin" && Number.parseInt(yield* HostProcess.KernelRelease, 10) >= 24;
  let recoveryDialogOpen = false;
  const explainedDevices = new Set<MediaDevice>();
  const requestDisplayCapture = installDisplayCapture(session, platform, supportsPicker);

  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    // External protocol links (e.g. slack://) stay blocked; web links use setWindowOpenHandler.
    if (permission === "openExternal") {
      callback(false);
      return;
    }

    const originUrl =
      ("securityOrigin" in details && typeof details.securityOrigin === "string"
        ? details.securityOrigin
        : undefined) ?? details.requestingUrl;
    const url = parseOrigin(originUrl);
    const trusted = url !== null && isTrustedOrigin(url);
    const mediaTypes =
      "mediaTypes" in details && Array.isArray(details.mediaTypes) ? details.mediaTypes : undefined;

    // Electron 44 reports getDisplayMedia as media with an empty list. Electron 45+
    // reports display-capture, even when the display stream includes audio.
    if (permission === "display-capture" || (permission === "media" && mediaTypes?.length === 0)) {
      if (!trusted || !isScreenSharingView(webContents, url.origin, details)) {
        callback(false);
        return;
      }
      requestDisplayCapture(webContents, callback);
      return;
    }

    if (permission === "media") {
      const devices = mediaDevicesFromRequest(mediaTypes);
      if (!trusted || devices.length === 0) {
        callback(false);
        return;
      }
      void ensureSystemMediaAccess(platform, devices).then(
        (blocked) => {
          if (webContents.isDestroyed()) {
            callback(false);
            return;
          }
          for (const device of devices) {
            if (!blocked.includes(device)) explainedDevices.delete(device);
          }
          if (!recoveryDialogOpen && blocked.some((device) => !explainedDevices.has(device))) {
            recoveryDialogOpen = true;
            for (const device of blocked) explainedDevices.add(device);
            const owner = hostWindowFor(webContents);
            const messageOptions: Electron.MessageBoxOptions = {
              type: "info",
              buttons: ["OK"],
              message: blockedDevicesMessage(blocked),
              detail:
                "Allow Panther in System Settings › Privacy & Security, then restart Panther.",
            };
            void (
              owner
                ? Electron.dialog.showMessageBox(owner, messageOptions)
                : Electron.dialog.showMessageBox(messageOptions)
            )
              .catch(() => undefined)
              .finally(() => {
                recoveryDialogOpen = false;
              });
          }
          callback(blocked.length === 0);
        },
        () => callback(false),
      );
      return;
    }

    callback(
      trusted
        ? TRUSTED_WEB_APP_PERMISSIONS.has(permission)
        : BASE_ALLOWED_PERMISSIONS.has(permission),
    );
  });

  session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const url = parseOrigin(requestingOrigin);
    const trusted = url !== null && isTrustedOrigin(url);
    if (permission === "display-capture") {
      return trusted && isScreenSharingView(webContents, url.origin, details);
    }
    if (permission === "media") {
      if (!trusted) return false;
      if (platform !== "darwin") return true;
      const mediaType = details?.mediaType;
      if (mediaType === "audio") return isMacDeviceAvailableForCheck("microphone");
      if (mediaType === "video") return isMacDeviceAvailableForCheck("camera");
      // enumerateDevices() queries with mediaType "unknown" before revealing mic/camera labels.
      return isMacDeviceAvailableForCheck("microphone") || isMacDeviceAvailableForCheck("camera");
    }
    return trusted
      ? TRUSTED_WEB_APP_PERMISSIONS.has(permission)
      : BASE_ALLOWED_PERMISSIONS.has(permission);
  });
});
