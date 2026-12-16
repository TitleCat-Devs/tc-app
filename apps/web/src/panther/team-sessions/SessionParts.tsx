import { ArrowLeftIcon, BookmarkIcon, CircleCheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { useNowMinute } from "../../hooks/useNowMinute";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { isChromeSidePanel } from "../chrome-extension/runtime";
import { PantherLink } from "../panel/pantherRouter";
import { PersonAvatar } from "../people/PersonAvatar";
import type { Person } from "../people/peopleDirectory";
import { sourceName, type SessionFilters } from "./teamSessions";
import type { TeamSession } from "./teamSessionsApi";

export function SessionBackLink({ filters }: { readonly filters: SessionFilters }) {
  const router = useRouter();
  if (isChromeSidePanel()) {
    return (
      <Button
        variant="ghost-muted"
        onClick={() => {
          if (router.history.canGoBack()) router.history.back();
          else void router.navigate({ to: "/", replace: true });
        }}
      >
        <ArrowLeftIcon /> Back to conversation
      </Button>
    );
  }
  return (
    <Button variant="ghost-muted" render={<PantherLink to="/sessions" search={{ ...filters }} />}>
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
  if (!status) return null;
  if (status === "Done") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 font-medium text-success-foreground">
        <CircleCheckIcon aria-hidden className="size-3.5" />
        Done
      </span>
    );
  }
  const live = status === "Working";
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
      {compact && status === "Waiting on owner" ? (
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
    if (session.settled) return "Done";
    if (session.stale) return "Disconnected";
    if (session.outcome === "interrupted") return "Interrupted";
    if (session.outcome === "cancelled") return "Cancelled";
    if (session.outcome === "failed") return "Failed";
  }
  return "";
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

export function SessionRow({
  children,
  updatedAt,
  trailing,
}: {
  readonly children: ReactNode;
  readonly updatedAt: string;
  readonly trailing: ReactNode;
}) {
  return (
    <li className="@container/entry flex min-w-0 items-center hover:bg-accent has-aria-[current=page]:bg-accent">
      {children}
      <div className="flex w-28 min-w-max shrink-0 flex-col items-end justify-between self-stretch pt-2.5 pb-1.5 ps-1 text-xs text-muted-foreground @lg/entry:w-32">
        <span className="flex h-5 items-center pe-2">
          <SessionTime value={updatedAt} />
        </span>
        <span className="flex h-7 items-center pointer-coarse:h-9">{trailing}</span>
      </div>
    </li>
  );
}

export const SESSION_LINK =
  "min-w-0 flex-1 rounded-md py-2.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

export function SessionRowContent({
  avatar,
  title,
  following,
  status,
  children,
}: {
  readonly avatar: ReactNode;
  readonly title: string;
  readonly following?: boolean;
  readonly status?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <div className="hidden shrink-0 @sm/entry:block">{avatar}</div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          <SharedTooltipTrigger
            label={title}
            render={
              <span
                dir="auto"
                className="text-sm font-medium @max-lg/entry:line-clamp-2 @max-lg/entry:wrap-anywhere @lg/entry:truncate"
              >
                {title}
              </span>
            }
          />
          {following ? (
            <BookmarkIcon
              aria-label="Following"
              className="size-3.5 shrink-0 fill-current text-info-foreground"
            />
          ) : null}
        </div>
        <div className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">{children}</div>
          {status}
        </div>
      </div>
    </div>
  );
}
