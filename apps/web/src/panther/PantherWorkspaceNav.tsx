import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BriefcaseBusinessIcon,
  CalendarIcon,
  CatIcon,
  HashIcon,
  HouseIcon,
  MailIcon,
} from "lucide-react";

import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../components/ui/sidebar";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";

/** Panther's Workspace pages; `terms` also find them in the command palette. */
export const WORKSPACE_PAGES = [
  { to: "/home", label: "Home", Icon: HouseIcon, terms: ["today", "attention", "tasks"] },
  {
    to: "/crm",
    label: "CRM",
    Icon: BriefcaseBusinessIcon,
    terms: ["issues", "projects", "companies", "people", "customers", "drafts"],
  },
  { to: "/mail", label: "Mail", Icon: MailIcon, terms: ["email", "gmail", "inbox"] },
  {
    to: "/calendar",
    label: "Calendar",
    Icon: CalendarIcon,
    terms: ["events", "meetings", "schedule", "agenda"],
  },
  { to: "/slack", label: "Slack", Icon: HashIcon, terms: ["messages", "channels", "dms"] },
  { to: "/titlecat", label: "TitleCat", Icon: CatIcon, terms: ["website", "app", "admin"] },
] as const;

/** Panther's Workspace switcher: one row of icons at the top of the app sidebar. */
export function PantherWorkspaceNav() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, setOpenMobile } = useSidebarMobile();
  return (
    <SidebarMenu aria-label="Workspace" className="mb-1 flex-row items-center justify-between">
      {WORKSPACE_PAGES.map(({ to, label, Icon }) => (
        <SidebarMenuItem key={to} className="flex-1">
          <SharedTooltipTrigger
            label={label}
            render={
              <SidebarMenuButton
                aria-label={label}
                isActive={pathname === to || pathname.startsWith(`${to}/`)}
                className="justify-center"
                onClick={() => {
                  if (isMobile) setOpenMobile(false);
                  void navigate({ to });
                }}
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
