import type { BrowserLinkContextAction, WorkBrowserSlackLinkRequest } from "@t3tools/contracts";
import { browserChoiceUrl, slackWorkspaceUrl } from "@t3tools/shared/panther/workspaceLink";

import { toastManager } from "../../components/ui/toast";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "../../contextMenuSource";

type LinkEvent = Pick<
  MouseEvent,
  | "defaultPrevented"
  | "isTrusted"
  | "button"
  | "ctrlKey"
  | "shiftKey"
  | "altKey"
  | "metaKey"
  | "clientX"
  | "clientY"
  | "type"
  | "detail"
  | "preventDefault"
  | "stopPropagation"
> & { readonly nativeEvent?: Event };

function sendBrowserLink(
  event: LinkEvent,
  href: string,
  action: WorkBrowserSlackLinkRequest["action"],
  onContextAction?: (action: BrowserLinkContextAction) => Promise<void>,
) {
  const browser = window.desktopBridge?.workBrowser;
  const open =
    browser?.openExternalWebLink ?? (slackWorkspaceUrl(href) ? browser?.openSlackLink : undefined);
  if (!open || event.defaultPrevented || !browserChoiceUrl(href)) return false;
  event.preventDefault();
  event.stopPropagation();
  void open({ url: href, action })
    .then(async (result) => {
      if (result === "unavailable") {
        toastManager.add({
          type: "error",
          title: "Couldn’t open Google Chrome",
          description: "Check that Google Chrome is installed on this device.",
        });
      } else if (result !== "opened" && result !== "cancelled") {
        await onContextAction?.(result);
      }
    })
    .catch(() => toastManager.add({ type: "error", title: "Couldn’t open the link" }));
  return true;
}

export function handleBrowserLinkClick(event: LinkEvent, href: string) {
  if (!event.isTrusted || event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey)
    return false;
  return sendBrowserLink(event, href, { type: "click", alternate: event.metaKey });
}

export function handleBrowserLinkMenu(
  event: LinkEvent,
  href: string,
  context?: {
    readonly actions: ReadonlyArray<BrowserLinkContextAction>;
    readonly select: (action: BrowserLinkContextAction) => Promise<void>;
  },
) {
  const source = contextMenuSourceOf(event);
  if (!event.isTrusted && source !== "keyboard") return false;
  const actions = context?.actions;
  return sendBrowserLink(
    event,
    href,
    {
      type: "menu",
      source,
      position: { x: event.clientX, y: event.clientY },
      ...(actions?.length ? { contextActions: actions } : {}),
    },
    context?.select,
  );
}

function externalAnchor(event: Event) {
  const link = event
    .composedPath()
    .find(
      (node): node is HTMLAnchorElement =>
        typeof node === "object" && node !== null && "tagName" in node && node.tagName === "A",
    );
  if (
    !link?.href ||
    link.hasAttribute("download") ||
    link.origin === link.ownerDocument.location?.origin
  )
    return null;
  return link;
}

export function installBrowserLinkRouting(doc: Document) {
  const route = (event: MouseEvent) => {
    const link = externalAnchor(event);
    if (link) handleBrowserLinkClick(event, link.href);
  };
  const alternate = (event: MouseEvent) => {
    if (event.metaKey) route(event);
  };
  const menu = (event: MouseEvent) => {
    const link = externalAnchor(event);
    if (link && !link.hasAttribute("data-browser-link-context"))
      handleBrowserLinkMenu(event, link.href);
  };
  const keyboard = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      !event.isTrusted ||
      (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))
    )
      return;
    const link = externalAnchor(event);
    if (link && browserChoiceUrl(link.href)) {
      openContextMenuFromKeyboard({
        key: event.key,
        shiftKey: event.shiftKey,
        currentTarget: link,
        preventDefault: () => event.preventDefault(),
      });
    }
  };
  doc.addEventListener("click", alternate, true);
  doc.addEventListener("click", route);
  doc.addEventListener("contextmenu", menu, true);
  doc.addEventListener("keydown", keyboard);
  return () => {
    doc.removeEventListener("click", alternate, true);
    doc.removeEventListener("click", route);
    doc.removeEventListener("contextmenu", menu, true);
    doc.removeEventListener("keydown", keyboard);
  };
}
