import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  ListFilterIcon,
  MessageSquarePlusIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { NEW_THREAD_HINT } from "../keybindingLabels";
import type { TitlecatQueryState } from "../useTitlecatQuery";

export function HomeList({ children }: { readonly children: ReactNode }) {
  return (
    <ul className="flex min-w-0 flex-col divide-y overflow-hidden rounded-xl border bg-card">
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
  const remaining = items.length - rows.length;
  return (
    <HomeList>
      {rows.map(renderRow)}
      {remaining > 0 ? (
        <li className="flex px-2 py-1">
          <Button size="sm" variant="ghost-muted" onClick={() => setExpanded(true)}>
            Show {remaining} more
          </Button>
        </li>
      ) : null}
    </HomeList>
  );
}

export function useCursorPage() {
  const [history, setHistory] = useState([0]);
  const page = history.length;
  return {
    cursor: history[page - 1]!,
    controls(label: string, next: number | null | undefined) {
      const hasMore = next != null && !history.includes(next);
      const onPage = (target: number) => {
        if (target < page) setHistory(history.slice(0, target));
        else if (hasMore) setHistory([...history, next]);
      };
      return { label, page, hasMore, onPage };
    },
  };
}

export function PageControls({
  label,
  page,
  hasMore,
  onPage,
}: {
  readonly label: string;
  readonly page: number;
  readonly hasMore: boolean;
  readonly onPage: (page: number) => void;
}) {
  if (!hasMore && page === 1) return null;
  return (
    <nav
      aria-label={label}
      className="flex items-center justify-between gap-2 text-muted-foreground text-xs"
    >
      <Button
        size="sm"
        variant="ghost-muted"
        disabled={page === 1}
        onClick={() => onPage(page - 1)}
      >
        <ChevronLeftIcon />
        Previous
      </Button>
      <span className="tabular-nums">
        {label} · Page {page}
      </span>
      <Button size="sm" variant="ghost-muted" disabled={!hasMore} onClick={() => onPage(page + 1)}>
        Next
        <ChevronRightIcon />
      </Button>
    </nav>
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
      className="flex items-center gap-2 rounded-xl border border-dashed px-4 py-6 text-muted-foreground text-sm"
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
  label = "Add to thread",
  onClick,
}: {
  readonly title: string;
  readonly label?: string;
  readonly onClick: (newThread: boolean) => void;
}) {
  return (
    <SharedTooltipTrigger
      label={`${label}. ${NEW_THREAD_HINT}`}
      render={
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={`Add ${title} to thread`}
          onClick={(event) => onClick(event.shiftKey)}
        >
          <MessageSquarePlusIcon />
        </Button>
      }
    />
  );
}
