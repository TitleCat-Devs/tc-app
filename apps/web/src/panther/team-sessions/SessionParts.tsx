import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { useNowMinute } from "../../hooks/useNowMinute";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { PantherLink } from "../panel/pantherRouter";
import { usePerson } from "../people/peopleDirectory";
import { sourceName, type SessionFilters } from "./teamSessions";
import type { TeamSession } from "./teamSessionsApi";

export const SIGN_IN_REASON =
  "Sign in to browse TitleCat threads, shared checkpoints and archived sessions.";

export function SessionBackLink({ filters }: { readonly filters: SessionFilters }) {
  return (
    <Button
      variant="ghost-muted"
      size="sm"
      render={<PantherLink to="/sessions" search={{ ...filters }} />}
    >
      <ArrowLeftIcon /> Team sessions
    </Button>
  );
}

export function SessionStatus({ session }: { readonly session: TeamSession }) {
  if (session.source === "thread" && session.completed)
    return <Badge variant="secondary">Completed</Badge>;
  if (session.source === "thread" && session.status === "working")
    return <Badge variant="info">Live</Badge>;
  if (session.indexing) return <Badge variant="warning">Indexing</Badge>;
  if (session.source === "archive") return <Badge variant="secondary">{sourceName(session)}</Badge>;
  if (session.detached) return <Badge variant="secondary">Summary only</Badge>;
  if (session.status === "working") return <Badge variant="info">Working</Badge>;
  if (session.status === "needs-you") {
    return <Badge variant="warning">{session.mine ? "Needs you" : "Waiting on owner"}</Badge>;
  }
  return <Badge variant="secondary">Idle</Badge>;
}

export function SessionOwner({ session }: { readonly session: TeamSession }) {
  const person = usePerson(session.owner);
  const name = session.mine ? "You" : (person?.name ?? session.owner);
  return (
    <SharedTooltipTrigger
      label={session.owner}
      render={<span className="min-w-0 truncate">{name}</span>}
    />
  );
}

export function SessionTime({ value }: { readonly value: string | null }) {
  const now = useNowMinute();
  if (!value || Number.isNaN(Date.parse(value))) return null;
  return (
    <SharedTooltipTrigger
      label={new Date(value).toLocaleString()}
      render={
        <time className="shrink-0 tabular-nums" dateTime={value}>
          {formatRelativeTimeLabel(value, Date.parse(`${now}Z`))}
        </time>
      }
    />
  );
}

export function useSessionPages() {
  const [history, setHistory] = useState<ReadonlyArray<number>>([0]);
  return {
    cursor: history.at(-1) ?? 0,
    page: history.length,
    previous: () =>
      setHistory((previous) => (previous.length > 1 ? previous.slice(0, -1) : previous)),
    next: (cursor: number) =>
      setHistory((previous) => (previous.includes(cursor) ? previous : [...previous, cursor])),
  };
}

export type SessionPages = ReturnType<typeof useSessionPages>;

export function SessionPager({
  pages,
  next,
  label,
}: {
  readonly pages: SessionPages;
  readonly next: number | null;
  readonly label: string;
}) {
  if (pages.page === 1 && next === null) return null;
  return (
    <nav aria-label={label} className="flex items-center justify-between gap-2 border-t px-3 py-2">
      <Button variant="ghost" size="sm" disabled={pages.page === 1} onClick={pages.previous}>
        <ChevronLeftIcon /> Previous
      </Button>
      <span className="text-muted-foreground text-xs tabular-nums">Page {pages.page}</span>
      <Button
        variant="ghost"
        size="sm"
        disabled={next === null || next === pages.cursor}
        onClick={() => {
          if (next !== null) pages.next(next);
        }}
      >
        Next <ChevronRightIcon />
      </Button>
    </nav>
  );
}
