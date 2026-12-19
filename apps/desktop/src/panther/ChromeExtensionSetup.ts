import { PANTHER_CHROME_STORE_URL } from "@t3tools/shared/forkBrand";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import type { DesktopIpcInvokeEvent } from "../ipc/DesktopIpc.ts";
import { PANTHER_CHROME_EXTENSION_CHANNEL } from "./channels.ts";
import { launchGoogleChrome } from "./TitlecatChromeMenu.ts";

export const chromeExtensionSetup = {
  channel: PANTHER_CHROME_EXTENSION_CHANNEL,
  handler: Effect.fn("panther.chromeExtension.openStore")(function* (
    _: unknown,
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
        !Option.exists(env.devServerUrl, (url) => isLocalLoopbackHost(url.hostname)))
    )
      return false;

    return (yield* launchGoogleChrome(PANTHER_CHROME_STORE_URL)) === "opened";
  }),
};
