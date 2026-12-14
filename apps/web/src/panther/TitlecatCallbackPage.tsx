import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { PantherEntry } from "./connections/TitlecatSignIn";
import { setupNeeded } from "./connections/setupState";
import { completeTitlecatSignIn } from "./titlecat/titlecatAdmin";

export function TitlecatCallbackPage() {
  const navigate = useNavigate();
  // Desktop routes through the URL hash, so use the router's search.
  const search = useLocation({ select: (location) => location.searchStr });
  const [failed, setFailed] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exchange the single-use browser callback before mounting the workspace
  useEffect(() => {
    let current = true;
    completeTitlecatSignIn(new URLSearchParams(search))
      .then((returnTo) => {
        if (current) return navigate({ href: returnTo, replace: true });
      })
      .catch(() => {
        if (current) setFailed(search);
      });
    return () => {
      current = false;
    };
  }, [navigate, search]);

  return (
    <PantherEntry>
      {failed === search ? (
        <>
          <h1 className="text-xl font-semibold tracking-tight">Sign-in didn’t finish</h1>
          <p role="alert" className="mt-2 text-pretty text-sm text-muted-foreground">
            Return to Panther and start sign-in again.
          </p>
          <Button
            className="mt-5"
            onClick={() => navigate({ to: setupNeeded() ? "/setup" : "/home", replace: true })}
          >
            Back to Panther
          </Button>
        </>
      ) : (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner /> Signing in…
        </p>
      )}
    </PantherEntry>
  );
}
