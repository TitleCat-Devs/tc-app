import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as IpcChannels from "../ipc/channels.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import * as PreviewManager from "../preview/Manager.ts";
import { installGranolaCompanion } from "./GranolaCompanion.ts";

const MEET_HOST = "meet.google.com";
/** A meeting's own address, as opposed to Meet's landing page or `/new`. */
const MEETING_PATH = /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
/** Meetings get their own browser profile, so its extensions and screen sharing stay out of previews. */
const MEETING_BROWSER_SCOPE = "panther-meetings";

const parseMeetUrl = (raw: string): URL | null => {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.host === MEET_HOST ? url : null;
  } catch {
    return null;
  }
};

export const isMeetUrl = (raw: string): boolean => parseMeetUrl(raw) !== null;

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
  // Presenting uses the macOS 15+ picker; without it there is no picker to offer, so decline.
  session.setDisplayMediaRequestHandler((_request, callback) => callback({}), {
    useSystemPicker: true,
  });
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
  yield* prepareMeetingSession(session);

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
  channel: IpcChannels.PANTHER_OPEN_MEETING_CHANNEL,
  payload: Schema.String,
  result: Schema.NullOr(Schema.String),
  handler: openMeetingWindow,
});
