import { inspectRecordHref } from "../records/recordInspector";
import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  Building2Icon,
  BugIcon,
  CalendarIcon,
  CircleDotIcon,
  EllipsisIcon,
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
import { IconAction } from "../ui/IconAction";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../../components/ui/popover";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { PantherLink, usePantherNavigate } from "../panel/pantherRouter";
import { useSentItemTitle } from "../panel/pantherSendReceipts";
import { parsePantherHref } from "../panel/pantherSurface";
import { useActiveThreadRef } from "../panel/useActiveThreadRef";
import { PersonAvatar } from "../people/PersonAvatar";
import { usePerson } from "../people/peopleDirectory";
import { activityItem, externalItemUrl, itemHref, type ItemKind, type ItemRef } from "./itemRef";
import type { ItemSession } from "./itemSessionsApi";
import { ThreadActivity } from "../team-sessions/SessionParts";
import {
  preloadItemSession,
  sessionRef,
  unlinkItemsFromSession,
  useItemSessions,
  type ItemSessionIds,
} from "./itemSessionsStore";
import { distinctSessionItems, sessionItemGroup } from "./sessionItems";
import { useOpenOwnedThread } from "./useOpenOwnedThread";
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

function OwnerAvatar({
  session,
  size,
  status = "idle",
}: {
  readonly session: ItemSession;
  readonly size: "sm" | "md";
  readonly status?: SessionDisplay["status"];
}) {
  const person = usePerson(session.owner);
  const name = person?.name ?? session.ownerName ?? session.owner;
  return (
    <span aria-hidden className="relative flex shrink-0 rounded-full ring-2 ring-background">
      <PersonAvatar name={name} photo={person?.photo} size={size} />
      {status === "idle" ? null : (
        <span
          className={cn(
            "-end-0.5 -bottom-0.5 absolute size-1.5 rounded-full ring-2 ring-background",
            status === "done" ? "bg-success" : status === "needs-you" ? "bg-warning" : "bg-info",
            size === "md" && "size-2",
          )}
        />
      )}
    </span>
  );
}

const linkedAction =
  "flex min-w-0 flex-1 items-start gap-2 rounded-md p-2 text-start text-sm outline-ring hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2";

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
  const warm = () => {
    const ref = activityItem(item);
    if (ref && ref.kind !== "slack-message") preloadItemSession(ref.id);
  };
  const openHref = () => {
    if (href === null) return;
    if (inspectRecordHref(href)) {
      onOpen?.();
      return;
    }
    warm();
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
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="line-clamp-3 wrap-anywhere">{title}</span>
        {item.snippet ? (
          <span className="line-clamp-2 text-muted-foreground text-xs wrap-anywhere">
            {item.snippet}
          </span>
        ) : null}
      </span>
    </>
  );
  return (
    <li className="flex items-start gap-1 pointer-coarse:gap-3">
      {external !== null ? (
        <a href={external} target="_blank" rel="noopener noreferrer" className={linkedAction}>
          {content}
        </a>
      ) : href === null ? (
        <span className="flex min-w-0 flex-1 items-start gap-2 p-2 text-sm">{content}</span>
      ) : (
        <button
          type="button"
          className={linkedAction}
          onPointerEnter={warm}
          onFocus={warm}
          onClick={openHref}
        >
          {content}
        </button>
      )}
      {onUnlink ? (
        <IconAction label={`Unlink ${title}`} tooltip="Unlink from thread" onClick={onUnlink}>
          <Unlink2Icon />
        </IconAction>
      ) : null}
    </li>
  );
}

function useInvestigationDisplay(session: ItemSession) {
  const display = sessionDisplay(session);
  const local = useQuietThreadShell(display.thread ? sessionRef(display.thread) : null);
  const original = local && !local.deletedAt && !local.archivedAt;
  return {
    ...display,
    openThread: local && !original ? null : display.thread,
    title: original && !display.checkpointId && local.title.trim() ? local.title : display.title,
  };
}

function SessionActions({
  display,
  currentItemId,
  onOpen,
}: {
  readonly display: ReturnType<typeof useInvestigationDisplay>;
  readonly currentItemId?: string | null;
  readonly onOpen?: (() => void) | undefined;
}) {
  const openOriginal = useOpenOwnedThread();
  const { thread, openThread, checkpointId, publicThreadId } = display;
  if (!thread && !checkpointId && !publicThreadId) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 empty:hidden pointer-coarse:gap-y-4">
      {openThread ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            void openOriginal(sessionRef(openThread), {
              fallback: publicThreadId ?? checkpointId,
              onOpen,
            })
          }
        >
          <ExternalLinkIcon />
          Open thread
        </Button>
      ) : null}
      {publicThreadId && !openThread ? (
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
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex items-center gap-2">
        <OwnerAvatar session={session} size="md" />
        <div className="min-w-0 flex-1">
          <PopoverTitle>
            <span className="block wrap-anywhere">{display.name}</span>
          </PopoverTitle>
          {display.statusLabel ? (
            <p className="mt-1 text-muted-foreground text-xs">
              <ThreadActivity status={display.statusLabel} />
            </p>
          ) : null}
        </div>
      </div>
      <p className="wrap-anywhere text-sm">{display.title}</p>
      <SessionActions display={display} currentItemId={currentItemId} onOpen={onClose} />
      {thread && related.length > 0 ? (
        <div className="mt-1 flex flex-col gap-1 border-t pt-3">
          <p className="text-muted-foreground text-xs">Also linked to</p>
          <ul className="-ms-2 flex flex-col">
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
            {showTitle ? <span className="wrap-anywhere">{display.name}</span> : null}
            <ThreadActivity status={display.statusLabel} />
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

function SessionAvatar({
  session,
  currentItemId,
  size,
  showName,
  showDetails,
}: {
  readonly session: ItemSession;
  readonly currentItemId: string | null;
  readonly size: "sm" | "md";
  readonly showName: boolean;
  readonly showDetails: boolean;
}) {
  const [open, setOpen] = useState(false);
  const display = useInvestigationDisplay(session);
  const openOriginal = useOpenOwnedThread();
  const { openThread, publicThreadId, checkpointId } = display;
  const shared = publicThreadId ?? checkpointId;
  const action =
    openThread || publicThreadId ? "Open thread" : checkpointId ? "View checkpoint" : "";
  const label = [action, display.name, display.title, display.statusLabel]
    .filter(Boolean)
    .join(" · ");
  const badge = (
    <>
      <OwnerAvatar session={session} size={size} status={showName ? "idle" : display.status} />
      {showName ? (
        <>
          <span className="truncate">{display.name}</span>
          <ThreadActivity status={display.statusLabel} compact />
          {action ? <ExternalLinkIcon aria-hidden className="size-3 shrink-0" /> : null}
        </>
      ) : null}
    </>
  );
  const badgeClass =
    "relative flex min-w-0 items-center gap-1.5 rounded-full text-muted-foreground text-xs outline-ring hover:text-foreground focus-visible:z-10 focus-visible:outline-2";
  const direct = openThread ? (
    <button
      type="button"
      className={badgeClass}
      aria-label={label}
      onClick={() => void openOriginal(sessionRef(openThread), { fallback: shared })}
    >
      {badge}
    </button>
  ) : shared ? (
    <PantherLink
      to="/sessions"
      search={{ session: shared }}
      className={badgeClass}
      aria-label={label}
    >
      {badge}
    </PantherLink>
  ) : null;
  return (
    <>
      {direct ? <SharedTooltipTrigger label={label} side="bottom" render={direct} /> : null}
      {!direct || (showDetails && (display.thread || (publicThreadId && checkpointId))) ? (
        <Popover open={open} onOpenChange={setOpen}>
          <SharedTooltipTrigger
            label={direct ? "Thread links" : label}
            side="bottom"
            render={
              <PopoverTrigger
                render={
                  direct ? (
                    <Button
                      size={size === "sm" ? "icon-micro" : "icon-xs"}
                      variant="ghost-muted"
                      aria-label={`Links for ${display.title}`}
                    />
                  ) : (
                    <button type="button" aria-label={label} className={badgeClass} />
                  )
                }
              >
                {direct ? <EllipsisIcon /> : badge}
              </PopoverTrigger>
            }
          />
          <PopoverPopup align="start" width="md" touchBackdrop>
            <SessionDetails
              session={session}
              currentItemId={currentItemId}
              onClose={() => setOpen(false)}
            />
          </PopoverPopup>
        </Popover>
      ) : null}
    </>
  );
}

function SessionOverflow({
  sessions,
  itemId,
  hidden,
  preview,
  className,
}: {
  readonly sessions: ReadonlyArray<ItemSession>;
  readonly itemId: ItemSessionIds;
  readonly hidden: number;
  readonly preview?: ItemSession | undefined;
  readonly className?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={`Show all ${sessions.length} linked investigations`}
            className={cn(
              "flex min-h-6 min-w-6 shrink-0 items-center justify-center gap-1.5 rounded px-1 text-muted-foreground text-xs tabular-nums outline-ring hover:bg-accent hover:text-foreground focus-visible:outline-2",
              className,
            )}
          />
        }
      >
        <span>+{hidden}</span>
        {preview && (
          <OwnerAvatar session={preview} size="sm" status={sessionDisplay(preview).status} />
        )}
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

export function ItemPresence({
  itemId,
  compact = false,
  maxVisible = 4,
  className,
}: {
  readonly itemId: ItemSessionIds;
  /** Faces only, for tight spots such as a Slack message. */
  readonly compact?: boolean;
  readonly maxVisible?: number;
  readonly className?: string;
}) {
  const sessions = visibleItemSessions(useItemSessions(itemId));
  if (sessions.length === 0) return null;
  const shown = sessions.slice(0, maxVisible);
  const hidden = sessions.length - shown.length;
  if (maxVisible === 1 && hidden > 0) {
    return (
      <SessionOverflow
        sessions={sessions}
        itemId={itemId}
        hidden={hidden}
        preview={shown[0]}
        className={className}
      />
    );
  }
  return (
    <div className={cn("flex min-w-0 items-center", compact ? "gap-1" : "gap-2", className)}>
      <div className="flex min-w-0 items-center gap-1">
        {shown.map((session, index) => (
          <SessionAvatar
            key={sessionKey(session, index)}
            session={session}
            currentItemId={matchedItemId(session, itemId)}
            size={compact ? "sm" : "md"}
            showName={!compact && sessions.length === 1}
            showDetails={maxVisible !== 1 && hidden === 0}
          />
        ))}
      </div>
      {hidden > 0 ? <SessionOverflow sessions={sessions} itemId={itemId} hidden={hidden} /> : null}
      {compact || sessions.length === 1 ? null : (
        <span className="min-w-0 truncate text-muted-foreground text-xs">
          {presenceSummary(sessions)}
        </span>
      )}
    </div>
  );
}
