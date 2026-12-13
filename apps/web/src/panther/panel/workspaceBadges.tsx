import { useLocation } from "@tanstack/react-router";
import { createContext, use, type ReactNode } from "react";

import { isElectron } from "../../env";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { useHomeUnseen } from "../home/homeData";
import { useMailUnseen } from "../mail/mailStore";
import { RecordInspectorHost } from "../records/RecordInspectorHost";
import { SlackHuddleNotifications } from "../slack/SlackHuddleNotifications";
import { useSlackState } from "../slack/slackStore";
import { usePantherWebviewStore } from "../webview/pantherWebviewStore";
import { parseHrefParts } from "./pantherRouter";
import type { PantherSectionId } from "./pantherSurface";
import { useActiveThreadRef } from "./useActiveThreadRef";

const Badges = createContext<Partial<Record<PantherSectionId, string>>>({});

export function useWorkspaceBadges() {
  return use(Badges);
}

/** The rail, drawer and tab strip share a single observer and acknowledgement. */
export function WorkspaceBadges({ children }: { readonly children: ReactNode }) {
  const thread = useActiveThreadRef();
  const href = useLocation({ select: (location) => location.href });
  const panel = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, thread),
  );
  const { pathname, searchParams } = parseHrefParts(panel?.kind === "panther" ? panel.href : href);
  const view = searchParams.get("view");
  const needs =
    pathname === "/home" && (!view || view === "needs") && !searchParams.get("q")?.trim();
  const home = useHomeUnseen(needs);
  const mail = useMailUnseen(pathname === "/mail" || pathname.startsWith("/mail/"));
  const slackTeam = usePantherWebviewStore((state) => state.unreadSlackTeam);
  const slack = useSlackState((state) => !!slackTeam && slackTeam === state.verifiedTeam);
  return (
    <Badges
      value={{
        ...(home ? { home: "New requests" } : {}),
        ...(mail ? { mail: "New mail" } : {}),
        ...(slack ? { slack: "Unread Slack notifications" } : {}),
      }}
    >
      {isElectron && window.desktopBridge?.getSlackWebviewConfig ? (
        <SlackHuddleNotifications />
      ) : null}
      <RecordInspectorHost />
      {children}
    </Badges>
  );
}

export function PantherTabBadge({ section }: { readonly section: PantherSectionId }) {
  const label = useWorkspaceBadges()[section];
  if (!label) return null;
  return (
    <span className="ms-2 size-2 shrink-0 rounded-full bg-info-foreground">
      <span className="sr-only">, {label}</span>
    </span>
  );
}
