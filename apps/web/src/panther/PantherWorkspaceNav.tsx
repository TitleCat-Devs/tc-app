import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BriefcaseBusinessIcon,
  CalendarIcon,
  CatIcon,
  HashIcon,
  HouseIcon,
  MailIcon,
} from "lucide-react";
import { useEffect, useEffectEvent } from "react";

import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../components/ui/sidebar";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { registerWorkspaceShortcuts, workspaceShortcutLabel } from "./workspaceShortcuts";

/** The Workspace tabs, in tab-bar order; `key` is the letter after "g" that jumps to each. */
const WORKSPACE_TABS = [
  { to: "/home", label: "Home", Icon: HouseIcon, key: "h", terms: ["today", "attention", "tasks"] },
  {
    to: "/crm",
    label: "CRM",
    Icon: BriefcaseBusinessIcon,
    key: "c",
    terms: ["issues", "projects", "companies", "people", "customers", "drafts"],
  },
  { to: "/mail", label: "Mail", Icon: MailIcon, key: "m", terms: ["email", "gmail", "inbox"] },
  {
    to: "/calendar",
    label: "Calendar",
    Icon: CalendarIcon,
    key: "k",
    terms: ["events", "meetings", "schedule", "agenda"],
  },
  {
    to: "/slack",
    label: "Slack",
    Icon: HashIcon,
    key: "s",
    terms: ["messages", "channels", "dms"],
  },
] as const;

type WorkspaceTabPath = (typeof WORKSPACE_TABS)[number]["to"];

/** Panther's Workspace pages; `terms` also find them in the command palette. */
export const WORKSPACE_PAGES = [
  ...WORKSPACE_TABS,
  // Not a tab: the web build can only link out. The account menu and the palette open it.
  { to: "/titlecat", label: "TitleCat", Icon: CatIcon, terms: ["website", "app", "admin"] },
] as const;

/** Panther's Workspace switcher: one row of icons at the top of the app sidebar. */
export function PantherWorkspaceNav() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const go = (to: WorkspaceTabPath) => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to });
  };
  const goFromShortcut = useEffectEvent(go);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the "g then letter" jumps listen on the window
  useEffect(() => registerWorkspaceShortcuts(WORKSPACE_TABS, (tab) => goFromShortcut(tab.to)), []);

  return (
    <SidebarMenu aria-label="Workspace" className="mb-1 flex-row items-center justify-between">
      {WORKSPACE_TABS.map(({ to, label, Icon, key }) => (
        <SidebarMenuItem key={to} className="flex-1">
          <SharedTooltipTrigger
            label={`${label} (${workspaceShortcutLabel(key)})`}
            render={
              <SidebarMenuButton
                aria-label={label}
                isActive={pathname === to || pathname.startsWith(`${to}/`)}
                className="justify-center"
                onClick={() => go(to)}
              >
                <Icon />
              </SidebarMenuButton>
            }
          />
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );
}
