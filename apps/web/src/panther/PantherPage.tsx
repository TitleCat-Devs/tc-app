import { useLocation } from "@tanstack/react-router";
import { PanelLeftIcon } from "lucide-react";
import { createContext, use, useEffect, useRef, useState, type ReactNode } from "react";

import { isElectron } from "../env";
import { Button } from "../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { RefreshIcon } from "../components/ui/refresh-icon";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../components/ui/sheet";
import { SidebarInset } from "../components/ui/sidebar";
import { Spinner } from "../components/ui/spinner";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { usePantherPanelHost } from "./panel/pantherRouter";
import { pantherSectionLabel, parsePantherHref } from "./panel/pantherSurface";
import { useAgentAccessChoice } from "./connections/AgentAccessChoice";
import { startTitlecatSignIn } from "./titlecat/titlecatAdmin";
import type { TitlecatQueryState } from "./useTitlecatQuery";

const ClosePageSidebarContext = createContext<() => void>(() => {});
const OpenPageSidebarContext = createContext<(() => void) | null>(null);

/** Closes the mobile section-navigation sheet when a link inside `PantherPage`'s sidebar is picked. */
export function useClosePageSidebar() {
  return use(ClosePageSidebarContext);
}

/** Inline sidebar drawer button shown only when an embedded right-panel pane is too narrow for its inner nav. */
export function PageSidebarToggleButton({ label }: { readonly label: string }) {
  const openSidebar = use(OpenPageSidebarContext);
  if (openSidebar === null) return null;
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={`Open ${label}`}
      className="@2xl:hidden shrink-0"
      onClick={openSidebar}
    >
      <PanelLeftIcon />
    </Button>
  );
}

const sidebarScrollPositions = new Map<string, number>();

const SECTION_SIDEBAR_BASE_CLASS =
  "flex-col overflow-y-auto bg-sidebar/45 py-2 [&>[data-sidebar=group]+[data-sidebar=group]]:pt-0";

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
          ? "hidden w-48 shrink-0 border-r @2xl:flex"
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
            <SheetPopup side="left" className="w-64 max-w-[80vw]">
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
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );

  if (embedded) {
    return (
      <div className="@container flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
        <OpenPageSidebarContext value={sidebar ? () => setMobileNavOpen(true) : null}>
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
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={`Open ${sidebarLabel}`}
            className="[-webkit-app-region:no-drag] md:hidden"
            onClick={() => setMobileNavOpen(true)}
          >
            <PanelLeftIcon />
          </Button>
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

export function RefreshButton({ onClick }: { readonly onClick: () => void }) {
  return (
    <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={onClick}>
      <RefreshIcon size="md" />
    </Button>
  );
}

/**
 * Starts TitleCat sign-in and comes back to the current page. On desktop the sign-in page opens
 * in the system browser, so the button says where to continue.
 */
export function TitlecatSignInButton({
  variant = "default",
}: {
  readonly variant?: "default" | "outline";
}) {
  const routeHref = useLocation({ select: (location) => location.href });
  const panel = usePantherPanelHost();
  const returnTo = (panel?.active ? parsePantherHref(panel.href)?.href : undefined) ?? routeHref;
  const { includeTools, choice } = useAgentAccessChoice();
  const [status, setStatus] = useState<"idle" | "starting" | "external" | "failed">("idle");
  return (
    <div className="flex flex-col items-center gap-2">
      <Button
        size="sm"
        variant={variant}
        disabled={status === "starting"}
        onClick={() => {
          setStatus("starting");
          startTitlecatSignIn(returnTo, includeTools).then(
            (result) => setStatus(result === "external" ? "external" : "starting"),
            () => setStatus("failed"),
          );
        }}
      >
        {status === "external" ? "Open sign-in again" : "Sign in with TitleCat"}
      </Button>
      {choice}
      {status === "external" ? (
        <p className="text-muted-foreground text-xs">Finish signing in in your browser.</p>
      ) : status === "failed" ? (
        <p className="text-destructive-foreground text-xs">
          Couldn’t start TitleCat sign-in. Check your browser and connection, then try again.
        </p>
      ) : null}
    </div>
  );
}

/**
 * Renders the shared loading, signed-out and error states, or `children` with the data.
 * `reason` explains in the signed-out state why this page needs TitleCat.
 */
export function TitlecatQueryView<A>({
  state,
  reason,
  children,
}: {
  readonly state: TitlecatQueryState<A> & { readonly reload?: () => void };
  readonly reason: string;
  readonly children: (data: A) => ReactNode;
}) {
  if (state.status === "ready") return children(state.data);
  if (state.status === "loading") {
    return (
      <div className="flex flex-1 items-center justify-center py-16">
        <Spinner />
      </div>
    );
  }
  return (
    <Empty className="flex-1">
      <EmptyHeader className="max-w-md">
        {state.status === "signed-out" ? (
          <>
            <EmptyTitle>Sign in with TitleCat</EmptyTitle>
            <EmptyDescription>{reason}</EmptyDescription>
            <div className="mt-5 flex justify-center">
              <TitlecatSignInButton />
            </div>
          </>
        ) : (
          <>
            <EmptyTitle>Couldn’t load this view</EmptyTitle>
            <EmptyDescription role="alert">{state.message}</EmptyDescription>
            {state.reload ? (
              <Button variant="outline" size="sm" onClick={state.reload}>
                Try again
              </Button>
            ) : null}
          </>
        )}
      </EmptyHeader>
    </Empty>
  );
}
