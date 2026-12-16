// oxlint-disable effecttsgo/node-builtin-import -- Launch Services accepts a bundle ID and a URL without a shell.
import * as NodeChildProcess from "node:child_process";

import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import { getDesktopUrl } from "../electron/ElectronProtocol.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import type { DesktopIpcInvokeEvent } from "../ipc/DesktopIpc.ts";
import { PANTHER_TITLECAT_CHROME_MENU_CHANNEL } from "./channels.ts";
import { titlecatChromeRecord } from "./TitlecatChromeBridge.ts";

const extensionListing =
  "https://chromewebstore.google.com/detail/titlecat/apahoieffagkmfloihfbapplcoeihfhn";

export function launchGoogleChrome(url: string) {
  return Effect.callback<"opened" | "unavailable">((resume) => {
    NodeChildProcess.execFile(
      "/usr/bin/open",
      ["-b", "com.google.Chrome", url],
      { env: {}, timeout: 10_000 },
      (error) => resume(Effect.succeed(error ? "unavailable" : "opened")),
    );
  });
}

function recordUrl({ kind, id }: NonNullable<ReturnType<typeof titlecatChromeRecord>>) {
  const origin = `https://${TITLECAT_ADMIN_HOSTNAME}`;
  if (kind === "commitment") return `${origin}/title-commitments/${id}`;
  return id.includes("-")
    ? `${origin}/title-search/orders/${id}`
    : `${origin}/admin/resources/property-search-orders/${id}`;
}

export const showTitlecatChromeMenu = {
  channel: PANTHER_TITLECAT_CHROME_MENU_CHANNEL,
  handler: Effect.fn("panther.showTitlecatChromeMenu")(function* (
    raw: unknown,
    event?: DesktopIpcInvokeEvent,
  ) {
    const record = titlecatChromeRecord(raw);
    const env = yield* DesktopEnvironment.DesktopEnvironment;
    if (
      !record ||
      env.platform !== "darwin" ||
      (env.isDevelopment &&
        !Option.exists(env.devServerUrl, (url) => isLocalLoopbackHost(url.hostname)))
    ) {
      return "cancelled";
    }

    const windows = yield* ElectronWindow.ElectronWindow;
    const window = Option.getOrNull(yield* windows.main);
    if (!window) return "cancelled";
    const frame = window.webContents.mainFrame;
    const current = () =>
      !window.isDestroyed() &&
      window.isFocused() &&
      !window.webContents.isDestroyed() &&
      window.webContents.mainFrame === frame &&
      !frame.detached &&
      frame.url.startsWith(getDesktopUrl(env.isDevelopment));
    if (frame !== event?.senderFrame || !current()) return "cancelled";

    // The renderer can request this menu, but only the local native selection launches Chrome.
    const menu = yield* ElectronMenu.ElectronMenu;
    const choice = Option.getOrNull(
      yield* menu.showContextMenu({
        window,
        items: [
          { id: "record", label: "Open in Chrome" },
          { id: "extension", label: "Get the TitleCat extension", detail: "Chrome Web Store" },
        ],
        position: Option.none(),
        source: Option.none(),
      }),
    );
    if ((choice !== "record" && choice !== "extension") || !current()) return "cancelled";
    return yield* launchGoogleChrome(choice === "record" ? recordUrl(record) : extensionListing);
  }),
};
