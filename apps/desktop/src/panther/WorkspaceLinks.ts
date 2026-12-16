import type { WebContents } from "electron";
import { FORK_DEV_URL_SCHEME, FORK_URL_SCHEME } from "@t3tools/shared/forkBrand";
import { workspaceUrl } from "@t3tools/shared/panther/workspaceLink";
import { PANTHER_OPEN_WEB_LINK } from "./channels.ts";

export { workspaceUrl };

export function isWorkspaceLinkHost(
  host: WebContents | null | undefined,
  platform: NodeJS.Platform,
): host is WebContents {
  if (platform !== "darwin" || !host || host.isDestroyed()) return false;
  const page = host.getURL();
  return [FORK_URL_SCHEME, FORK_DEV_URL_SCHEME].some((scheme) =>
    page.startsWith(scheme + "://app/"),
  );
}

export function openWorkspaceLink(
  host: WebContents | null | undefined,
  target: string,
  platform: NodeJS.Platform,
  destination?: "persistent-browser",
) {
  if (!isWorkspaceLinkHost(host, platform)) return false;
  const url = workspaceUrl(target);
  // Authorization callbacks need the browser where the sign-in flow began.
  if (!url || /\/(?:oauth2?|authorize)(?:\/|$)/i.test(url.pathname)) return false;
  if (destination) host.send(PANTHER_OPEN_WEB_LINK, url.href, destination);
  else host.send(PANTHER_OPEN_WEB_LINK, url.href);
  return true;
}
