import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { Button } from "../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";
import { Spinner } from "../components/ui/spinner";
import { setupNeeded } from "./connections/setupState";
import { completeTitlecatSignIn } from "./titlecat/titlecatAdmin";
import { errorMessage } from "./errorMessage";

export function TitlecatCallbackPage() {
  const navigate = useNavigate();
  // The router's search, not window.location: desktop routes through the URL hash.
  const search = useLocation({ select: (location) => location.searchStr });
  const returnToSetup = setupNeeded();
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- finishes the TitleCat OAuth redirect once, then leaves the callback page
  useEffect(() => {
    completeTitlecatSignIn(new URLSearchParams(search))
      .then((returnTo) => navigate({ href: returnTo, replace: true }))
      .catch((cause: unknown) => setError(errorMessage(cause)));
  }, [navigate, search]);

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
              <div className="mt-5 flex justify-center">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    navigate({ to: returnToSetup ? "/setup" : "/home", replace: true })
                  }
                >
                  {returnToSetup ? "Back to setup" : "Back to Home"}
                </Button>
              </div>
            </>
          )}
        </EmptyHeader>
      </Empty>
    </SidebarInset>
  );
}
