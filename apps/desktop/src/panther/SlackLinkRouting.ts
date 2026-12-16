import type { ClientSettings } from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { workspaceLink } from "@t3tools/shared/panther/workspaceLink";
import type { ContextMenuParams, MenuItemConstructorOptions, WebContents } from "electron";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import { PANTHER_SLACK_LINK_CLICK_CHANNEL } from "./channels.ts";
import { isWorkspaceLinkHost, openWorkspaceLink, workspaceUrl } from "./WorkspaceLinks.ts";

type Destination = NonNullable<ClientSettings["pantherSlackLinkTarget"]>;
const SLACK_ORIGIN = "https://app.slack.com";
const CLICK_WINDOW_MS = 750;
const labels = {
  persistent: "Open in Persistent browser",
  chrome: "Open in Google Chrome",
} as const;

const linkMenus = new WeakMap<
  WebContents,
  (params: ContextMenuParams) => Promise<MenuItemConstructorOptions[]>
>();

export const defaultSlackLinkDestination = DesktopClientSettings.DesktopClientSettings.pipe(
  Effect.flatMap((settings) => settings.get.pipe(Effect.orElseSucceed(Option.none))),
  Effect.map(
    (settings): Destination => Option.getOrNull(settings)?.pantherSlackLinkTarget ?? "persistent",
  ),
);

export function otherSlackLinkDestination(destination: Destination): Destination {
  return destination === "persistent" ? "chrome" : "persistent";
}

export function slackLinkDestinationMenu(target: Destination) {
  return ([target, otherSlackLinkDestination(target)] as const).map((id) => ({
    id,
    label: `${labels[id]}${id === target ? " (default)" : " (⌘-click)"}`,
  }));
}

function externalSlackLink(raw: string) {
  const url = workspaceUrl(raw);
  if (
    !url ||
    url.hostname === "slack.com" ||
    url.hostname.endsWith(".slack.com") ||
    url.hostname === "meet.google.com" ||
    /\/(?:oauth2?|authorize|sso|saml|signin|sign-in|login)(?:\/|$)/i.test(url.pathname) ||
    workspaceLink(url)
  ) {
    return null;
  }
  return url;
}

function commitmentLink(raw: string) {
  const url = externalSlackLink(raw);
  return url?.origin === `https://${TITLECAT_ADMIN_HOSTNAME}` &&
    /^\/(?:title-commitments\/[\w-]+(?:\/[\w-]+)?|tc\/\d+|admin\/resources\/title-commitments\/\d+)\/?$/.test(
      url.pathname,
    )
    ? url
    : null;
}

function commitmentButtonAt(x: number, y: number) {
  const button = document.elementFromPoint(x, y)?.closest("button, [role=button]");
  if ((button?.getAttribute("aria-label") ?? button?.textContent)?.trim() !== "Open commitment")
    return null;
  const explicit = button?.getAttribute("data-url") ?? button?.getAttribute("data-href");
  if (explicit) return { explicit, links: [] };
  const message = button?.closest('[data-qa="message_container"], [data-msg-ts]');
  const card = button?.closest('[data-qa="message_attachment"], .c-message_attachment, .c-unfurl');
  const hrefs = (scope: Element | null | undefined) =>
    Array.from(scope?.querySelectorAll<HTMLAnchorElement>("a[href]") ?? [])
      .slice(0, 40)
      .map((link) => link.href);
  return { explicit: null, links: [hrefs(card), hrefs(message)] };
}

async function cardDestination(contents: WebContents, x: number, y: number) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  // Electron gives the menu position in window points. Hit testing uses CSS pixels.
  const zoom = contents.getZoomFactor();
  const code = `(${commitmentButtonAt.toString()})(${x / zoom}, ${y / zoom})`;
  const data: unknown = await contents.mainFrame.executeJavaScript(code, false).catch(() => null);
  if (!data || typeof data !== "object" || !("explicit" in data) || !("links" in data)) return null;
  if (typeof data.explicit === "string") return commitmentLink(data.explicit);
  if (!Array.isArray(data.links)) return null;
  // Kit uses the canonical message URL for both the card and the action.
  for (const group of data.links.slice(0, 2)) {
    if (!Array.isArray(group)) continue;
    const destinations = new Set<string>();
    for (const href of group.slice(0, 40)) {
      const link = typeof href === "string" ? commitmentLink(href) : null;
      if (link) {
        link.search = "";
        link.hash = "";
        destinations.add(link.href);
      }
    }
    if (destinations.size === 1) return URL.parse(destinations.values().next().value!);
    if (destinations.size > 1) return null;
  }
  return null;
}

export async function slackLinkMenuItems(contents: WebContents, params: ContextMenuParams) {
  return (await linkMenus.get(contents)?.(params)) ?? [];
}

export function attachSlackLinkRouting(
  contents: WebContents,
  platform: NodeJS.Platform,
  defaultDestination: () => Promise<Destination>,
  openChrome: (host: WebContents, link: URL) => void,
) {
  const workspace = () => {
    const host = contents.hostWebContents;
    if (contents.isDestroyed() || !isWorkspaceLinkHost(host, platform)) return null;
    const frame = contents.mainFrame;
    const page = URL.parse(frame.url);
    return !frame.detached &&
      frame.origin === SLACK_ORIGIN &&
      page &&
      /^\/client(?:\/|$)/.test(page.pathname)
      ? { frame, host, url: frame.url }
      : null;
  };
  const stillCurrent = (source: NonNullable<ReturnType<typeof workspace>>) => {
    const current = workspace();
    return (
      current?.frame === source.frame && current.url === source.url && current.host === source.host
    );
  };
  const open = (
    source: NonNullable<ReturnType<typeof workspace>>,
    link: URL,
    target: Destination,
  ) => {
    if (!stillCurrent(source)) return;
    if (target === "chrome") openChrome(source.host, link);
    else openWorkspaceLink(source.host, link.href, platform);
  };

  const openForClick = (
    source: NonNullable<ReturnType<typeof workspace>>,
    link: URL,
    command: boolean,
  ) => {
    void defaultDestination().then((target) =>
      open(source, link, command ? otherSlackLinkDestination(target) : target),
    );
  };
  let cardClick: {
    source: NonNullable<ReturnType<typeof workspace>>;
    time: number;
    command: boolean;
  } | null = null;
  contents.ipc.on(PANTHER_SLACK_LINK_CLICK_CHANNEL, (event, raw: unknown, command: unknown) => {
    const source = workspace();
    if (!source || event.senderFrame !== source.frame || typeof command !== "boolean") {
      event.returnValue = false;
      return;
    }
    cardClick = null;
    if (raw === null) {
      cardClick = { source, time: performance.now(), command };
      event.returnValue = false;
      return;
    }
    const link = typeof raw === "string" ? externalSlackLink(raw) : null;
    event.returnValue = !!link;
    if (link) openForClick(source, link, command);
  });

  linkMenus.set(contents, async (params) => {
    const source = workspace();
    if (!source || params.frame !== source.frame) return [];
    const link = params.linkURL
      ? externalSlackLink(params.linkURL)
      : await cardDestination(contents, params.x, params.y);
    if (!link || !stillCurrent(source)) return [];
    const target = await defaultDestination();
    if (!stillCurrent(source)) return [];
    return slackLinkDestinationMenu(target).map(({ id, label }) => ({
      label,
      click: () => open(source, link, id),
    }));
  });

  return (raw: string) => {
    const gesture = cardClick;
    cardClick = null;
    if (
      !gesture ||
      performance.now() - gesture.time > CLICK_WINDOW_MS ||
      !stillCurrent(gesture.source)
    )
      return false;
    const link = commitmentLink(raw);
    if (!link) return false;
    openForClick(gesture.source, link, gesture.command);
    return true;
  };
}
