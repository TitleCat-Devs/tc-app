import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon, CircleCheckIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { useNowMinute } from "../../hooks/useNowMinute";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { PantherLink } from "../panel/pantherRouter";
import { PersonAvatar } from "../people/PersonAvatar";
import type { Person } from "../people/peopleDirectory";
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

export function ThreadActivity({
  status,
  compact = false,
}: {
  readonly status: string;
  readonly compact?: boolean;
}) {
  if (status === "Completed" && compact) {
    return (
      <SharedTooltipTrigger
        label="Completed"
        render={
          <span className="shrink-0 text-muted-foreground">
            <CircleCheckIcon aria-hidden className="size-4" />
            <span className="sr-only">Completed</span>
          </span>
        }
      />
    );
  }
  const live = status === "Running" || status === "Working";
  const waiting = status === "Needs you" || status === "Waiting on owner" || status === "Indexing";
  if (!live && !waiting && status !== "Failed") return <span className="shrink-0">{status}</span>;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 font-medium",
        live
          ? "text-info-foreground"
          : waiting
            ? "text-warning-foreground"
            : "text-destructive-foreground",
      )}
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
      {live ? (
        "Live"
      ) : compact && status === "Waiting on owner" ? (
        <>
          Waiting<span className="sr-only"> on owner</span>
        </>
      ) : (
        status
      )}
    </span>
  );
}

function activityLabel(session: TeamSession) {
  if (session.indexing) return "Indexing";
  if (session.source === "archive") return sourceName(session);
  if (session.detached) return "Summary only";
  if (session.status === "working") return "Working";
  if (session.status === "needs-you") return session.mine ? "Needs you" : "Waiting on owner";
  if (session.source === "thread") {
    if (session.completed) return "Completed";
    if (session.stale) return "Disconnected";
    if (session.outcome === "interrupted") return "Interrupted";
    if (session.outcome === "cancelled") return "Cancelled";
    if (session.outcome === "failed") return "Failed";
  }
  return "Idle";
}

export function SessionStatus({
  session,
  compact,
}: {
  readonly session: TeamSession;
  readonly compact?: boolean;
}) {
  return <ThreadActivity status={activityLabel(session)} compact={!!compact} />;
}

export function sessionName(email: string, people?: ReadonlyMap<string, Person>) {
  const name = people?.get(email.toLowerCase())?.name.trim();
  if (name && !name.includes("@")) return name;
  const handle = email
    .split("@")[0]
    ?.replace(/[._-]+/g, " ")
    .trim();
  return handle?.replace(/(^|\s)\S/g, (letter) => letter.toUpperCase()) || "Teammate";
}

export { PersonAvatar as SessionAvatar };

export function PersonOption({
  email,
  name,
  mine,
}: {
  readonly email: string;
  readonly name: string;
  readonly mine?: boolean;
}) {
  return (
    <>
      <PersonAvatar name={name} mine={!!mine} />
      <span className="flex min-w-0 flex-1 flex-col py-0.5">
        <span className="truncate text-sm font-medium">
          {name}
          {mine ? " (you)" : ""}
        </span>
        <span className="truncate text-xs text-muted-foreground">{email}</span>
      </span>
    </>
  );
}

export function SessionPerson({ email, name }: { readonly email: string; readonly name?: string }) {
  return (
    <SharedTooltipTrigger
      label={email}
      render={<span className="min-w-0 truncate">{name ?? sessionName(email)}</span>}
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
    <nav aria-label={label} className="flex items-center justify-between gap-1 border-t py-2">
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
