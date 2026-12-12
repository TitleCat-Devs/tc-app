import {
  Building2Icon,
  CircleUserIcon,
  ListChecksIcon,
  FolderKanbanIcon,
  LayersIcon,
  type LucideIcon,
  UsersIcon,
} from "lucide-react";

import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "../../components/ui/sidebar";
import { usePantherLocation, usePantherNavigate } from "../panel/pantherRouter";
import { SectionNavLabel } from "../PantherNavParts";
import { useClosePageSidebar } from "../PantherPage";
import { TeamSectionNav } from "../team/TeamSectionNav";
import { MY_ISSUES, useCrmViews } from "./crmData";

type CrmListPath = "/crm/projects" | "/crm/companies" | "/crm/people";

/** The CRM's issue views and record lists inside CRM pages. */
export function CrmSectionNav() {
  const navigate = usePantherNavigate();
  const { pathname, searchParams } = usePantherLocation();
  const view = searchParams.get("view");
  const closePageSidebar = useClosePageSidebar();
  const views = useCrmViews();
  const onIssues = pathname === "/crm" || pathname === "/crm/";
  const selectedView = onIssues ? view || MY_ISSUES : null;

  const openView = (id: string) => {
    closePageSidebar();
    void navigate({ to: "/crm", search: id === MY_ISSUES ? {} : { view: id } });
  };
  const listRow = (to: CrmListPath, label: string, Icon: LucideIcon) => {
    const active = pathname === to || pathname.startsWith(`${to}/`);
    return (
      <SidebarMenuItem key={to}>
        <SidebarMenuButton
          isActive={active}
          aria-current={active ? "page" : undefined}
          onClick={() => {
            closePageSidebar();
            void navigate({ to });
          }}
        >
          <Icon />
          <span className="min-w-0 flex-1 truncate">{label}</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  return (
    <>
      <SidebarGroup>
        <SectionNavLabel>Issues</SectionNavLabel>
        <SidebarMenu aria-label="Issue views">
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={selectedView === MY_ISSUES}
              aria-current={selectedView === MY_ISSUES ? "page" : undefined}
              onClick={() => openView(MY_ISSUES)}
            >
              <CircleUserIcon />
              <span className="min-w-0 flex-1 truncate">My issues</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={selectedView === "all"}
              aria-current={selectedView === "all" ? "page" : undefined}
              onClick={() => openView("all")}
            >
              <ListChecksIcon />
              <span className="min-w-0 flex-1 truncate">All issues</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>
      <SidebarGroup>
        <SectionNavLabel>Records</SectionNavLabel>
        <SidebarMenu aria-label="CRM records">
          {listRow("/crm/projects", "Projects", FolderKanbanIcon)}
          {listRow("/crm/companies", "Companies", Building2Icon)}
          {listRow("/crm/people", "People", UsersIcon)}
        </SidebarMenu>
      </SidebarGroup>
      {["My views", "Shared views"].map((label) => {
        const savedViews =
          views.status === "ready"
            ? views.data.filter((item) => item.shared === (label === "Shared views"))
            : [];
        if (savedViews.length === 0) return null;
        return (
          <SidebarGroup key={label}>
            <SectionNavLabel>{label}</SectionNavLabel>
            <SidebarMenu aria-label={label}>
              {savedViews.map((saved) => (
                <SidebarMenuItem key={saved.id}>
                  <SidebarMenuButton
                    isActive={selectedView === saved.id}
                    aria-current={selectedView === saved.id ? "page" : undefined}
                    onClick={() => openView(saved.id)}
                    title={saved.shared ? `${saved.name} · ${saved.owner}` : saved.name}
                  >
                    <LayersIcon />
                    <span className="min-w-0 flex-1 truncate">{saved.name}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        );
      })}
      <TeamSectionNav />
    </>
  );
}
