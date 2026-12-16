import type { WorkBrowserSlackLinkRequest } from "@t3tools/contracts";
import { slackWorkspaceUrl } from "@t3tools/shared/panther/workspaceLink";
import type { MouseEvent } from "react";

import { toastManager } from "../../components/ui/toast";
import { contextMenuSourceOf } from "../../contextMenuSource";

function sendSlackLink(
  event: MouseEvent<HTMLAnchorElement>,
  href: string,
  action: WorkBrowserSlackLinkRequest["action"],
) {
  const open = window.desktopBridge?.workBrowser?.openSlackLink;
  if (!open || event.defaultPrevented || !slackWorkspaceUrl(href)) return false;
  event.preventDefault();
  event.stopPropagation();
  void open({ url: href, action }).then(
    (result) => {
      if (result === "unavailable") {
        toastManager.add({
          type: "error",
          title: "Couldn’t open Google Chrome",
          description: "Check that Google Chrome is installed on this device.",
        });
      }
    },
    () => toastManager.add({ type: "error", title: "Couldn’t open the Slack link" }),
  );
  return true;
}

export function handleSlackMessageLinkClick(event: MouseEvent<HTMLAnchorElement>, href: string) {
  if (!event.isTrusted || event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey)
    return false;
  return sendSlackLink(event, href, { type: "click", alternate: event.metaKey });
}

export function handleSlackMessageLinkMenu(event: MouseEvent<HTMLAnchorElement>, href: string) {
  const source = contextMenuSourceOf(event);
  if (!event.isTrusted && source !== "keyboard") return false;
  return sendSlackLink(event, href, {
    type: "menu",
    source,
    position: { x: event.clientX, y: event.clientY },
  });
}
