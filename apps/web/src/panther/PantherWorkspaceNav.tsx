import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BriefcaseBusinessIcon,
  CalendarIcon,
  CatIcon,
  HashIcon,
  HouseIcon,
  MailIcon,
  SquarePenIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useEffectEvent } from "react";

import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "../components/ui/sidebar";
import { SidebarUtilityMenu } from "../components/sidebar/SidebarChrome";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import { shortcutLabelForCommand } from "../keybindings";
import { cn } from "../lib/utils";
import { useThreadPreviewState } from "../previewStateStore";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useWorkspaceBackgroundSync } from "./backgroundSync";
import { useHomeUnseen } from "./home/homeData";
import { useItemSessionReporter } from "./links/useItemSessionReporter";
import { useMailUnseen } from "./mail/mailStore";
import { parsePantherHref } from "./panel/pantherSurface";
import { useActiveThreadRef } from "./panel/useActiveThreadRef";
import { usePromotePageToPanel } from "./panel/usePromotePageToPanel";
import { useSessionProject } from "./sessions/sessionProject";
import {
  isTitlecatPreviewSession,
  openTitlecatBrowserTab,
} from "./titlecat-site/openTitlecatBrowser";
import { registerWorkspaceShortcuts, workspaceShortcutLabel } from "./workspaceShortcuts";

/** Width of Panther's desktop vertical workspace rail, matching `--workspace-topbar-height`. */
export const PANTHER_RAIL_WIDTH = 52;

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

/** What each section's dot says to screen readers. CRM has no cheap "new" signal, so no dot. */
const UNSEEN_LABELS: Partial<Record<WorkspacePagePath, string>> = {
  "/home": "new attention items",
  "/mail": "new mail",
};

/** Sections with something the user hasn't seen. Being on a section marks it seen. */
function useUnseenSections(pathname: string): Partial<Record<WorkspacePagePath, boolean>> {
  return {
    "/home": useHomeUnseen(isAt(pathname, "/home")),
    "/mail": useMailUnseen(isAt(pathname, "/mail")),
  };
}

function WorkspaceButtons({ orientation }: { readonly orientation: "vertical" | "horizontal" }) {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const activeThreadRef = useActiveThreadRef();
  const activeRightPanelSurface = useRightPanelStore((state) =>
    activeThreadRef === null
      ? null
      : selectActiveRightPanelSurface(state.byThreadKey, activeThreadRef),
  );
  const activePreviewState = useThreadPreviewState(activeThreadRef);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();
  const { openScratchProject, scratchEnvironmentId } = useScratchProject();
  const sessionProject = useSessionProject();
  const unseen = useUnseenSections(pathname);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const newThreadShortcut = shortcutLabelForCommand(keybindings, "chat.new");
  const vertical = orientation === "vertical";

  const startNewThread = async () => {
    if (isMobile) setOpenMobile(false);
    const project = await sessionProject();
    let projectRef =
      project !== null ? scopeProjectRef(project.environmentId, project.id) : defaultProjectRef;
    if (projectRef === null) {
      const environmentId = scratchEnvironmentId(activeThreadRef?.environmentId ?? null);
      if (environmentId === null) return;
      const scratch = await openScratchProject(environmentId);
      if (scratch === null) return;
      projectRef = scopeProjectRef(scratch.environmentId, scratch.id);
    }
    const opened = await handleNewThread(projectRef);
    if (opened !== null) {
      useRightPanelStore
        .getState()
        .setMaximized(scopeThreadRef(projectRef.environmentId, opened.threadId), false);
    }
  };

  const go = (to: WorkspacePagePath) => {
    if (isMobile) setOpenMobile(false);
    if (activeThreadRef !== null) {
      if (to === "/titlecat") {
        openTitlecatBrowserTab(activeThreadRef, { reuseExisting: true });
        return;
      }
      const target = parsePantherHref(to);
      if (target !== null) {
        useRightPanelStore
          .getState()
          .openPanther(activeThreadRef, target, { preserveExistingHref: true });
        return;
      }
    }
    void navigate({ to });
  };

  return (
    <SidebarMenu
      aria-label="Workspace"
      className={cn(vertical ? "items-center" : "mb-1 flex-row items-center justify-between")}
    >
      {vertical ? (
        <>
          <SidebarMenuItem className="shrink-0">
            <SharedTooltipTrigger
              label={newThreadShortcut ? `New thread (${newThreadShortcut})` : "New thread"}
              side="right"
              render={
                <SidebarMenuButton
                  aria-label="New thread"
                  size="icon"
                  onClick={() => void startNewThread()}
                >
                  <SquarePenIcon />
                </SidebarMenuButton>
              }
            />
          </SidebarMenuItem>
          <li aria-hidden className="my-1 h-px w-5 shrink-0 bg-sidebar-border" />
        </>
      ) : null}
      {WORKSPACE_PAGES.map(({ to, label, Icon, command }) => {
        const panelTarget = parsePantherHref(to);
        const active =
          activeThreadRef !== null
            ? to === "/titlecat"
              ? activeRightPanelSurface?.kind === "preview" &&
                activeRightPanelSurface.resourceId !== null &&
                isTitlecatPreviewSession(
                  activePreviewState.sessions[activeRightPanelSurface.resourceId],
                )
              : activeRightPanelSurface?.kind === "panther" &&
                activeRightPanelSurface.section === panelTarget?.section
            : isAt(pathname, to);
        const shortcut = workspaceShortcutLabel(keybindings, command);
        const dot = !active && unseen[to] === true;
        return (
          <SidebarMenuItem key={to} className={vertical ? "shrink-0" : "flex-1"}>
            <SharedTooltipTrigger
              label={shortcut ? `${label} (${shortcut})` : label}
              side={vertical ? "right" : "bottom"}
              render={
                <SidebarMenuButton
                  aria-label={dot ? `${label}, ${UNSEEN_LABELS[to]}` : label}
                  isActive={active}
                  size={vertical ? "icon" : "default"}
                  className={cn("relative", !vertical && "justify-center")}
                  onClick={() => go(to)}
                >
                  <Icon />
                  {dot ? (
                    <span
                      aria-hidden
                      className={cn(
                        "absolute size-1.5 rounded-full bg-info",
                        vertical ? "top-1 right-1" : "top-[calc(50%-10px)] left-[calc(50%+4px)]",
                      )}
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

/**
 * Panther's desktop vertical workspace rail, pinned to the left of the main sidebar so Home, CRM,
 * Mail, Calendar, Slack, and TitleCat stay one click away even when the threads sidebar collapses.
 */
export function PantherWorkspaceRail() {
  // Always mounted inside the workspace shell so background sync, presence, and panel promotion stay live.
  useWorkspaceBackgroundSync();
  useItemSessionReporter();
  usePromotePageToPanel();
  const navigate = useNavigate();
  const activeThreadRef = useActiveThreadRef();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const goFromShortcut = useEffectEvent((to: WorkspacePagePath) => {
    if (isMobile) setOpenMobile(false);
    if (activeThreadRef !== null) {
      if (to === "/titlecat") {
        openTitlecatBrowserTab(activeThreadRef, { reuseExisting: true });
        return;
      }
      const target = parsePantherHref(to);
      if (target !== null) {
        useRightPanelStore
          .getState()
          .openPanther(activeThreadRef, target, { preserveExistingHref: true });
        return;
      }
    }
    void navigate({ to });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the "g then letter" jumps listen on the window
  useEffect(() => registerWorkspaceShortcuts(WORKSPACE_PAGES, (tab) => goFromShortcut(tab.to)), []);

  return (
    <nav
      aria-label="Workspace"
      data-panther-rail=""
      className="relative z-20 hidden h-dvh w-(--panther-rail-width) shrink-0 flex-col text-sidebar-foreground select-none md:flex"
    >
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
      <div className="flex min-h-0 flex-1 flex-col items-center border-r border-sidebar-border bg-sidebar surface-grain py-2">
        <WorkspaceButtons orientation="vertical" />
        {!isMobile ? (
          <div className="mt-auto pt-2">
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
