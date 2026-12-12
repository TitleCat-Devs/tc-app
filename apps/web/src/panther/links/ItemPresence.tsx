import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  Building2Icon,
  BugIcon,
  CalendarIcon,
  CircleDotIcon,
  ExternalLinkIcon,
  HashIcon,
  LinkIcon,
  type LucideIcon,
  MailIcon,
  FileSearchIcon,
  NotebookTextIcon,
  UsersRoundIcon,
  MessageSquareIcon,
  Unlink2Icon,
  UserIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../../components/ui/popover";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { PantherLink, usePantherNavigate } from "../panel/pantherRouter";
import { useSentItemTitle } from "../panel/pantherSendReceipts";
import { parsePantherHref } from "../panel/pantherSurface";
import { useActiveThreadRef } from "../panel/useActiveThreadRef";
import { revealPantherThread } from "../panel/usePromotePageToPanel";
import { PersonAvatar } from "../people/PersonAvatar";
import { usePerson } from "../people/peopleDirectory";
import { externalItemUrl, itemHref, type ItemKind, type ItemRef } from "./itemRef";
import type { ItemSession, SessionStatus } from "./itemSessionsApi";
import {
  sessionRef,
  unlinkItemsFromSession,
  useItemSessions,
  type ItemSessionIds,
} from "./itemSessionsStore";
import { distinctSessionItems, sessionItemGroup } from "./sessionItems";
import {
  presenceSummary,
  sessionDisplay,
  visibleItemSessions,
  type SessionDisplay,
} from "./presenceDisplay";

const KIND_ICONS: Partial<Record<ItemKind, LucideIcon>> = {
  email: MailIcon,
  "shared-mail": MailIcon,
  "granola-note": NotebookTextIcon,
  "team-session": UsersRoundIcon,
  "titlecat-record": FileSearchIcon,
  "slack-message": MessageSquareIcon,
  "slack-conversation": HashIcon,
  "crm-issue": CircleDotIcon,
  "crm-company": Building2Icon,
  "crm-person": UserIcon,
  "calendar-event": CalendarIcon,
  "sentry-issue": BugIcon,
};

function ItemKindIcon({
  kind,
  className,
}: {
  readonly kind: ItemKind;
  readonly className?: string;
}) {
  const Icon = KIND_ICONS[kind] ?? LinkIcon;
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", className)} />;
}

function StatusDot({
  status,
  className,
}: {
  readonly status: SessionStatus;
  readonly className?: string;
}) {
  if (status === "idle") return null;
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        status === "needs-you" ? "bg-warning" : "bg-info",
        className,
      )}
    />
  );
}

function OwnerAvatar({
  session,
  size,
}: {
  readonly session: ItemSession;
  readonly size: "sm" | "md";
}) {
  const person = usePerson(session.owner);
  const { status } = sessionDisplay(session);
  const name = person?.name ?? session.ownerName ?? session.owner;
  return (
    <span aria-hidden className="relative flex shrink-0 rounded-full ring-2 ring-background">
      <PersonAvatar name={name} photo={person?.photo} size={size} />
      {status === "idle" ? null : (
        <StatusDot
          status={status}
          className={cn(
            "-end-0.5 -bottom-0.5 absolute ring-2 ring-background",
            size === "md" && "size-2",
          )}
        />
      )}
    </span>
  );
}

export function LinkedItemRow({
  item,
  ownerThread,
  onUnlink,
  onOpen,
}: {
  readonly item: ItemRef;
  readonly ownerThread: ScopedThreadRef;
  readonly onUnlink?: (() => void) | undefined;
  readonly onOpen?: (() => void) | undefined;
}) {
  const navigate = usePantherNavigate();
  const activeThreadRef = useActiveThreadRef();
  const title = useSentItemTitle(ownerThread, item);
  const href = itemHref(item);
  const external = externalItemUrl(item);
  const openHref = () => {
    if (href === null) return;
    const pantherTarget = parsePantherHref(href);
    if (pantherTarget !== null && activeThreadRef !== null) {
      useRightPanelStore.getState().openPanther(activeThreadRef, pantherTarget);
      onOpen?.();
      return;
    }
    onOpen?.();
    void navigate({ href });
  };
  const content = (
    <>
      <ItemKindIcon kind={item.kind} className="mt-0.5 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="line-clamp-3 wrap-anywhere">{title}</span>
        {item.snippet ? (
          <span className="line-clamp-2 text-muted-foreground text-xs">{item.snippet}</span>
        ) : null}
      </span>
    </>
  );
  return (
    <li className="flex items-start gap-1">
      {external !== null ? (
        <a
          href={external}
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-1 text-left text-sm outline-ring hover:bg-accent focus-visible:outline-2"
        >
          {content}
        </a>
      ) : href === null ? (
        <span className="flex min-w-0 flex-1 items-start gap-2 px-2 py-1 text-sm">{content}</span>
      ) : (
        <button
          type="button"
          className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-1 text-left text-sm outline-ring hover:bg-accent focus-visible:outline-2"
          onClick={openHref}
        >
          {content}
        </button>
      )}
      {onUnlink ? (
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={`Unlink ${title}`}
          className="mt-0.5 shrink-0"
          onClick={onUnlink}
        >
          <Unlink2Icon />
        </Button>
      ) : null}
    </li>
  );
}

function useInvestigationDisplay(session: ItemSession) {
  const display = sessionDisplay(session);
  const local = useQuietThreadShell(
    display.thread && !display.checkpointId ? sessionRef(display.thread) : null,
  );
  return local?.title.trim() ? { ...display, title: local.title } : display;
}

function SessionActions({
  display,
  currentItemId,
  onOpen,
}: {
  readonly display: SessionDisplay;
  readonly currentItemId?: string | null;
  readonly onOpen?: (() => void) | undefined;
}) {
  const navigate = useNavigate();
  const { thread, checkpointId, publicThreadId } = display;
  if (!thread && !checkpointId && !publicThreadId) {
    return <span className="text-muted-foreground text-xs">No shared checkpoint</span>;
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {thread ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            const ref = sessionRef(thread);
            onOpen?.();
            revealPantherThread(ref);
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(ref),
            });
          }}
        >
          <ExternalLinkIcon />
          Open thread
        </Button>
      ) : null}
      {publicThreadId && !thread ? (
        <Button
          size="xs"
          variant="outline"
          render={
            <PantherLink to="/sessions" search={{ session: publicThreadId }} onClick={onOpen} />
          }
        >
          <ExternalLinkIcon /> View thread
        </Button>
      ) : null}
      {checkpointId ? (
        <Button
          size="xs"
          variant="outline"
          render={
            <PantherLink to="/sessions" search={{ session: checkpointId }} onClick={onOpen} />
          }
        >
          <UsersRoundIcon /> View checkpoint
        </Button>
      ) : null}
      {thread && currentItemId ? (
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() => {
            unlinkItemsFromSession(sessionRef(thread), [currentItemId]);
            onOpen?.();
          }}
        >
          <Unlink2Icon />
          Unlink
        </Button>
      ) : null}
    </div>
  );
}

function SessionDetails({
  session,
  currentItemId,
  onClose,
}: {
  readonly session: ItemSession;
  readonly currentItemId: string | null;
  readonly onClose: () => void;
}) {
  const display = useInvestigationDisplay(session);
  const thread = display.thread;
  const current = session.items.find((item) => item.id === currentItemId);
  const group = current && sessionItemGroup(current);
  const related = thread
    ? distinctSessionItems(session.items).filter((item) => sessionItemGroup(item) !== group)
    : [];
  return (
    <div className="flex w-64 flex-col gap-2">
      <div className="flex items-center gap-2">
        <OwnerAvatar session={session} size="md" />
        <div className="min-w-0 flex-1">
          <PopoverTitle>
            <span className="block truncate">{display.name}</span>
          </PopoverTitle>
          <p className="mt-1 flex items-center gap-1.5 text-muted-foreground text-xs">
            <StatusDot status={display.status} />
            {display.statusLabel}
          </p>
        </div>
      </div>
      <p className="wrap-anywhere text-sm">{display.title}</p>
      <SessionActions display={display} currentItemId={currentItemId} onOpen={onClose} />
      {thread && related.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <p className="text-muted-foreground text-xs">Also linked to</p>
          <ul className="-mx-2 flex flex-col">
            {related.map((item) => (
              <LinkedItemRow
                key={item.id}
                item={item}
                ownerThread={sessionRef(thread)}
                onOpen={onClose}
                onUnlink={() => unlinkItemsFromSession(sessionRef(thread), [item.id])}
              />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

const activityTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function LinkedSessionRow({
  session,
  currentItemId,
  onOpen,
}: {
  readonly session: ItemSession;
  readonly currentItemId: string | null;
  readonly onOpen?: (() => void) | undefined;
}) {
  const display = useInvestigationDisplay(session);
  const timestamp = Date.parse(session.updatedAt);
  const showTitle =
    display.publicThreadId !== null || display.checkpointId !== null || display.thread !== null;
  return (
    <li className="flex items-start gap-2.5 px-4 py-3 @lg/list:items-center">
      <OwnerAvatar session={session} size="md" />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2 @lg/list:flex-row @lg/list:items-center @lg/list:gap-4">
        <div className="min-w-0 flex-1">
          <p className="wrap-anywhere text-sm">{showTitle ? display.title : display.name}</p>
          <p className="mt-0.5 flex flex-wrap items-baseline gap-x-3 text-muted-foreground text-xs">
            <span className="wrap-anywhere">
              {showTitle ? `${display.name} · ` : null}
              {display.statusLabel}
            </span>
            {Number.isFinite(timestamp) ? (
              <time dateTime={session.updatedAt}>{activityTime.format(timestamp)}</time>
            ) : null}
          </p>
        </div>
        <SessionActions display={display} currentItemId={currentItemId} onOpen={onOpen} />
      </div>
    </li>
  );
}

function sessionKey(session: ItemSession, index: number) {
  if (session.publicThreadId) return session.publicThreadId;
  if (session.sharedSessionId) return session.sharedSessionId;
  if (session.mine && session.threadId) return `${session.environmentId}:${session.threadId}`;
  // Unshared teammate sessions deliberately omit their thread identifier.
  return `${session.owner}:${session.updatedAt}:${index}`;
}

function matchedItemId(session: ItemSession, ids: ItemSessionIds) {
  if (typeof ids === "string" || ids === null) return ids;
  return session.items.find((item) => ids.includes(item.id))?.id ?? null;
}

export function LinkedSessionRows({
  sessions,
  currentItemId = null,
  onOpen,
}: {
  readonly sessions: ReadonlyArray<ItemSession>;
  readonly currentItemId?: ItemSessionIds;
  readonly onOpen?: (() => void) | undefined;
}) {
  return sessions.map((session, index) => (
    <LinkedSessionRow
      key={sessionKey(session, index)}
      session={session}
      currentItemId={matchedItemId(session, currentItemId)}
      onOpen={onOpen}
    />
  ));
}

const AVATAR_BUTTON = "flex shrink-0 rounded-full outline-ring focus-visible:outline-2";

function SessionAvatar({
  session,
  currentItemId,
  size,
}: {
  readonly session: ItemSession;
  readonly currentItemId: string | null;
  readonly size: "sm" | "md";
}) {
  const [open, setOpen] = useState(false);
  const display = sessionDisplay(session);
  const label = session.mine
    ? `Your session: ${display.title} (${display.statusLabel})`
    : `${display.name}: ${display.title} (${display.statusLabel})`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        label={label}
        side="bottom"
        render={
          <PopoverTrigger
            render={<button type="button" aria-label={label} className={AVATAR_BUTTON} />}
          >
            <OwnerAvatar session={session} size={size} />
          </PopoverTrigger>
        }
      />
      <PopoverPopup align="start">
        <SessionDetails
          session={session}
          currentItemId={currentItemId}
          onClose={() => setOpen(false)}
        />
      </PopoverPopup>
    </Popover>
  );
}

const MAX_AVATARS = 4;

function SessionOverflow({
  sessions,
  itemId,
}: {
  readonly sessions: ReadonlyArray<ItemSession>;
  readonly itemId: ItemSessionIds;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={`Show all ${sessions.length} linked investigations`}
            className="min-h-6 shrink-0 rounded px-1 text-muted-foreground text-xs outline-ring hover:bg-accent hover:text-foreground focus-visible:outline-2"
          />
        }
      >
        +{sessions.length - MAX_AVATARS}
      </PopoverTrigger>
      <PopoverPopup align="end" width="lg" padding="none" touchBackdrop>
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <PopoverTitle>Linked investigations</PopoverTitle>
          <span className="text-muted-foreground text-xs tabular-nums">{sessions.length}</span>
        </div>
        <ul className="@container/list max-h-[min(34rem,72dvh)] divide-y overflow-y-auto overscroll-contain">
          <LinkedSessionRows
            sessions={sessions}
            currentItemId={itemId}
            onOpen={() => setOpen(false)}
          />
        </ul>
      </PopoverPopup>
    </Popover>
  );
}

/**
 * Who has an agent session on the item: a face per session, your own opening its thread and
 * a teammate's showing what they're on. Renders nothing while nobody is.
 */
export function ItemPresence({
  itemId,
  compact = false,
  className,
}: {
  readonly itemId: ItemSessionIds;
  /** Faces only, for tight spots such as a Slack message. */
  readonly compact?: boolean;
  readonly className?: string;
}) {
  const sessions = visibleItemSessions(useItemSessions(itemId));
  if (sessions.length === 0) return null;
  const shown = sessions.slice(0, MAX_AVATARS);
  return (
    <div className={cn("flex min-w-0 items-center gap-2", className)}>
      <div className="-space-x-1 flex items-center">
        {shown.map((session, index) => (
          <SessionAvatar
            key={sessionKey(session, index)}
            session={session}
            currentItemId={matchedItemId(session, itemId)}
            size={compact ? "sm" : "md"}
          />
        ))}
      </div>
      {sessions.length > MAX_AVATARS ? (
        <SessionOverflow sessions={sessions} itemId={itemId} />
      ) : null}
      {compact ? null : (
        <span className="min-w-0 truncate text-muted-foreground text-xs">
          {presenceSummary(sessions)}
        </span>
      )}
    </div>
  );
}
