import { InboxIcon, MailIcon, RotateCwIcon, SearchIcon } from "lucide-react";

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

export function MailListEmpty({
  title,
  description,
  onEditSearch,
}: {
  readonly title: string;
  readonly description: string;
  readonly onEditSearch?: (() => void) | undefined;
}) {
  return (
    <Empty size="compact">
      <EmptyMedia>
        {onEditSearch ? (
          <SearchIcon className="size-4.5 text-muted-foreground" />
        ) : (
          <InboxIcon className="size-4.5 text-muted-foreground" />
        )}
      </EmptyMedia>
      <EmptyHeader className="w-full">
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>
          <span className="wrap-anywhere">{description}</span>
        </EmptyDescription>
      </EmptyHeader>
      {onEditSearch && (
        <Button variant="outline" size="sm" onClick={onEditSearch}>
          Edit search
        </Button>
      )}
    </Empty>
  );
}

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
      <EmptyHeader className="w-full max-w-md">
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
            <div className="mt-5 flex flex-wrap justify-center gap-2">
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
