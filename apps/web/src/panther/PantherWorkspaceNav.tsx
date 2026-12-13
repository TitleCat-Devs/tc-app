import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BriefcaseBusinessIcon,
  CalendarIcon,
  CatIcon,
  HashIcon,
  HouseIcon,
  MailIcon,
  NotebookTextIcon,
  UsersRoundIcon,
  SearchIcon,
  SquarePenIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

import {
  SidebarMenu,
  SidebarMenuItem,
  useSidebarMobile,
  useSidebarVisibility,
} from "../components/ui/sidebar";
import { openCommandPalette } from "../commandPaletteBus";
import { SidebarUtilityMenu } from "../components/sidebar/SidebarChrome";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { shortcutLabelForCommand } from "../keybindings";
import { cn } from "../lib/utils";
import { useThreadPreviewState } from "../previewStateStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { dispatchMenuAction } from "../shortcuts/dispatcher";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useWorkspaceBackgroundSync } from "./backgroundSync";
import { PantherAgentSetup } from "./connections/PantherAgentSetup";
import { usePrivateArchiveCopies } from "./capture/usePrivateArchiveCopies";
import { usePublicThreads } from "./capture/usePublicThreads";
import { usePantherSessionCapture } from "./capture/usePantherSessionCapture";
import { useItemSessionReporter } from "./links/useItemSessionReporter";
import { useWorkspaceBadges } from "./panel/workspaceBadges";
import { parsePantherHref } from "./panel/pantherSurface";
import { useWorkspacePanelRef } from "./panel/workspaceNavigation";
import { browserOwner } from "./panel/workspaceBrowser";
import { openWorkspaceTab } from "./panel/openWorkspaceTab";
import { usePromotePageToPanel } from "./panel/usePromotePageToPanel";
import { titlecatSiteSelection } from "./work-browser/workSite";
import { isTitlecatPreviewSession } from "./titlecat-site/openTitlecatBrowser";
import { WORKSPACE_SEARCH_QUERY } from "./workspaceSearch";
import { registerWorkspaceShortcuts, workspaceShortcutLabel } from "./workspaceShortcuts";

export function workspaceRailWidth(viewportWidth: number, interfaceFontSize: number) {
  if (viewportWidth < 768) return 0;
  return viewportWidth >= 1120 ? Math.max(72, Math.ceil(4.5 * interfaceFontSize)) : 52;
}

/**
 * Panther's Workspace pages, in rail order. `command` is the keybinding that jumps to each after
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
    to: "/granola",
    label: "Granola",
    Icon: NotebookTextIcon,
    command: "panther.go.granola",
    terms: ["meeting notes", "transcripts", "interviews"],
  },
  {
    to: "/sessions",
    label: "Team sessions",
    Icon: UsersRoundIcon,
    command: "panther.go.sessions",
    terms: ["archive", "handovers", "teammates", "shared threads"],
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

function useGoToWorkspace() {
  const navigate = useNavigate();
  const panelRef = useWorkspacePanelRef();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  return (to: WorkspacePagePath) => {
    if (isMobile) setOpenMobile(false);
    if (panelRef !== null) {
      const section = to === "/titlecat" ? "titlecat" : parsePantherHref(to)?.section;
      if (section) return openWorkspaceTab(panelRef, section, true);
    }
    void navigate({ to });
  };
}

const WORKSPACE_ACTION =
  "relative flex w-full cursor-pointer items-center justify-center rounded-lg text-sidebar-muted-foreground outline-hidden hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:bg-info/12 aria-[current=page]:font-semibold aria-[current=page]:text-info-foreground";
const RAIL_ACTION = cn(
  WORKSPACE_ACTION,
  "h-9 flex-col gap-1 @min-[64px]/rail:[@media(min-height:734px)]:h-12",
);
const RAIL_LABEL =
  "hidden text-2xs leading-tight font-medium @min-[64px]/rail:[@media(min-height:734px)]:block";

function WorkspaceButtons({ orientation }: { readonly orientation: "vertical" | "horizontal" }) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const panelRef = useWorkspacePanelRef();
  const activeRightPanelSurface = useRightPanelStore((state) =>
    panelRef === null ? null : selectActiveRightPanelSurface(state.byThreadKey, panelRef),
  );
  const activePreviewState = useThreadPreviewState(
    panelRef && activeRightPanelSurface?.kind === "preview"
      ? browserOwner(panelRef, activeRightPanelSurface)
      : null,
  );
  const titlecatSite = useSyncExternalStore(
    titlecatSiteSelection.subscribe,
    titlecatSiteSelection.current,
  );
  const badges = useWorkspaceBadges();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const newThreadShortcut = shortcutLabelForCommand(keybindings, "chat.new");
  const vertical = orientation === "vertical";
  const sidebarVisible = useSidebarVisibility();
  const { setOpenMobile } = useSidebarMobile();
  const search = () => {
    if (!vertical) setOpenMobile(false);
    openCommandPalette({ query: WORKSPACE_SEARCH_QUERY });
  };

  const go = useGoToWorkspace();

  return (
    <SidebarMenu
      aria-label="Workspace"
      className={vertical ? "items-center" : "mb-1 grid grid-cols-4 items-center"}
    >
      {vertical && !sidebarVisible ? (
        <SidebarMenuItem className="w-full shrink-0">
          <SharedTooltipTrigger
            label={newThreadShortcut ? `New thread (${newThreadShortcut})` : "New thread"}
            side="right"
            render={
              <button
                type="button"
                aria-label="New thread"
                className={RAIL_ACTION}
                onClick={() => dispatchMenuAction("chat.new")}
              >
                <SquarePenIcon className="size-[1.125rem]" />
                <span className={RAIL_LABEL}>New</span>
              </button>
            }
          />
        </SidebarMenuItem>
      ) : null}
      <SidebarMenuItem className={vertical ? "w-full shrink-0" : "col-span-full"}>
        <SharedTooltipTrigger
          label="Search TitleCat"
          side={vertical ? "right" : "bottom"}
          render={
            <button
              type="button"
              className={vertical ? RAIL_ACTION : cn(WORKSPACE_ACTION, "h-10 gap-2 text-sm")}
              aria-label="Search TitleCat"
              onClick={search}
            >
              <SearchIcon className="size-[1.125rem]" />
              {vertical ? <span className={RAIL_LABEL}>Find</span> : "Search TitleCat"}
            </button>
          }
        />
      </SidebarMenuItem>
      {vertical ? <li aria-hidden className="my-1 h-px w-6 shrink-0 bg-sidebar-border" /> : null}
      {WORKSPACE_PAGES.map(({ to, label, Icon, command }) => {
        const panelTarget = parsePantherHref(to);
        const active =
          panelRef !== null
            ? to === "/titlecat"
              ? activeRightPanelSurface?.kind === "panther"
                ? activeRightPanelSurface.section === "persistent-browser" &&
                  titlecatSite === panelRef.environmentId
                : activeRightPanelSurface?.kind === "preview" &&
                  activeRightPanelSurface.resourceId !== null &&
                  isTitlecatPreviewSession(
                    activePreviewState.sessions[activeRightPanelSurface.resourceId],
                  )
              : activeRightPanelSurface?.kind === "panther" &&
                activeRightPanelSurface.section === panelTarget?.section
            : isAt(pathname, to);
        const shortcut = workspaceShortcutLabel(keybindings, command);
        const dot = panelTarget && badges[panelTarget.section];
        return (
          <SidebarMenuItem key={to} className={vertical ? "w-full shrink-0" : "min-w-0"}>
            <SharedTooltipTrigger
              label={
                <>
                  {label}
                  {shortcut ? (
                    <span className="block text-muted-foreground">{shortcut}</span>
                  ) : null}
                </>
              }
              side={vertical ? "right" : "bottom"}
              render={
                <button
                  type="button"
                  aria-label={dot ? `${label}, ${dot}` : label}
                  aria-current={active ? "page" : undefined}
                  className={vertical ? RAIL_ACTION : cn(WORKSPACE_ACTION, "h-12 flex-col gap-1")}
                  onClick={() => go(to)}
                >
                  <span className="relative">
                    <Icon className="size-[1.125rem]" />
                    {dot ? (
                      <span
                        aria-hidden
                        className="absolute -top-0.5 -right-1 size-2 rounded-full bg-info ring-2 ring-sidebar"
                      />
                    ) : null}
                  </span>
                  <span className={vertical ? RAIL_LABEL : "text-2xs leading-tight"}>
                    {to === "/sessions" ? "Team" : label}
                  </span>
                </button>
              }
            />
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}

/**
 * Panther's desktop vertical workspace rail, pinned to the left of the main sidebar so Home, CRM,
 * Mail, Calendar, Slack, and TitleCat stay one click away even when the threads sidebar collapses.
 */
export function PantherWorkspaceRail() {
  // Always mounted inside the workspace shell so background sync, presence, and panel promotion stay live.
  useWorkspaceBackgroundSync();
  useItemSessionReporter();
  usePantherSessionCapture();
  usePublicThreads();
  usePrivateArchiveCopies();
  usePromotePageToPanel();
  const { isMobile } = useSidebarMobile();
  const goToWorkspace = useGoToWorkspace();
  const goFromShortcut = useEffectEvent(goToWorkspace);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the "g then letter" jumps listen on the window
  useEffect(() => registerWorkspaceShortcuts(WORKSPACE_PAGES, (tab) => goFromShortcut(tab.to)), []);

  return (
    <nav
      aria-label="Workspace"
      data-panther-rail=""
      className="@container/rail relative z-20 hidden h-dvh w-(--panther-rail-width) shrink-0 flex-col text-sidebar-foreground select-none md:flex"
    >
      <PantherAgentSetup />
      {/* Top cap matches the expanded sidebar header or collapsed page header with no right border,
          so macOS traffic lights spanning x=16..68px never cross a vertical divider. Intentionally
          not a drag-region so the fixed sidebar toggle sitting over it in fullscreen stays clickable. */}
      <div
        className={cn(
          "h-[var(--workspace-topbar-height)] shrink-0 bg-sidebar surface-grain",
          "[[data-sidebar-state=collapsed]:not([data-sidebar-drag-state=expanded])_&]:border-b [[data-sidebar-state=collapsed]:not([data-sidebar-drag-state=expanded])_&]:border-border [[data-sidebar-state=collapsed]:not([data-sidebar-drag-state=expanded])_&]:bg-background [[data-sidebar-state=collapsed]:not([data-sidebar-drag-state=expanded])_&]:bg-none",
          "[[data-sidebar-drag-state=collapsed]_&]:border-b [[data-sidebar-drag-state=collapsed]_&]:border-border [[data-sidebar-drag-state=collapsed]_&]:bg-background [[data-sidebar-drag-state=collapsed]_&]:bg-none",
        )}
      />
      <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto scrollbar-none border-r border-sidebar-border bg-sidebar surface-grain py-2">
        <div className="shrink-0 px-1.5">
          <WorkspaceButtons orientation="vertical" />
        </div>
        {!isMobile ? (
          <div className="mt-auto self-center pt-2">
            <SidebarUtilityMenu orientation="vertical" />
          </div>
        ) : null}
      </div>
    </nav>
  );
}

/** Mobile-only horizontal workspace switcher rendered inside the slide-over sidebar sheet. */
export function PantherWorkspaceNav({ className }: { readonly className?: string }) {
  return (
    <div className={className}>
      <WorkspaceButtons orientation="horizontal" />
    </div>
  );
}
