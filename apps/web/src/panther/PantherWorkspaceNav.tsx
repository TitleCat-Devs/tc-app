import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BriefcaseBusinessIcon,
  CalendarIcon,
  CatIcon,
  HashIcon,
  HouseIcon,
  MailIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useEffectEvent } from "react";

import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../components/ui/sidebar";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useCalendarUnseen } from "./calendar/calendarStore";
import { useHomeUnseen } from "./home/homeData";
import { useMailUnseen } from "./mail/mailStore";
import { useSlackUnread } from "./slack/slackStore";
import { registerWorkspaceShortcuts, workspaceShortcutLabel } from "./workspaceShortcuts";

/**
 * Panther's Workspace pages, in tab-bar order. `command` is the keybinding that jumps to each after
 * "g"; `terms` also find them in the command palette.
 */
export const WORKSPACE_PAGES = [
  {
    to: "/home",
    label: "Home",
    Icon: HouseIcon,
    command: "panther.go.home",
    terms: ["today", "attention", "tasks"],
  },
  {
    to: "/crm",
    label: "CRM",
    Icon: BriefcaseBusinessIcon,
    command: "panther.go.crm",
    terms: ["issues", "projects", "companies", "people", "customers", "drafts"],
  },
  {
    to: "/mail",
    label: "Mail",
    Icon: MailIcon,
    command: "panther.go.mail",
    terms: ["email", "gmail", "inbox"],
  },
  {
    to: "/calendar",
    label: "Calendar",
    Icon: CalendarIcon,
    command: "panther.go.calendar",
    terms: ["events", "meetings", "schedule", "agenda"],
  },
  {
    to: "/slack",
    label: "Slack",
    Icon: HashIcon,
    command: "panther.go.slack",
    terms: ["messages", "channels", "dms"],
  },
  {
    to: "/titlecat",
    label: "TitleCat",
    Icon: CatIcon,
    command: "panther.go.titlecat",
    terms: ["website", "app", "admin"],
  },
] as const;

export type WorkspacePagePath = (typeof WORKSPACE_PAGES)[number]["to"];

const isAt = (pathname: string, to: WorkspacePagePath) =>
  pathname === to || pathname.startsWith(`${to}/`);

export const isWorkspacePagePath = (pathname: string) =>
  WORKSPACE_PAGES.some(({ to }) => isAt(pathname, to));

/** What each section's dot says to screen readers. CRM has no cheap "new" signal, so no dot. */
const UNSEEN_LABELS: Partial<Record<WorkspacePagePath, string>> = {
  "/home": "new attention items",
  "/mail": "new mail",
  "/calendar": "new invitations",
  "/slack": "unread",
};

/** Sections with something the user hasn't seen. Being on a section marks it seen. */
function useUnseenSections(pathname: string): Partial<Record<WorkspacePagePath, boolean>> {
  return {
    "/home": useHomeUnseen(isAt(pathname, "/home")),
    "/mail": useMailUnseen(isAt(pathname, "/mail")),
    "/calendar": useCalendarUnseen(isAt(pathname, "/calendar")),
    "/slack": useSlackUnread(),
  };
}

/** Panther's Workspace switcher: one row of icons at the top of the app sidebar. */
export function PantherWorkspaceNav() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const go = (to: WorkspacePagePath) => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to });
  };
  const goFromShortcut = useEffectEvent(go);
  const unseen = useUnseenSections(pathname);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the "g then letter" jumps listen on the window
  useEffect(() => registerWorkspaceShortcuts(WORKSPACE_PAGES, (tab) => goFromShortcut(tab.to)), []);

  return (
    <SidebarMenu aria-label="Workspace" className="mb-1 flex-row items-center justify-between">
      {WORKSPACE_PAGES.map(({ to, label, Icon, command }) => {
        const active = isAt(pathname, to);
        const shortcut = workspaceShortcutLabel(keybindings, command);
        const dot = !active && unseen[to] === true;
        return (
          <SidebarMenuItem key={to} className="flex-1">
            <SharedTooltipTrigger
              label={shortcut ? `${label} (${shortcut})` : label}
              render={
                <SidebarMenuButton
                  aria-label={dot ? `${label}, ${UNSEEN_LABELS[to]}` : label}
                  isActive={active}
                  className="relative justify-center"
                  onClick={() => go(to)}
                >
                  <Icon />
                  {dot ? (
                    <span
                      aria-hidden
                      className="absolute top-[calc(50%-10px)] left-[calc(50%+4px)] size-1.5 rounded-full bg-info"
                    />
                  ) : null}
                </SidebarMenuButton>
              }
            />
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}
