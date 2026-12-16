import { PaperclipIcon, StarIcon, XIcon } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { Skeleton } from "../../components/ui/skeleton";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { formatRelativeElapsed } from "../../timestampFormat";
import { ADD_TO_THREAD_TOOLTIP } from "@t3tools/shared/panther/addToThread";
import { AddToThreadIcon } from "../AddToThreadIcon";
import { ItemPresence } from "../links/ItemPresence";
import type { ItemSessionIds } from "../links/itemSessionsStore";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { PANTHER_PAGE_CONTENT } from "../PantherPage";
import { IconAction } from "../ui/IconAction";
import type { ThreadProgress } from "./gmailApi";
import { formatListDate } from "./mailModel";

const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function MailTime({ timestamp }: { readonly timestamp: number }) {
  const now = new Date(`${useNowMinute()}Z`);
  const date = new Date(timestamp);
  if (!timestamp || !Number.isFinite(date.getTime())) return null;
  const elapsed = now.getTime() - timestamp;
  const relative =
    elapsed >= -60_000 && elapsed < 86_400_000 ? formatRelativeElapsed(elapsed) : null;
  return (
    <time
      dateTime={date.toISOString()}
      aria-label={fullDate.format(date)}
      className="shrink-0 whitespace-nowrap text-xs tabular-nums"
    >
      {relative?.value ?? formatListDate(timestamp, now)}
      {relative?.suffix && <span className="@max-sm/threads:hidden"> {relative.suffix}</span>}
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

const rowLayout = `${PANTHER_PAGE_CONTENT} grid grid-cols-[minmax(0,1fr)_auto] grid-rows-[minmax(2.25rem,auto)_auto] items-center gap-x-2 border-b border-border/70 pt-1 pb-2 ps-5 sm:grid-rows-[minmax(2rem,auto)_auto] @xl/threads:flex @xl/threads:min-h-11 @xl/threads:gap-3 @xl/threads:py-0`;
const messageLayout =
  "col-span-full row-span-2 row-start-1 grid min-w-0 flex-1 grid-cols-subgrid grid-rows-subgrid items-center text-start text-sm @xl/threads:grid-cols-[clamp(8rem,21cqi,16rem)_auto_minmax(0,1fr)] @xl/threads:gap-x-3";

type AddConversation = (
  signal: AbortSignal,
  newThread: boolean,
  onProgress: ThreadProgress,
) => Promise<void>;

function MailRowEnd({
  timeId,
  timestamp,
  itemId,
  unread,
  starred,
  actions,
  onAddToThread,
}: {
  readonly timeId: string;
  readonly timestamp: number;
  readonly itemId: ItemSessionIds;
  readonly unread: boolean;
  readonly starred: boolean;
  readonly actions: ReactNode;
  readonly onAddToThread: AddConversation | undefined;
}) {
  const [progress, setProgress] = useState<{ loaded: number; total: number } | null>(null);
  const request = useRef<AbortController | null>(null);
  const enabled = !!onAddToThread;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop the conversation read when its row or mailbox goes away
  useEffect(() => {
    if (!enabled) return;
    return () => request.current?.abort();
  }, [enabled]);

  const attach = async (newThread: boolean) => {
    if (request.current) {
      request.current.abort();
      return;
    }
    if (!onAddToThread) return;
    const controller = new AbortController();
    request.current = controller;
    setProgress({ loaded: 0, total: 0 });
    await onAddToThread(controller.signal, newThread, (loaded, total) =>
      setProgress({ loaded, total }),
    );
    request.current = null;
    setProgress(null);
  };

  return (
    <div className="col-start-2 row-start-1 flex shrink-0 items-center gap-2 @xl/threads:gap-3">
      <div className="flex items-center pointer-coarse:gap-2 sm:pointer-coarse:gap-3">
        {progress ? (
          <span className="inline-flex items-center gap-1 whitespace-nowrap text-muted-foreground text-xs tabular-nums">
            {progress.total > 0 && progress.loaded < progress.total ? (
              <span
                role="progressbar"
                aria-label="Loading conversation"
                aria-valuenow={progress.loaded}
                aria-valuemax={progress.total}
              >
                {progress.loaded}/{progress.total}
              </span>
            ) : (
              <span role="status">{progress.total ? "Preparing…" : "Loading…"}</span>
            )}
          </span>
        ) : actions ? (
          <div className="relative hidden items-center whitespace-nowrap group-has-focus-visible/row:flex group-hover/row:flex pointer-coarse:flex pointer-coarse:gap-2 sm:pointer-coarse:gap-3">
            {actions}
          </div>
        ) : null}
        <div className="pointer-events-none grid items-center justify-items-end pointer-coarse:flex pointer-coarse:gap-1 @max-md/threads:pointer-coarse:flex-col">
          <span
            id={timeId}
            className={cn(
              "col-start-1 row-start-1 flex items-center gap-1.5",
              progress && "hidden",
              onAddToThread &&
                "not-pointer-coarse:group-has-focus-visible/row:hidden not-pointer-coarse:group-hover/row:hidden",
              unread ? "font-medium text-info-foreground" : "text-muted-foreground",
            )}
          >
            <MailTime timestamp={timestamp} />
            {starred && (
              <StarIcon
                aria-label="Starred"
                className="size-4 fill-warning text-warning group-has-focus-visible/row:invisible group-hover/row:invisible pointer-coarse:hidden"
              />
            )}
          </span>
          {onAddToThread && (
            <div
              className={cn(
                "pointer-events-auto col-start-1 row-start-1",
                !progress &&
                  "invisible group-has-focus-visible/row:visible group-hover/row:visible pointer-coarse:visible",
              )}
            >
              <IconAction
                label={progress ? "Cancel loading conversation" : "Add conversation to thread"}
                tooltip={progress ? undefined : ADD_TO_THREAD_TOOLTIP}
                onClick={(event) => void attach(event.shiftKey)}
              >
                {progress ? <XIcon /> : <AddToThreadIcon />}
              </IconAction>
            </div>
          )}
        </div>
      </div>
      {itemId && <ItemPresence itemId={itemId} className="relative" compact maxVisible={1} />}
    </div>
  );
}

export function MailListRow({
  id,
  sender,
  count,
  subject,
  snippet,
  timestamp,
  attachment,
  unread = false,
  starred = false,
  itemId,
  metadata,
  actions,
  onAddToThread,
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
  readonly starred?: boolean;
  readonly itemId: ItemSessionIds;
  readonly metadata?: ReactNode;
  readonly actions?: ReactNode;
  readonly onAddToThread?: AddConversation | undefined;
  readonly onOpen: () => void;
}) {
  const timeId = useId();
  const active = usePantherPanelHost()?.active !== false;
  return (
    <li
      data-thread-id={id}
      className={cn(
        rowLayout,
        "group/row relative hover:bg-accent/50 has-focus-visible:bg-info/10 active:bg-info/15",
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
        <span className="flex min-w-0 items-center gap-2 @xl/threads:contents">
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-start">
            {unread ? (
              <span className="absolute start-2 size-1.5 rounded-full bg-info">
                <span className="sr-only">Unread</span>
              </span>
            ) : null}
            <span
              dir="auto"
              className={cn(
                "truncate",
                unread ? "font-semibold" : "font-medium @xl/threads:font-normal",
              )}
            >
              {sender}
            </span>
            {count > 1 ? (
              <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{count}</span>
            ) : null}
          </span>
          {metadata ? (
            <span
              className={cn(
                "relative flex min-w-0 max-w-[42cqi] items-center gap-1 overflow-hidden text-xs @xl/threads:max-w-[18cqi]",
                actions &&
                  "@max-sm/threads:group-hover/row:sr-only @max-sm/threads:group-has-focus-visible/row:sr-only @max-md/threads:pointer-coarse:sr-only",
              )}
            >
              {metadata}
            </span>
          ) : null}
        </span>
        <span
          className={cn(
            "col-span-full flex min-w-0 items-start gap-1.5 @xl/threads:items-center",
            metadata ? "@xl/threads:col-start-3" : "@xl/threads:col-start-2",
          )}
        >
          <span className="flex min-w-0 flex-col gap-0.5 @xl/threads:block @xl/threads:truncate">
            <bdi className={cn("truncate", unread ? "font-semibold" : "text-foreground/90")}>
              {subject || "(no subject)"}
            </bdi>
            {snippet && (
              <span className="truncate text-muted-foreground text-xs @xl/threads:text-sm">
                <span className="hidden @xl/threads:inline"> · </span>
                <bdi>{snippet}</bdi>
              </span>
            )}
          </span>
          {attachment ? (
            <PaperclipIcon
              aria-label="Has attachments"
              className="size-4 shrink-0 text-muted-foreground"
            />
          ) : null}
        </span>
      </button>
      <MailRowEnd
        timeId={timeId}
        timestamp={timestamp}
        itemId={active ? itemId : null}
        unread={unread}
        starred={starred}
        actions={actions}
        onAddToThread={active ? onAddToThread : undefined}
      />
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
            <Skeleton className="col-span-full my-1 h-3 w-4/5 @xl/threads:col-start-2" />
          </div>
          <Skeleton className="col-start-2 row-start-1 h-3 w-12" />
        </li>
      ))}
    </ul>
  );
}
