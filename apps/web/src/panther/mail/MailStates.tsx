import { MailIcon, RotateCwIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { Skeleton } from "../../components/ui/skeleton";
import { isTitlecatNotConnected } from "../titlecat/titlecatAdmin";
import { connectAccount } from "../connections/connections";
import { errorMessage } from "../errorMessage";

/** Shown when Gmail calls fail; a 409 from the admin server means Google is not connected. */
export function MailErrorState({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}) {
  return (
    <Empty className="flex-1">
      <EmptyHeader className="max-w-md">
        <EmptyMedia variant="icon">
          <MailIcon />
        </EmptyMedia>
        {isTitlecatNotConnected(error) ? (
          <>
            <EmptyTitle>Connect Google first</EmptyTitle>
            <EmptyDescription>
              Connect Google to read and send your own mail. You can still open shared mail from the
              sidebar with your TitleCat sign-in.
            </EmptyDescription>
            <div className="mt-5 flex justify-center gap-2">
              <Button size="sm" onClick={() => void connectAccount("google")}>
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
            <EmptyDescription>{errorMessage(error)}</EmptyDescription>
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

export function SharedMailError({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyTitle>Couldn’t load shared mail</EmptyTitle>
        <EmptyDescription>{message}</EmptyDescription>
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RotateCwIcon />
          Retry
        </Button>
      </EmptyHeader>
    </Empty>
  );
}

export function SharedMailMore({
  label,
  loading,
  error,
  onClick,
}: {
  readonly label: string;
  readonly loading: boolean;
  readonly error: string | null | undefined;
  readonly onClick: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-2 p-3">
      {error ? (
        <p role="alert" className="text-destructive-foreground text-xs">
          {error}
        </p>
      ) : null}
      <Button variant="outline" size="sm" disabled={loading} onClick={onClick}>
        {loading ? "Loading…" : error ? "Try again" : label}
      </Button>
    </div>
  );
}
