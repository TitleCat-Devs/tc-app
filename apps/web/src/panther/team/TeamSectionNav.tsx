import { ActivityIcon, Building2Icon } from "lucide-react";
import { useState } from "react";

import { Input } from "../../components/ui/input";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "../../components/ui/sidebar";
import { usePantherLocation, usePantherNavigate } from "../panel/pantherRouter";
import { SectionNavLabel } from "../PantherNavParts";
import { useClosePageSidebar } from "../PantherPage";
import { useCrmTeams } from "./teamData";

export function TeamSectionNav() {
  const { pathname } = usePantherLocation();
  const active = pathname === "/crm/teams" || pathname === "/crm/teams/";
  const navigate = usePantherNavigate();
  const closePageSidebar = useClosePageSidebar();
  return (
    <SidebarGroup>
      <SectionNavLabel>Activity</SectionNavLabel>
      <SidebarMenu aria-label="Activity feeds">
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={active}
            aria-current={active ? "page" : undefined}
            onClick={() => {
              closePageSidebar();
              void navigate({ to: "/crm/teams" });
            }}
          >
            <ActivityIcon />
            <span className="min-w-0 flex-1 truncate">All activity</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
      {active || pathname.startsWith("/crm/teams/") ? <CustomerFeeds /> : null}
    </SidebarGroup>
  );
}

// The full customer directory can be large. Load it only when browsing activity.
function CustomerFeeds() {
  const navigate = usePantherNavigate();
  const { pathname } = usePantherLocation();
  const closePageSidebar = useClosePageSidebar();
  const teams = useCrmTeams();
  const [query, setQuery] = useState("");
  if (teams.status !== "ready" || !teams.data.length) return null;
  const matches = teams.data.filter((team) =>
    team.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="my-2 px-1">
        <Input
          size="sm"
          type="search"
          aria-label="Filter customers"
          value={query}
          placeholder="Filter customers"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <SidebarMenu aria-label="Customer feeds">
        {matches.map(({ companyId, name }) => {
          const active = pathname === `/crm/teams/${companyId}`;
          return (
            <SidebarMenuItem key={companyId}>
              <SidebarMenuButton
                isActive={active}
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  closePageSidebar();
                  void navigate({ to: "/crm/teams/$companyId", params: { companyId } });
                }}
              >
                <Building2Icon />
                <span className="min-w-0 flex-1 truncate">{name}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
      {!matches.length ? (
        <span className="px-2 text-xs text-muted-foreground">No matching customers.</span>
      ) : null}
    </>
  );
}
