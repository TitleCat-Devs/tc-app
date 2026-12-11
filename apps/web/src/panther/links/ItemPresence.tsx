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
  MessageSquareIcon,
  Unlink2Icon,
  UserIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { usePantherNavigate } from "../panel/pantherRouter";
import { parsePantherHref } from "../panel/pantherSurface";
import { useActiveThreadRef } from "../panel/useActiveThreadRef";
import { usePerson } from "../people/peopleDirectory";
import { externalItemUrl, itemHref, type ItemKind, type ItemRef } from "./itemRef";
import type { ItemSession, SessionStatus } from "./itemSessionsApi";
import { sessionRef, unlinkItemsFromSession, useItemSessions } from "./itemSessionsStore";
import { presenceSummary, sessionDisplay } from "./presenceDisplay";

const KIND_ICONS: Partial<Record<ItemKind, LucideIcon>> = {
  email: MailIcon,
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
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const { status } = sessionDisplay(session);
  const name = person?.name ?? session.ownerName ?? session.owner;
  const photo = person?.photo;
  return (
    <span
      className={cn(
        "relative flex shrink-0 items-center justify-center rounded-full bg-muted font-medium text-muted-foreground uppercase ring-2 ring-background",
        size === "sm" ? "size-4 text-3xs" : "size-6 text-xs",
      )}
    >
      {photo && photo !== failedPhoto ? (
        <img
          src={photo}
          alt=""
          loading="lazy"
          onError={() => setFailedPhoto(photo)}
          className="size-full rounded-full object-cover"
        />
      ) : (
        name.slice(0, 1)
      )}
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
  mine,
  onUnlink,
  onOpen,
}: {
  readonly item: ItemRef;
  readonly mine: boolean;
  readonly onUnlink?: (() => void) | undefined;
  readonly onOpen?: (() => void) | undefined;
}) {
  const navigate = usePantherNavigate();
  const activeThreadRef = useActiveThreadRef();
  // An email's path names the linker's own Gmail thread, which another mailbox doesn't have.
  const href = mine || item.kind !== "email" ? itemHref(item) : null;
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
        <span className="truncate">{item.title || "Untitled"}</span>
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
          aria-label={`Unlink ${item.title || "item"}`}
          className="mt-0.5 shrink-0"
          onClick={onUnlink}
        >
          <Unlink2Icon />
        </Button>
      ) : null}
    </li>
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
  const navigate = useNavigate();
  const display = sessionDisplay(session);
  const thread = display.thread;
  return (
    <div className="flex w-64 flex-col gap-2">
      <div className="flex items-center gap-2">
        <OwnerAvatar session={session} size="md" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-sm">{session.ownerName || session.owner}</p>
          <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
            <StatusDot status={display.status} />
            {display.statusLabel}
          </p>
        </div>
      </div>
      <p className={cn("text-sm", display.hidden && "text-muted-foreground")}>{display.title}</p>
      {session.mine && thread !== null ? (
        <div className="flex items-center gap-1.5">
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              onClose();
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(sessionRef(thread)),
              });
            }}
          >
            <ExternalLinkIcon />
            Open thread
          </Button>
          {currentItemId !== null ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => {
                unlinkItemsFromSession(sessionRef(thread), [currentItemId]);
                onClose();
              }}
            >
              <Unlink2Icon />
              Unlink
            </Button>
          ) : null}
        </div>
      ) : null}
      {session.items.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <p className="text-muted-foreground text-xs">Linked to</p>
          <ul className="-mx-2 flex flex-col">
            {session.items.map((item) => (
              <LinkedItemRow
                key={item.id}
                item={item}
                mine={session.mine}
                onOpen={onClose}
                onUnlink={
                  session.mine && thread !== null
                    ? () => unlinkItemsFromSession(sessionRef(thread), [item.id])
                    : undefined
                }
              />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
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

/**
 * Who has an agent session on the item: a face per session, your own opening its thread and
 * a teammate's showing what they're on. Renders nothing while nobody is.
 */
export function ItemPresence({
  itemId,
  compact = false,
  className,
}: {
  readonly itemId: string | null;
  /** Faces only, for tight spots such as a Slack message. */
  readonly compact?: boolean;
  readonly className?: string;
}) {
  const sessions = useItemSessions(itemId);
  if (sessions.length === 0) return null;
  const shown = sessions.slice(0, MAX_AVATARS);
  const more = sessions.length - shown.length;
  return (
    <div className={cn("flex min-w-0 items-center gap-2", className)}>
      <div className="-space-x-1 flex items-center">
        {shown.map((session, index) => (
          <SessionAvatar
            // Another employee's private session has no thread id to key it by.
            key={`${session.owner}:${session.threadId ?? index}`}
            session={session}
            currentItemId={itemId}
            size={compact ? "sm" : "md"}
          />
        ))}
      </div>
      {more > 0 ? <span className="shrink-0 text-muted-foreground text-xs">+{more}</span> : null}
      {compact ? null : (
        <span className="min-w-0 truncate text-muted-foreground text-xs">
          {presenceSummary(sessions)}
        </span>
      )}
    </div>
  );
}
