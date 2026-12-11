import { useLocation } from "@tanstack/react-router";
import { PanelRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { isElectron } from "../env";
import { Button } from "../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { RefreshIcon } from "../components/ui/refresh-icon";
import { SidebarInset } from "../components/ui/sidebar";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { Spinner } from "../components/ui/spinner";
import { Toggle } from "../components/ui/toggle";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { cn } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../rightPanelLayout";
import { FloatingChat, FloatingChatToggle } from "./floating/FloatingChat";
import { SessionPanel, useSessionPanelShortcuts } from "./sessions/SessionPanel";
import { setSessionPanelOpen, useSessionPanel } from "./sessions/sessionPanelStore";
import { startTitlecatSignIn } from "./titlecat/titlecatAdmin";
import type { TitlecatQueryState } from "./useTitlecatQuery";

/**
 * Shell for every Panther page: T3's page header and inset, with the page's own body and the
 * session panel on the right.
 */
export function PantherPage({
  title,
  actions,
  children,
}: {
  readonly title: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  useSessionPanelShortcuts();
  const sheet = useMediaQuery(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  const pageHidden = useSessionPanel((state) => state.open && state.maximized) && !sheet;
  return (
    <SidebarInset
      {...workspaceAreaProps("conversation", 1, "Workspace page")}
      className="h-dvh min-h-0 flex-row overflow-hidden overscroll-y-none"
    >
      {/* Hidden, not unmounted, under a maximized panel, so the page keeps its place. */}
      <div className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col", pageHidden && "hidden")}>
        <WorkspacePageHeader electron={isElectron} className="border-b bg-background">
          <WorkspaceBreadcrumb ariaLabel="Page">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">{title}</h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="min-w-0 flex-1" />
          <div className="flex items-center gap-1 [-webkit-app-region:no-drag]">
            {actions}
            <FloatingChatToggle />
            <SessionPanelToggle />
          </div>
        </WorkspacePageHeader>
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        <FloatingChat />
      </div>
      <SessionPanel />
    </SidebarInset>
  );
}

function SessionPanelToggle() {
  const open = useSessionPanel((state) => state.open);
  return (
    <SharedTooltipTrigger
      label={open ? "Hide sessions" : "Show sessions"}
      side="bottom"
      render={<span className="flex shrink-0" />}
    >
      <Toggle
        variant="ghost"
        size="sm"
        pressed={open}
        aria-label="Toggle sessions"
        data-right-panel-toggle
        onPressedChange={setSessionPanelOpen}
      >
        <PanelRightIcon className="size-4" />
      </Toggle>
    </SharedTooltipTrigger>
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
function TitlecatSignInButton() {
  const returnTo = useLocation({ select: (location) => location.href });
  const [status, setStatus] = useState<"idle" | "starting" | "external" | "failed">("idle");
  return (
    <div className="flex flex-col items-center gap-2">
      <Button
        size="sm"
        disabled={status === "starting"}
        onClick={() => {
          setStatus("starting");
          startTitlecatSignIn(returnTo).then(
            (result) => setStatus(result === "external" ? "external" : "starting"),
            () => setStatus("failed"),
          );
        }}
      >
        {status === "external" ? "Open sign-in again" : "Sign in with TitleCat"}
      </Button>
      {status === "external" ? (
        <p className="text-muted-foreground text-xs">Finish signing in in your browser.</p>
      ) : status === "failed" ? (
        <p className="text-destructive-foreground text-xs">
          Couldn’t reach TitleCat. Check your connection and try again.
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
  readonly state: TitlecatQueryState<A>;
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
            <EmptyTitle>Something went wrong</EmptyTitle>
            <EmptyDescription>{state.message}</EmptyDescription>
          </>
        )}
      </EmptyHeader>
    </Empty>
  );
}
