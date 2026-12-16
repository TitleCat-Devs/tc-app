import type { PantherChromeExtensionState } from "@t3tools/contracts";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as DesktopAppIdentity from "../app/DesktopAppIdentity.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import type { DesktopIpcInvokeEvent } from "../ipc/DesktopIpc.ts";
import { PANTHER_CHROME_EXTENSION_CHANNEL } from "./channels.ts";
import { readChromeExtension, updateChromeExtension } from "./ChromeExtensionFiles.ts";

const unavailable: PantherChromeExtensionState = { status: "unavailable" };

const update = Effect.fn("panther.chromeExtension.update")(function* (
  root: string,
  prepare: boolean,
) {
  return yield* Effect.promise(() => updateChromeExtension(root, prepare).catch(() => unavailable));
});

export const startChromeExtensionUpdates = Effect.fn("panther.chromeExtension.start")(function* (
  userDataPath: string,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  if (environment.platform !== "darwin" || environment.isDevelopment) return;
  const path = yield* Path.Path;
  yield* update(path.join(userDataPath, "chrome-extension"), false).pipe(
    Effect.repeat(Schedule.spaced("1 hour")),
    Effect.forkScoped,
  );
});

export const chromeExtensionSetup = {
  channel: PANTHER_CHROME_EXTENSION_CHANNEL,
  handler: Effect.fn("panther.chromeExtension.setup")(function* (
    action: unknown,
    event?: DesktopIpcInvokeEvent,
  ) {
    const env = yield* DesktopEnvironment.DesktopEnvironment;
    const frame = event?.senderFrame;
    if (
      env.platform !== "darwin" ||
      !Predicate.hasProperty(frame, "url") ||
      typeof frame.url !== "string" ||
      !frame.url.startsWith(getDesktopUrl(env.isDevelopment)) ||
      (env.isDevelopment &&
        !Option.exists(env.devServerUrl, (url) => isLocalLoopbackHost(url.hostname))) ||
      (action !== "status" && action !== "prepare" && action !== "open")
    )
      return unavailable;

    const identity = yield* DesktopAppIdentity.DesktopAppIdentity;
    const path = yield* Path.Path;
    const root = path.join(yield* identity.resolveUserDataPath, "chrome-extension");
    if (action === "prepare") return yield* update(root, true);
    const state = yield* Effect.promise(() => readChromeExtension(root));
    if (action === "open" && state.status === "ready") {
      const shell = yield* ElectronShell.ElectronShell;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      yield* spawner
        .exitCode(
          ChildProcess.make("/usr/bin/open", ["-b", "com.google.Chrome", "chrome://extensions/"]),
        )
        .pipe(Effect.ignore);
      yield* shell.showItemInFolder(state.directory);
    }
    return state;
  }),
};
