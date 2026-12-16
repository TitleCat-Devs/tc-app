import type { ScopedThreadRef } from "@t3tools/contracts";
import { slackWorkspaceUrl, workspaceLink } from "@t3tools/shared/panther/workspaceLink";
import { useRouter } from "@tanstack/react-router";
import { useEffectEvent, useLayoutEffect } from "react";
import { useRightPanelStore } from "../../rightPanelStore";
import { titlecatSiteUrl } from "../records/recordLinks";
import { slackPermalinkPath } from "../slack/slackRoute";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import {
  activatePantherWebview,
  pantherWebviewLoadUrl,
  usePantherWebviewStore,
} from "../webview/pantherWebviewStore";
import { openTitlecatBrowserTab, visitWorkSite } from "./openWorkspaceTab";
import { useActiveThreadRef } from "./useActiveThreadRef";
import { workspaceLocation } from "./workspaceNavigation";

export function useWorkspaceLinks(owner: ScopedThreadRef | null, standalone: boolean) {
  const thread = useActiveThreadRef();
  const router = useRouter();
  const open = useEffectEvent((address: string, destination?: "persistent-browser") => {
    const url = URL.parse(address);
    const ref = standalone ? owner : (thread ?? owner);
    if (!ref || !titlecatSessionId() || url?.protocol !== "https:" || url.username || url.password)
      return;
    const target = destination === "persistent-browser" ? null : workspaceLink(url);
    if (target) {
      const { section } = target;
      const slack = section === "slack" ? (slackWorkspaceUrl(address) ?? url) : null;
      const permalink = slack && slackPermalinkPath(slack);
      if (!permalink && (section === "calendar" || section === "slack")) {
        const destination = slack?.href ?? url.href;
        if (usePantherWebviewStore.getState().activated[section])
          pantherWebviewLoadUrl(section, destination);
        else activatePantherWebview(section, destination);
      }
      useRightPanelStore
        .getState()
        .openPanther(ref, permalink ? { ...target, href: permalink } : target);
    } else if (titlecatSiteUrl(address)) {
      openTitlecatBrowserTab(ref, { url: address, reuseExisting: true });
    } else {
      visitWorkSite(ref, address);
    }
    if (!standalone && !thread) void router.navigate(workspaceLocation(ref));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- route native guest links only while the signed-in workspace is mounted
  useLayoutEffect(() => window.desktopBridge?.workBrowser?.onLink?.(open), []);
}
