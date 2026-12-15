import { CircleAlertIcon, ListFilterIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { ADD_TO_THREAD_TOOLTIP } from "@t3tools/shared/panther/addToThread";
import { AddToThreadIcon } from "../AddToThreadIcon";
import { IconAction } from "../ui/IconAction";
import type { TitlecatQueryState } from "../useTitlecatQuery";

export function HomeList({ children }: { readonly children: ReactNode }) {
  return (
    <ul className="flex min-w-0 flex-col divide-y divide-border/70 border-t border-border/70">
      {children}
    </ul>
  );
}

export function QueueRows<T>({
  items,
  renderRow,
  limit,
}: {
  readonly items: ReadonlyArray<T>;
  readonly renderRow: (item: T) => ReactNode;
  readonly limit?: number | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const rows = expanded || limit === undefined ? items : items.slice(0, limit);
  const remaining = limit === undefined ? 0 : items.length - limit;
  return (
    <HomeList>
      {rows.map(renderRow)}
      {remaining > 0 ? (
        <li className="flex min-h-11 items-center">
          <Button
            size="sm-touch"
            variant="ghost-muted"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Show fewer" : `Show ${remaining} more`}
          </Button>
        </li>
      ) : null}
    </HomeList>
  );
}

export function HomeEmpty({
  query,
  children,
}: {
  readonly query: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      role="status"
      className="flex min-h-14 items-center gap-2 py-3 text-muted-foreground text-sm"
    >
      {query.trim() ? (
        <>
          <ListFilterIcon className="size-4 shrink-0" />
          No matches on this page. Try a different filter.
        </>
      ) : (
        children
      )}
    </div>
  );
}

export function LoadingHome() {
  return (
    <div role="status" className="flex items-center gap-2 py-4 text-muted-foreground text-sm">
      <Spinner size="sm" />
      Loading…
    </div>
  );
}

export function RetryNotice({
  label,
  reload,
}: {
  readonly label: string;
  readonly reload: () => void;
}) {
  return (
    <div role="status" className="flex items-center gap-2 text-muted-foreground text-sm">
      <CircleAlertIcon className="size-4 shrink-0 text-warning-foreground" />
      <span>{label}</span>
      <Button size="sm" variant="ghost" onClick={reload}>
        Retry
      </Button>
    </div>
  );
}

export function SourceError({
  label,
  state,
}: {
  readonly label: string;
  readonly state: TitlecatQueryState<unknown> & { readonly reload: () => void };
}) {
  if (state.status !== "error") return null;
  return <RetryNotice label={`Couldn’t load ${label}.`} reload={state.reload} />;
}

export function AddToThreadButton({
  title,
  onClick,
}: {
  readonly title: string;
  readonly onClick: (newThread: boolean) => void;
}) {
  return (
    <IconAction
      label={`Add ${title} to thread`}
      tooltip={ADD_TO_THREAD_TOOLTIP}
      onClick={(event) => onClick(event.shiftKey)}
    >
      <AddToThreadIcon />
    </IconAction>
  );
}
