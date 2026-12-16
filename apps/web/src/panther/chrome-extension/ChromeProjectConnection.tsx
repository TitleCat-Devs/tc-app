import { connectionErrorText } from "@t3tools/client-runtime/connection";
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { SidebarInset } from "../../components/ui/sidebar";
import { environmentCatalog } from "../../connection/catalog";
import type { EnvironmentPresentation } from "../../state/environments";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";

export function ChromeProjectConnection({
  environments,
  settled,
}: {
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
  readonly settled: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const refresh = useAtomCommand(relayEnvironmentDiscovery.refresh);
  const retry = useAtomCommand(environmentCatalog.retryNow);
  const approval = environments.find((environment) => environment.connection.awaitingApproval);
  const waiting = !settled && !approval;

  const reconnect = async () => {
    await Promise.all([
      refresh(undefined),
      ...environments
        .filter((environment) => environment.connection.phase !== "connected")
        .map((environment) => retry(environment.environmentId)),
    ]);
  };

  return (
    <SidebarInset className="h-dvh">
      <Empty role={waiting ? "status" : undefined}>
        <EmptyHeader>
          <EmptyTitle role="heading" aria-level={1}>
            {approval
              ? gt`Approve Chrome in Panther Desktop`
              : waiting
                ? gt`Finding your projects…`
                : gt`Couldn’t load your projects`}
          </EmptyTitle>
          <EmptyDescription>
            {approval
              ? connectionErrorText(approval.connection, messages)
              : waiting
                ? gt`Panther is connecting to your saved environments.`
                : gt`Make sure Panther Desktop is running and signed in to the same TitleCat account.`}
          </EmptyDescription>
        </EmptyHeader>
        {!waiting && (
          <div className="flex flex-wrap justify-center gap-2">
            <Button size="sm" onClick={() => void reconnect()}>
              {gt`Try again`}
            </Button>
            <Button size="sm" variant="ghost-muted" render={<Link to="/settings/connections" />}>
              {gt`Manage environments`}
            </Button>
          </div>
        )}
      </Empty>
    </SidebarInset>
  );
}
