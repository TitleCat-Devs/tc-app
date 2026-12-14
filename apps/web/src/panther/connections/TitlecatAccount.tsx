import { CircleUserRoundIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { ConnectionRow, ConnectionStatus } from "./ConnectionLayout";
import { useTitlecatSignOut } from "./DisconnectAgentTools";
import { useConnections } from "./connections";

export function TitlecatAccount({ setup = false }: { readonly setup?: boolean }) {
  const signOut = useTitlecatSignOut();
  const connections = useConnections();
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
