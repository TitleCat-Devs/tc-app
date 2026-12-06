import { useLocation } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { SidebarGroup } from "../components/ui/sidebar";
import { cn } from "../lib/utils";
import { CalendarSectionNav } from "./calendar/CalendarSectionNav";
import { CrmSectionNav } from "./crm/CrmSectionNav";
import { HomeSectionNav } from "./home/HomeSectionNav";
import { MailSectionNav } from "./mail/MailSectionNav";
import { PantherWorkspaceNav } from "./PantherWorkspaceNav";
import { updatePantherSidebarLayout, usePantherSidebarLayout } from "./pantherSidebarStore";
import { SlackSectionNav } from "./slack/SlackSectionNav";

const SECTIONS = [
  { path: "/home", Nav: HomeSectionNav },
  { path: "/crm", Nav: CrmSectionNav },
  { path: "/mail", Nav: MailSectionNav },
  { path: "/calendar", Nav: CalendarSectionNav },
  { path: "/slack", Nav: SlackSectionNav },
] as const;

const MIN_SECTION_HEIGHT = 96;
/** Leaves room below the divider for the sessions header and a few rows. */
const SESSIONS_RESERVE = 240;
const KEYBOARD_STEP = 24;

function useActiveSection() {
  const pathname = useLocation({ select: (location) => location.pathname });
  return SECTIONS.find(({ path }) => pathname === path || pathname.startsWith(`${path}/`)) ?? null;
}

/** Sessions collapse only beside a section nav, so thread pages always list them. */
export function usePantherSessionsHidden() {
  const collapsed = usePantherSidebarLayout((layout) => layout.sessionsCollapsed);
  return useActiveSection() !== null && collapsed;
}

function clampHeight(height: number) {
  const max = Math.max(MIN_SECTION_HEIGHT, window.innerHeight - SESSIONS_RESERVE);
  return Math.round(Math.min(max, Math.max(MIN_SECTION_HEIGHT, height)));
}

/**
 * The top of Panther's app sidebar: the workspace switcher, then the current section's nav. A
 * draggable divider splits the section nav from the agent sessions below, which can collapse so
 * the section nav fills the sidebar.
 */
export function PantherSidebarTop() {
  const section = useActiveSection();
  const sessionsHidden = usePantherSessionsHidden();
  const storedHeight = usePantherSidebarLayout((layout) => layout.sectionHeight);
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const navRef = useRef<HTMLDivElement | null>(null);
  const dragStart = useRef<{ readonly y: number; readonly height: number } | null>(null);

  const height = dragHeight ?? storedHeight;
  const currentHeight = () => navRef.current?.getBoundingClientRect().height ?? MIN_SECTION_HEIGHT;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStart.current = { y: event.clientY, height: currentHeight() };
    setDragHeight(clampHeight(dragStart.current.height));
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = dragStart.current;
    if (start === null) return;
    setDragHeight(clampHeight(start.height + event.clientY - start.y));
  };
  const endDrag = () => {
    if (dragStart.current === null) return;
    dragStart.current = null;
    if (dragHeight !== null) updatePantherSidebarLayout({ sectionHeight: dragHeight });
    setDragHeight(null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === "ArrowUp" ? -KEYBOARD_STEP : event.key === "ArrowDown" ? KEYBOARD_STEP : 0;
    if (step === 0) return;
    event.preventDefault();
    updatePantherSidebarLayout({ sectionHeight: clampHeight(currentHeight() + step) });
  };

  return (
    <SidebarGroup className={cn(sessionsHidden && "min-h-0 flex-1")}>
      <PantherWorkspaceNav />
      {section ? (
        <>
          <div
            ref={navRef}
            className={cn(
              "flex min-h-0 flex-col overflow-y-auto",
              sessionsHidden ? "flex-1" : height === null && "max-h-[45dvh]",
            )}
            style={sessionsHidden || height === null ? undefined : { height }}
          >
            <section.Nav />
          </div>
          {sessionsHidden ? null : (
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize sessions"
              aria-valuenow={Math.round(height ?? 0)}
              tabIndex={0}
              data-dragging={dragHeight !== null ? "" : undefined}
              className="group/divider relative -mx-(--sidebar-content-inset) flex h-3 shrink-0 cursor-row-resize touch-none items-center outline-none"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onDoubleClick={() => updatePantherSidebarLayout({ sectionHeight: null })}
              onKeyDown={onKeyDown}
            >
              <span className="h-px w-full bg-sidebar-border transition-colors group-hover/divider:bg-primary/60 group-focus-visible/divider:bg-primary group-data-dragging/divider:bg-primary" />
            </div>
          )}
          <button
            type="button"
            aria-expanded={!sessionsHidden}
            className="flex h-7 shrink-0 items-center gap-1 rounded-md px-(--sidebar-row-content-inset) font-medium text-sidebar-muted-foreground text-xs outline-ring hover:text-sidebar-foreground focus-visible:outline-2"
            onClick={() => updatePantherSidebarLayout({ sessionsCollapsed: !sessionsHidden })}
          >
            <span>Sessions</span>
            {sessionsHidden ? (
              <ChevronRightIcon className="size-3.5" />
            ) : (
              <ChevronDownIcon className="size-3.5" />
            )}
          </button>
        </>
      ) : null}
    </SidebarGroup>
  );
}
