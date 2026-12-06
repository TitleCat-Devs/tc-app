import { useLocation, useNavigate } from "@tanstack/react-router";
import { CalendarIcon, HashIcon, HouseIcon, MailIcon } from "lucide-react";

import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../components/ui/sidebar";

const WORKSPACE_PAGES = [
  { to: "/home", label: "Home", Icon: HouseIcon },
  { to: "/mail", label: "Mail", Icon: MailIcon },
  { to: "/calendar", label: "Calendar", Icon: CalendarIcon },
  { to: "/slack", label: "Slack", Icon: HashIcon },
] as const;

const SECTION_PATHS = ["/mail", "/calendar", "/slack"];

/** Panther's Workspace switcher at the top of the app sidebar. */
export function PantherWorkspaceNav() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, setOpenMobile } = useSidebarMobile();
  return (
    <SidebarMenu
      aria-label="Workspace"
      className="mb-2"
      data-panther-section-active={
        SECTION_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`)) ||
        undefined
      }
    >
      {WORKSPACE_PAGES.map(({ to, label, Icon }) => (
        <SidebarMenuItem key={to}>
          <SidebarMenuButton
            isActive={pathname === to || pathname.startsWith(`${to}/`)}
            onClick={() => {
              if (isMobile) setOpenMobile(false);
              void navigate({ to });
            }}
          >
            <Icon />
            <span>{label}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );
}
