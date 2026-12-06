import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import {
  Building2Icon,
  CircleUserIcon,
  FolderKanbanIcon,
  LayersIcon,
  type LucideIcon,
  UsersIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../../components/ui/sidebar";
import { MY_ISSUES, useCrmMyIssues, useCrmProjects, useCrmViews } from "./crmData";

function GroupLabel({ children }: { readonly children: ReactNode }) {
  return (
    <h3 className="px-(--sidebar-row-content-inset) pt-1 pb-1.5 font-medium text-sidebar-muted-foreground text-xs">
      {children}
    </h3>
  );
}

function Count({ value }: { readonly value: number | undefined }) {
  if (!value) return null;
  return (
    <span className="shrink-0 text-sidebar-muted-foreground text-xs tabular-nums">{value}</span>
  );
}

type CrmListPath = "/crm/projects" | "/crm/companies" | "/crm/people";

/** The CRM's issue views and record lists in the app sidebar, beside the CRM pages. */
export function CrmSectionNav() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const view = useSearch({ strict: false, select: (search) => search.view });
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const myIssues = useCrmMyIssues();
  const views = useCrmViews();
  const projects = useCrmProjects();
  const onIssues = pathname === "/crm" || pathname === "/crm/";
  const selectedView = onIssues ? (typeof view === "string" ? view : MY_ISSUES) : null;

  const close = () => {
    if (isMobile) setOpenMobile(false);
  };
  const openView = (id: string) => {
    close();
    void navigate({ to: "/crm", search: id === MY_ISSUES ? {} : { view: id } });
  };
  const listRow = (to: CrmListPath, label: string, Icon: LucideIcon, count?: number) => {
    const active = pathname === to || pathname.startsWith(`${to}/`);
    return (
      <SidebarMenuItem key={to}>
        <SidebarMenuButton
          isActive={active}
          aria-current={active ? "page" : undefined}
          onClick={() => {
            close();
            void navigate({ to });
          }}
        >
          <Icon />
          <span className="min-w-0 flex-1 truncate">{label}</span>
          <Count value={count} />
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  return (
    <>
      <SidebarGroup>
        <GroupLabel>Issues</GroupLabel>
        <SidebarMenu aria-label="Issue views">
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={selectedView === MY_ISSUES}
              aria-current={selectedView === MY_ISSUES ? "page" : undefined}
              onClick={() => openView(MY_ISSUES)}
            >
              <CircleUserIcon />
              <span className="min-w-0 flex-1 truncate">My issues</span>
              <Count value={myIssues.status === "ready" ? myIssues.data.counts.open : undefined} />
            </SidebarMenuButton>
          </SidebarMenuItem>
          {views.status === "ready"
            ? views.data.map((saved) => (
                <SidebarMenuItem key={saved.id}>
                  <SidebarMenuButton
                    isActive={selectedView === saved.id}
                    aria-current={selectedView === saved.id ? "page" : undefined}
                    onClick={() => openView(saved.id)}
                  >
                    <LayersIcon />
                    <span className="min-w-0 flex-1 truncate">{saved.name}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))
            : null}
        </SidebarMenu>
      </SidebarGroup>
      <SidebarGroup>
        <GroupLabel>Records</GroupLabel>
        <SidebarMenu aria-label="CRM records">
          {listRow(
            "/crm/projects",
            "Projects",
            FolderKanbanIcon,
            projects.status === "ready" ? projects.data.length : undefined,
          )}
          {listRow("/crm/companies", "Companies", Building2Icon)}
          {listRow("/crm/people", "People", UsersIcon)}
        </SidebarMenu>
      </SidebarGroup>
    </>
  );
}
