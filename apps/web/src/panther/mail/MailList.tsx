import { PaperclipIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useLayoutEffect, useRef } from "react";

import { Skeleton } from "../../components/ui/skeleton";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { formatRelativeElapsed } from "../../timestampFormat";
import { ItemPresence } from "../links/ItemPresence";
import type { ItemSessionIds } from "../links/itemSessionsStore";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { formatListDate } from "./mailModel";

const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function MailTime({ timestamp }: { readonly timestamp: number }) {
  const now = new Date(`${useNowMinute()}Z`);
  const date = new Date(timestamp);
  if (!timestamp || !Number.isFinite(date.getTime())) return null;
  const elapsed = now.getTime() - timestamp;
  return (
    <time
      dateTime={date.toISOString()}
      aria-label={fullDate.format(date)}
      className="shrink-0 whitespace-nowrap text-xs tabular-nums"
    >
      {elapsed >= -60_000 && elapsed < 86_400_000
        ? formatRelativeElapsed(elapsed).label
        : formatListDate(timestamp, now)}
    </time>
  );
}

export function useMailListFocus(threadId: string | null | undefined, view: string) {
  const panel = usePantherPanelHost();
  const list = useRef<HTMLElement>(null);
  const previous = useRef({ view, threadId });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore keyboard focus after the reader gives the pane back to the same folder
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { view, threadId };
    if (threadId || !last.threadId || view !== last.view || panel?.active === false) return;
    list.current
      ?.querySelector<HTMLButtonElement>(
        `[data-thread-id="${CSS.escape(last.threadId)}"] [data-mail-open]`,
      )
      ?.focus();
  }, [threadId, view, panel?.active]);
  return list;
}

function moveFocus(event: KeyboardEvent<HTMLUListElement>) {
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    !(event.target instanceof HTMLElement) ||
    !event.target.hasAttribute("data-mail-open")
  )
    return;
  const row = event.target.closest("li");
  const target =
    event.key === "ArrowDown"
      ? row?.nextElementSibling
      : event.key === "ArrowUp"
        ? row?.previousElementSibling
        : event.key === "Home"
          ? event.currentTarget.firstElementChild
          : event.key === "End"
            ? event.currentTarget.lastElementChild
            : null;
  const button = target?.querySelector<HTMLButtonElement>("[data-mail-open]");
  if (!button) return;
  event.preventDefault();
  button.focus();
}

export function MailList({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <ul className="@container/threads" aria-label={label} onKeyDown={moveFocus}>
      {children}
    </ul>
  );
}

const rowLayout =
  "flex min-h-16 items-start gap-2 border-b border-border/70 py-3 pe-3 ps-6 @2xl/threads:gap-4 @2xl/threads:pe-5 @2xl/threads:ps-9";
const messageLayout =
  "grid min-w-0 flex-1 grid-cols-1 items-start gap-y-0.5 text-start text-sm @2xl/threads:grid-cols-[clamp(10rem,23cqi,18rem)_minmax(0,1fr)] @2xl/threads:gap-x-5";

export function MailListRow({
  id,
  sender,
  count,
  subject,
  snippet,
  timestamp,
  attachment,
  unread,
  itemId,
  metadata,
  actions,
  quickActions,
  onOpen,
}: {
  readonly id: string;
  readonly sender: string;
  readonly count: number;
  readonly subject: string | null;
  readonly snippet: string;
  readonly timestamp: number;
  readonly attachment?: boolean | undefined;
  readonly unread?: boolean;
  readonly itemId: ItemSessionIds;
  readonly metadata?: ReactNode;
  readonly actions?: ReactNode;
  readonly quickActions?: ReactNode;
  readonly onOpen: () => void;
}) {
  const timeId = useId();
  return (
    <li
      data-thread-id={id}
      className={cn(
        rowLayout,
        "group/row relative hover:bg-accent/50 focus-within:bg-info/10 active:bg-info/15",
        unread && "bg-card",
      )}
    >
      <button
        type="button"
        data-mail-open=""
        aria-describedby={timeId}
        onClick={onOpen}
        className={cn(
          messageLayout,
          "cursor-pointer outline-none before:absolute before:inset-0 focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring",
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5 text-start">
          {unread ? (
            <span className="absolute start-2.5 size-2 rounded-full bg-info @2xl/threads:start-4">
              <span className="sr-only">Unread</span>
            </span>
          ) : null}
          <span dir="auto" className={cn("truncate", unread ? "font-bold" : "font-semibold")}>
            {sender}
          </span>
          {count > 1 ? (
            <span className="text-muted-foreground text-xs tabular-nums">{count}</span>
          ) : null}
        </span>
        <span className="min-w-0 @2xl/threads:col-start-2 @2xl/threads:row-span-2">
          <span className="flex items-center gap-1.5">
            <span
              dir="auto"
              className={cn("truncate", unread ? "font-semibold" : "text-foreground/90")}
            >
              {subject || "(no subject)"}
            </span>
            {attachment ? (
              <PaperclipIcon
                aria-label="Has attachments"
                className="size-4 shrink-0 text-muted-foreground"
              />
            ) : null}
          </span>
          {snippet ? (
            <span
              dir="auto"
              className="mt-0.5 line-clamp-2 text-muted-foreground text-xs leading-4.5 wrap-anywhere @lg/threads:line-clamp-1"
            >
              {snippet}
            </span>
          ) : null}
        </span>
        {metadata ? (
          <span className="relative mt-0.5 flex min-w-0 items-center gap-1 text-xs @2xl/threads:col-start-1">
            {metadata}
          </span>
        ) : null}
      </button>
      <div
        className={cn(
          "flex shrink-0 flex-col items-end",
          actions && "-my-1 min-w-20 max-sm:min-w-23",
        )}
      >
        <span
          id={timeId}
          className={cn(
            "pointer-events-none flex items-center",
            actions ? "h-7 max-sm:h-8" : "h-5",
            quickActions && "group-focus-within/row:sr-only group-hover/row:sr-only",
            unread ? "font-medium text-info-foreground" : "text-muted-foreground",
          )}
        >
          <MailTime timestamp={timestamp} />
        </span>
        {quickActions ? (
          <div className="-me-1.5 relative hidden items-center group-focus-within/row:flex group-hover/row:flex">
            {quickActions}
          </div>
        ) : null}
        <div className="relative flex items-center gap-1.5">
          {itemId && <ItemPresence itemId={itemId} compact />}
          {actions}
        </div>
      </div>
    </li>
  );
}

export function MailListSkeleton() {
  return (
    <ul className="@container/threads" aria-busy="true" aria-label="Loading conversations">
      {Array.from({ length: 10 }, (_, index) => (
        <li key={index} className={rowLayout}>
          <div className={messageLayout}>
            <Skeleton className="my-1 h-3 w-3/5" />
            <div className="min-w-0">
              <Skeleton className="my-1 h-3 w-4/5" />
              <Skeleton className="mt-2.5 h-3 w-full" />
            </div>
          </div>
          <Skeleton className="mt-1 h-3 w-12" />
        </li>
      ))}
    </ul>
  );
}
