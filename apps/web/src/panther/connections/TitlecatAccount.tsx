import { useLocation } from "@tanstack/react-router";
import { CircleUserRoundIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { startTitlecatSignIn } from "../titlecat/titlecatAdmin";
import { useAgentAccessChoice } from "./AgentAccessChoice";
import { ConnectionRow, ConnectionStatus } from "./ConnectionLayout";
import { useTitlecatSignOut } from "./DisconnectAgentTools";

export function TitlecatIdentity({ employee }: { readonly employee: string | null }) {
  return (
    <ConnectionStatus tone="ok">
      {employee === null ? "Signed in" : `Signed in as ${employee}`}
    </ConnectionStatus>
  );
}

export function TitlecatSignIn({ children }: { readonly children?: ReactNode }) {
  const returnTo = useLocation({ select: (location) => location.href });
  const [phase, setPhase] = useState<"idle" | "starting" | "external" | "failed">("idle");
  const { includeTools, choice } = useAgentAccessChoice();
  const signIn = () => {
    setPhase("starting");
    startTitlecatSignIn(returnTo, includeTools).then(
      (result) => setPhase(result === "external" ? "external" : "starting"),
      () => setPhase("failed"),
    );
  };

  return (
    <div className="flex flex-col items-start gap-3">
      {choice}
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={phase === "starting"} onClick={signIn}>
          {phase === "starting" ? <Spinner /> : null}
          {phase === "external" ? "Reopen sign-in" : "Sign in with TitleCat"}
        </Button>
        {children}
      </div>
      {phase === "external" ? (
        <p role="status" className="text-xs text-muted-foreground">
          Finish signing in in your browser, then return here.
        </p>
      ) : phase === "failed" ? (
        <div className="text-xs">
          <ConnectionStatus tone="warn">
            Couldn’t reach TitleCat. Check your connection and try again.
          </ConnectionStatus>
        </div>
      ) : null}
    </div>
  );
}

export function TitlecatAccount({
  signedIn,
  employee,
}: {
  readonly signedIn: boolean;
  readonly employee: string | null;
}) {
  const signOut = useTitlecatSignOut();
  return signedIn ? (
    <ConnectionRow
      icon={CircleUserRoundIcon}
      title="TitleCat"
      description={<TitlecatIdentity employee={employee} />}
      status="Signing out disconnects linked agents. Separate sign-ins stay connected."
      control={
        <Button size="sm" variant="outline" onClick={signOut}>
          Sign out
        </Button>
      }
    />
  ) : (
    <div className="space-y-3 px-3 py-4 @lg/connections:px-4">
      <p className="text-sm">
        Sign in to read shared mail, find customers and connect Google or Slack.
      </p>
      <TitlecatSignIn />
    </div>
  );
}
