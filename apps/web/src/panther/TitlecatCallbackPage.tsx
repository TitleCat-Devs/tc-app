import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { Spinner } from "../components/ui/spinner";
import { completeTitlecatSignIn } from "./titlecat/titlecatAdmin";

export function TitlecatCallbackPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- finishes the TitleCat OAuth redirect once, then leaves the callback page
  useEffect(() => {
    completeTitlecatSignIn(new URLSearchParams(window.location.search))
      .then(() => navigate({ to: "/home", replace: true }))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, [navigate]);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <Empty className="flex-1">
        <EmptyHeader className="max-w-md">
          {error === null ? (
            <Spinner />
          ) : (
            <>
              <EmptyTitle>TitleCat sign-in failed</EmptyTitle>
              <EmptyDescription>{error}</EmptyDescription>
            </>
          )}
        </EmptyHeader>
      </Empty>
    </SidebarInset>
  );
}
