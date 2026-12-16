import { WorkBrowserSlackLinkRequest } from "@t3tools/contracts";
import { slackWorkspaceUrl } from "@t3tools/shared/panther/workspaceLink";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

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

export const openSlackMessageLink = DesktopIpc.makeIpcMethod({
  channel: PANTHER_OPEN_SLACK_LINK_CHANNEL,
  payload: WorkBrowserSlackLinkRequest,
  result: Schema.Literals(["opened", "unavailable", "cancelled"]),
  handler: Effect.fn("panther.openSlackMessageLink")(function* ({ url, action }, event) {
    const link = slackWorkspaceUrl(url);
    if (!link) return "cancelled";
    const { platform } = yield* DesktopEnvironment.DesktopEnvironment;
    const windows = yield* ElectronWindow.ElectronWindow;
    const host = Option.getOrNull(yield* windows.main)?.webContents;
    if (!isWorkspaceLinkHost(host, platform)) return "cancelled";
    const frame = host.mainFrame;
    const page = frame.url;
    if (frame !== event?.senderFrame || frame.detached) return "cancelled";

    const preferred = yield* defaultSlackLinkDestination;
    let destination: string | null;
    if (action.type === "menu") {
      const owner = Option.getOrNull(yield* windows.focusedMainOrFirst);
      if (!owner || owner.isDestroyed()) return "cancelled";
      const menu = yield* ElectronMenu.ElectronMenu;
      destination = Option.getOrNull(
        yield* menu.showContextMenu({
          window: owner,
          items: [...slackLinkDestinationMenu(preferred), { id: "copy", label: "Copy Link" }],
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
    if (destination === "copy") {
      const shell = yield* ElectronShell.ElectronShell;
      yield* shell.copyText(url);
    }
    return "cancelled";
  }),
});
