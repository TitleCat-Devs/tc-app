import { MenuIcon } from "lucide-react";
import { createContext, use, useEffect, useRef, useState, type ReactNode } from "react";

import { isElectron } from "../env";
import { Button } from "../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { RefreshIcon } from "../components/ui/refresh-icon";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../components/ui/sheet";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { SidebarInset } from "../components/ui/sidebar";
import { Spinner } from "../components/ui/spinner";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { usePageRefresh } from "./pageShortcuts";
import { usePantherPanelHost } from "./panel/pantherRouter";
import { pantherSectionLabel } from "./panel/pantherSurface";
import { IconAction } from "./ui/IconAction";
import type { TitlecatQueryState } from "./useTitlecatQuery";

// A list, its header and its reader use the same inset relative to their pane.
export const PANTHER_PAGE_CONTENT = "w-full min-w-0 px-3 @[40rem]:px-5";

const ClosePageSidebarContext = createContext<() => void>(() => {});
const OpenPageSidebarContext = createContext<{ label: string; open: () => void } | null>(null);

/** Closes the mobile section-navigation sheet when a link inside `PantherPage`'s sidebar is picked. */
export function useClosePageSidebar() {
  return use(ClosePageSidebarContext);
}

/** Inline sidebar drawer button shown only when an embedded right-panel pane is too narrow for its inner nav. */
export function PageSidebarToggleButton({ showLabel = false }: { readonly showLabel?: boolean }) {
  const sidebar = use(OpenPageSidebarContext);
  if (!sidebar) return null;
  return (
    <SharedTooltipTrigger
      label={sidebar.label}
      disabled={showLabel}
      side="bottom"
      render={
        <Button
          size={showLabel ? "sm" : "icon"}
          variant="ghost-muted"
          aria-label={`Open ${sidebar.label}`}
          className="@2xl/panther-page:hidden shrink-0"
          onClick={sidebar.open}
        >
          <MenuIcon />
          {showLabel ? sidebar.label : null}
        </Button>
      }
    />
  );
}

const sidebarScrollPositions = new Map<string, number>();

const SECTION_SIDEBAR_BASE_CLASS =
  "flex-col overflow-y-auto bg-sidebar/45 py-2 [--contrast-sidebar-muted-foreground:color-mix(in_oklab,var(--contrast-sidebar-foreground)_40%,var(--contrast-muted-foreground))] [&>[data-sidebar=group]+[data-sidebar=group]]:pt-0";

function PageSidebarColumn({
  label,
  scrollKey,
  embedded,
  children,
}: {
  readonly label: string;
  readonly scrollKey?: string | undefined;
  readonly embedded: boolean;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores scroll position of an inner section nav across sub-route switches
  useEffect(() => {
    const node = ref.current;
    if (!node || !scrollKey) return;
    const saved = sidebarScrollPositions.get(scrollKey);
    if (saved !== undefined) node.scrollTop = saved;
  }, [scrollKey]);

  return (
    <aside
      ref={ref}
      aria-label={label}
      onScroll={(event) => {
        if (scrollKey) sidebarScrollPositions.set(scrollKey, event.currentTarget.scrollTop);
      }}
      className={`${
        embedded
          ? "hidden w-48 shrink-0 border-r @2xl/panther-page:flex"
          : "hidden w-52 shrink-0 border-r md:flex"
      } ${SECTION_SIDEBAR_BASE_CLASS}`}
    >
      {children}
    </aside>
  );
}

/**
 * Shell for every Panther page: full-page T3 inset + page header when routed directly, or a
 * compact container-aware pane when embedded as a tab inside a thread's right panel.
 */
export function PantherPage({
  title,
  actions,
  sidebar,
  sidebarLabel = "Section navigation",
  sidebarScrollKey,
  children,
}: {
  readonly title: ReactNode;
  readonly actions?: ReactNode;
  readonly sidebar?: ReactNode;
  readonly sidebarLabel?: string;
  readonly sidebarScrollKey?: string;
  readonly children: ReactNode;
}) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const panelHost = usePantherPanelHost();
  const embedded = panelHost !== null;
  const tabTitle =
    typeof title === "string" &&
    panelHost !== null &&
    title !== pantherSectionLabel(panelHost.section) &&
    title !== "Issues" &&
    title !== "My issues"
      ? title
      : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reflects the active CRM/Mail item title in the right-panel tab strip
  useEffect(() => {
    panelHost?.setTitle(tabTitle);
  }, [panelHost, tabTitle]);

  const body = (
    <div className="flex min-h-0 flex-1">
      {sidebar ? (
        <>
          <PageSidebarColumn label={sidebarLabel} scrollKey={sidebarScrollKey} embedded={embedded}>
            {sidebar}
          </PageSidebarColumn>
          <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
            <SheetPopup data-panther-section-menu="" side="left" className="w-64 max-w-[80vw]">
              <SheetHeader>
                <SheetTitle>{sidebarLabel}</SheetTitle>
              </SheetHeader>
              <ClosePageSidebarContext value={() => setMobileNavOpen(false)}>
                <div className={`flex min-h-0 flex-1 ${SECTION_SIDEBAR_BASE_CLASS}`}>{sidebar}</div>
              </ClosePageSidebarContext>
            </SheetPopup>
          </Sheet>
        </>
      ) : null}
      <div className="@container/panther-content flex min-h-0 min-w-0 flex-1 flex-col">
        {children}
      </div>
    </div>
  );

  if (embedded) {
    return (
      <div className="@container/panther-page flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <OpenPageSidebarContext
          value={sidebar ? { label: sidebarLabel, open: () => setMobileNavOpen(true) } : null}
        >
          {body}
        </OpenPageSidebarContext>
      </div>
    );
  }

  return (
    <SidebarInset
      {...workspaceAreaProps("conversation", 1, "Workspace page")}
      className="h-dvh min-h-0 flex-col overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} className="border-b bg-background">
        {sidebar ? (
          <IconAction
            label={`Open ${sidebarLabel}`}
            className="[-webkit-app-region:no-drag] md:hidden"
            onClick={() => setMobileNavOpen(true)}
          >
            <MenuIcon />
          </IconAction>
        ) : null}
        <WorkspaceBreadcrumb ariaLabel="Page">
          <WorkspaceBreadcrumbItem current>
            <h1 className="truncate text-base font-semibold tracking-tight">{title}</h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
        <div className="min-w-0 flex-1" />
        {actions ? (
          <div className="flex items-center gap-1 [-webkit-app-region:no-drag]">{actions}</div>
        ) : null}
      </WorkspacePageHeader>
      {body}
    </SidebarInset>
  );
}

interface RefreshButtonProps {
  readonly onClick: () => void;
  readonly disabled?: boolean;
}

export function PageRefreshButton(props: RefreshButtonProps) {
  usePageRefresh(() => {
    if (!props.disabled) props.onClick();
  });
  return <RefreshButton {...props} />;
}

export function RefreshButton({ onClick, disabled }: RefreshButtonProps) {
  return (
    <IconAction label="Refresh" onClick={onClick} disabled={disabled}>
      <RefreshIcon />
    </IconAction>
  );
}

export function TitlecatQueryView<A>({
  state,
  children,
}: {
  readonly state: TitlecatQueryState<A> & { readonly reload?: () => void };
  readonly children: (data: A) => ReactNode;
}) {
  if (state.status === "signed-out") return null;
  if (state.status === "ready") return children(state.data);
  if (state.status === "loading") {
    return (
      <div role="status" className="flex flex-1 items-center justify-center py-16">
        <Spinner />
        <span className="sr-only">Loading…</span>
      </div>
    );
  }
  return (
    <Empty className="flex-1">
      <EmptyHeader className="max-w-md">
        <EmptyTitle>Couldn’t load this view</EmptyTitle>
        <EmptyDescription role="alert">{state.message}</EmptyDescription>
      </EmptyHeader>
      {state.reload ? (
        <Button variant="outline" size="sm-touch" onClick={state.reload}>
          Try again
        </Button>
      ) : null}
    </Empty>
  );
}
