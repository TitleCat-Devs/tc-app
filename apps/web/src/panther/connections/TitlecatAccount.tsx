import { useLocation } from "@tanstack/react-router";
import { CircleUserRoundIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { startTitlecatSignIn } from "../titlecat/titlecatAdmin";
import { useAgentAccessChoice } from "./AgentAccessChoice";
import { ConnectionRow, ConnectionStatus } from "./ConnectionLayout";
import { useTitlecatSignOut } from "./DisconnectAgentTools";
import { useConnections } from "./connections";

function TitlecatSignIn() {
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
    <ConnectionRow
      icon={CircleUserRoundIcon}
      title="TitleCat"
      description={choice ?? "Use your work account to connect Google, Slack and company tools."}
      status={
        phase === "external" ? (
          <span role="status">Finish signing in in your browser, then return here.</span>
        ) : phase === "failed" ? (
          <ConnectionStatus tone="warn">
            Couldn’t start TitleCat sign-in. Check your browser and connection, then try again.
          </ConnectionStatus>
        ) : null
      }
      control={
        <Button size="sm" disabled={phase === "starting"} onClick={signIn}>
          {phase === "starting" ? <Spinner /> : null}
          {phase === "external" ? "Reopen sign-in" : "Sign in with TitleCat"}
        </Button>
      }
    />
  );
}

export function TitlecatAccount({ setup = false }: { readonly setup?: boolean }) {
  const signOut = useTitlecatSignOut();
  const connections = useConnections();
  if (connections.status === "signed-out") return <TitlecatSignIn />;
  const employee = connections.status === "ready" ? connections.data.employee.trim() : null;
  const loading = connections.status === "loading";
  return (
    <ConnectionRow
      icon={CircleUserRoundIcon}
      title="TitleCat"
      description={
        setup ? null : "Signing out disconnects linked agents. Separate sign-ins stay connected."
      }
      status={
        employee ? (
          <ConnectionStatus tone="ok">Signed in as {employee}</ConnectionStatus>
        ) : loading ? (
          <span role="status">Verifying your account…</span>
        ) : (
          <ConnectionStatus tone="warn">
            {connections.status === "error"
              ? connections.message
              : "Couldn’t verify your TitleCat account."}
          </ConnectionStatus>
        )
      }
      control={
        <>
          {!employee && !loading ? (
            <Button size="sm" variant="outline" onClick={connections.reload}>
              Check account
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={signOut}>
            Sign out
          </Button>
        </>
      }
    />
  );
}
