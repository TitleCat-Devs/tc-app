import { WorkBrowserLinkResult, WorkBrowserSlackLinkRequest } from "@t3tools/contracts";
import { browserChoiceUrl } from "@t3tools/shared/panther/workspaceLink";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import { PANTHER_OPEN_SLACK_LINK_CHANNEL } from "./channels.ts";
import {
  defaultSlackLinkDestination,
  otherSlackLinkDestination,
  slackLinkDestinationMenu,
} from "./SlackLinkRouting.ts";
import { launchGoogleChrome } from "./TitlecatChromeMenu.ts";
import { isWorkspaceLinkHost, openWorkspaceLink } from "./WorkspaceLinks.ts";

const contextActionLabels = {
  "open-in-preview": "Open in integrated browser",
  "link-to-thread": "Link to thread",
  "unlink-from-thread": "Unlink from thread",
} as const;

export const openSlackMessageLink = DesktopIpc.makeIpcMethod({
  channel: PANTHER_OPEN_SLACK_LINK_CHANNEL,
  payload: WorkBrowserSlackLinkRequest,
  result: WorkBrowserLinkResult,
  handler: Effect.fn("panther.openSlackMessageLink")(function* ({ url, action }, event) {
    const link = browserChoiceUrl(url);
    if (!link) return "cancelled";
    const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
    const windows = yield* ElectronWindow.ElectronWindow;
    const host = Option.getOrNull(yield* windows.main)?.webContents;
    if (!isWorkspaceLinkHost(host, platform)) return "cancelled";
    const frame = host.mainFrame;
    const page = frame.url;
    if (frame !== event?.senderFrame || frame.detached) return "cancelled";

    const preferred = yield* defaultSlackLinkDestination;
    const contextActions = action.type === "menu" ? [...new Set(action.contextActions)] : [];
    let destination: string | null;
    if (action.type === "menu") {
      const owner = Option.getOrNull(yield* windows.focusedMainOrFirst);
      if (!owner || owner.isDestroyed()) return "cancelled";
      const menu = yield* ElectronMenu.ElectronMenu;
      destination = Option.getOrNull(
        yield* menu.showContextMenu({
          window: owner,
          items: [
            ...slackLinkDestinationMenu(preferred),
            ...contextActions.map((id) => ({ id, label: contextActionLabels[id] })),
            { id: "copy", label: "Copy Link" },
          ],
          position: Option.some(action.position),
          source: Option.some(action.source),
        }),
      );
    } else {
      destination = action.alternate ? otherSlackLinkDestination(preferred) : preferred;
    }
    if (
      !isWorkspaceLinkHost(host, platform) ||
      host.mainFrame !== frame ||
      frame.detached ||
      frame.url !== page
    )
      return "cancelled";

    if (destination === "chrome") return yield* launchGoogleChrome(link.href);
    if (destination === "persistent")
      return openWorkspaceLink(host, link.href, platform, "persistent-browser")
        ? "opened"
        : "cancelled";
    const contextAction = contextActions.find((id) => id === destination);
    if (contextAction) return contextAction;
    if (destination === "copy") {
      const shell = yield* ElectronShell.ElectronShell;
      yield* shell.copyText(url);
    }
    return "cancelled";
  }),
});
