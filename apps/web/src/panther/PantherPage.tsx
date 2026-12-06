import { useLocation } from "@tanstack/react-router";
import { LogOutIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { isElectron } from "../env";
import { Button } from "../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { Spinner } from "../components/ui/spinner";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { signOutOfTitlecat, startTitlecatSignIn } from "./titlecat/titlecatAdmin";
import type { TitlecatQueryState } from "./useTitlecatQuery";

/** Shell for every Panther page: T3's page header and inset, with the page's own body. */
export function PantherPage({
  title,
  actions,
  children,
}: {
  readonly title: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <SidebarInset
      {...workspaceAreaProps("conversation", 1, "Workspace page")}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} className="border-b bg-background">
        <WorkspaceBreadcrumb ariaLabel="Page">
          <WorkspaceBreadcrumbItem current>
            <h1 className="truncate">{title}</h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
        <div className="min-w-0 flex-1" />
        <div className="flex items-center gap-1 [-webkit-app-region:no-drag]">{actions}</div>
      </WorkspacePageHeader>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </SidebarInset>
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

/** Signs out of the one TitleCat session; every Panther page and the sidebar follow. */
export function SignOutButton({ onSignedOut }: { readonly onSignedOut?: () => void }) {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label="Sign out of TitleCat"
      onClick={() => {
        signOutOfTitlecat();
        onSignedOut?.();
      }}
    >
      <LogOutIcon />
    </Button>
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
