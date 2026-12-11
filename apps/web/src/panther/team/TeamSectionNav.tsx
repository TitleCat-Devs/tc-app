import { useLocation, useNavigate } from "@tanstack/react-router";
import { Building2Icon, UsersRoundIcon } from "lucide-react";

import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "../../components/ui/sidebar";
import { SectionNavLabel } from "../PantherNavParts";
import { useClosePageSidebar } from "../PantherPage";
import { useCrmTeams } from "./teamData";

/** The CRM sidebar's Teams group: every team's feed, then one per customer team. */
export function TeamSectionNav() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const closePageSidebar = useClosePageSidebar();
  const teams = useCrmTeams();

  const row = (key: string, label: string, companyId: string | null) => {
    const to = companyId === null ? "/crm/teams" : `/crm/teams/${companyId}`;
    const active = pathname === to || pathname === `${to}/`;
    const Icon = companyId === null ? UsersRoundIcon : Building2Icon;
    return (
      <SidebarMenuItem key={key}>
        <SidebarMenuButton
          isActive={active}
          aria-current={active ? "page" : undefined}
          onClick={() => {
            closePageSidebar();
            void (companyId === null
              ? navigate({ to: "/crm/teams" })
              : navigate({ to: "/crm/teams/$companyId", params: { companyId } }));
          }}
        >
          <Icon />
          <span className="min-w-0 flex-1 truncate">{label}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  return (
    <SidebarGroup>
      <SectionNavLabel>Teams</SectionNavLabel>
      <SidebarMenu aria-label="Team feeds">
        {row("all", "All teams", null)}
        {teams.status === "ready"
          ? teams.data.map((team) => row(team.companyId, team.name, team.companyId))
          : null}
      </SidebarMenu>
    </SidebarGroup>
  );
}
