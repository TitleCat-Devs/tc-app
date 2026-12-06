import { MailIcon, RotateCwIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { Skeleton } from "../../components/ui/skeleton";
import { fetchConnections } from "../titlecat/workspaceApi";
import { useTitlecatQuery } from "../useTitlecatQuery";

/**
 * Shown when Gmail calls fail. The admin server answers 409 when Google is not connected, but the
 * shared client drops the status, so this asks for the connection state directly.
 */
export function MailErrorState({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  const connections = useTitlecatQuery("mail-connections", (signal) => fetchConnections(signal));
  const [connecting, setConnecting] = useState(false);
  const notConnected =
    connections.status === "ready" &&
    (!connections.data.google.connected ||
      (connections.data.google.missingScopes?.length ?? 0) > 0);

  const connect = async () => {
    setConnecting(true);
    // connectUrl expires after a few minutes, so fetch a fresh one at click time.
    const fresh = await fetchConnections().catch(() => null);
    setConnecting(false);
    const url = fresh?.google.connectUrl;
    if (url) window.open(url, "_blank", "noopener");
  };

  if (connections.status === "loading") {
    return <MailPaneSkeleton />;
  }
  return (
    <Empty className="flex-1">
      <EmptyHeader className="max-w-md">
        <EmptyMedia variant="icon">
          <MailIcon />
        </EmptyMedia>
        {notConnected ? (
          <>
            <EmptyTitle>Connect Google first</EmptyTitle>
            <EmptyDescription>
              Mail reads and sends from your own Gmail. Connect your Google account in TitleCat,
              then come back and retry.
            </EmptyDescription>
            <div className="mt-5 flex justify-center gap-2">
              <Button size="sm" disabled={connecting} onClick={() => void connect()}>
                Connect Google
              </Button>
              <Button size="sm" variant="outline" onClick={onRetry}>
                <RotateCwIcon />
                Retry
              </Button>
            </div>
          </>
        ) : (
          <>
            <EmptyTitle>Gmail could not be loaded</EmptyTitle>
            <EmptyDescription>{message}</EmptyDescription>
            <div className="mt-5 flex justify-center">
              <Button size="sm" variant="outline" onClick={onRetry}>
                <RotateCwIcon />
                Retry
              </Button>
            </div>
          </>
        )}
      </EmptyHeader>
    </Empty>
  );
}

export function MailPaneSkeleton() {
  return (
    <div className="flex flex-1 flex-col gap-4 p-6" aria-busy="true">
      <Skeleton className="h-5 w-1/3" />
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-4 w-1/2" />
    </div>
  );
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
