import type { WebContents } from "electron";
import { FORK_DEV_URL_SCHEME, FORK_URL_SCHEME } from "@t3tools/shared/forkBrand";
import { PANTHER_OPEN_WEB_LINK } from "./channels.ts";

export function workspaceUrl(value: string) {
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.href.length > 8192)
    return null;
  const target =
    url.origin === "https://slack-redir.net" && url.pathname === "/link"
      ? url.searchParams.get("url")
      : (url.origin === "https://www.google.com" || url.origin === "https://calendar.google.com") &&
          url.pathname === "/url"
        ? (url.searchParams.get("q") ?? url.searchParams.get("url"))
        : undefined;
  if (target === undefined) return url;
  const destination = target && URL.parse(target);
  return destination &&
    destination.protocol === "https:" &&
    !destination.username &&
    !destination.password
    ? destination
    : null;
}

export function openWorkspaceLink(
  host: WebContents | null | undefined,
  target: string,
  platform: NodeJS.Platform,
) {
  if (platform !== "darwin" || !host || host.isDestroyed()) return false;
  const page = host.getURL();
  if (![FORK_URL_SCHEME, FORK_DEV_URL_SCHEME].some((scheme) => page.startsWith(scheme + "://app/")))
    return false;
  const url = workspaceUrl(target);
  // Authorization callbacks need the browser where the sign-in flow began.
  if (!url || /\/(?:oauth2?|authorize)(?:\/|$)/i.test(url.pathname)) return false;
  host.send(PANTHER_OPEN_WEB_LINK, url.href);
  return true;
}
