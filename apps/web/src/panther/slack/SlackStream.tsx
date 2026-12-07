import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { AlertCircleIcon, ArrowDownIcon } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";

import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";

import { errorMessage } from "../errorMessage";

import type { SlackMessage } from "./slackApi";
import { useSlack } from "./slackContext";
import { compareTs, type StreamRow } from "./slackLogic";
import {
  EMPTY_LIST,
  discardSend,
  jumpToTime,
  listKey,
  loadNewer,
  retrySend,
  showLatest,
  useSlackState,
  type ListTarget,
  type PendingMessage,
} from "./slackStore";
import { SlackDayDivider } from "./SlackDayDivider";
import { SlackAvatar } from "./SlackAvatar";
import { SlackMessageRow } from "./SlackMessageRow";
import { SlackMrkdwn } from "./SlackMrkdwn";

export type SlackStreamRow =
  | StreamRow
  | { readonly kind: "replies"; readonly key: "replies"; readonly count: number }
  | { readonly kind: "pending"; readonly key: string; readonly pending: PendingMessage };

function Divider({
  children,
  tone = "muted",
}: {
  readonly children: ReactNode;
  readonly tone?: "muted" | "unread";
}) {
  return (
    <div
      role="separator"
      className={
        tone === "unread"
          ? "flex items-center gap-3 px-5 py-1.5 font-semibold text-destructive-foreground text-xs before:h-px before:flex-1 before:bg-destructive/50"
          : "flex items-center gap-3 px-5 pt-4 pb-1 font-medium text-muted-foreground text-xs after:h-px after:flex-1 after:bg-border"
      }
    >
      {children}
    </div>
  );
}

export function PendingRow({
  target,
  pending,
}: {
  readonly target: ListTarget;
  readonly pending: PendingMessage;
}) {
  const { directory } = useSlack();
  const me = directory.users.get(directory.identity.user_id);
  return (
    <div className="flex gap-3 px-5 py-1">
      <div className="w-9 shrink-0">
        <SlackAvatar
          name={me?.real_name ?? directory.identity.user}
          image={me?.profile?.image_48}
        />
      </div>
      <div className="min-w-0 flex-1 text-sm">
        <div className={pending.status === "sending" ? "opacity-60" : undefined}>
          {pending.file ? (
            <p className="text-muted-foreground">Uploading {pending.file.name}…</p>
          ) : null}
          {pending.text ? <SlackMrkdwn text={pending.text} /> : null}
        </div>
        {pending.status === "sending" ? (
          <p className="flex items-center gap-1 text-muted-foreground text-xs">
            <Spinner size="xs" />
            Sending
          </p>
        ) : (
          <div className="mt-1 flex flex-wrap items-center gap-2 text-destructive-foreground text-xs">
            <AlertCircleIcon className="size-3.5" />
            <span>Not sent{pending.error ? `: ${pending.error}` : ""}</span>
            <Button size="xs" variant="outline" onClick={() => retrySend(target, pending.id)}>
              Retry
            </Button>
            <Button size="xs" variant="ghost-muted" onClick={() => discardSend(target, pending.id)}>
              Discard
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

// Past this distance from the newest message, "Jump to latest" shows.
const JUMP_THRESHOLD_PX = 480;
/** Room for the day pill stuck over the top of the pane. */
const STUCK_PILL_PX = 40;

type Opening =
  /** The route's target message, highlighted. */
  | { readonly kind: "focus"; readonly ts: string }
  /** A "Jump to…" date; null opens at the newest messages. */
  | { readonly kind: "jump"; readonly id: number; readonly ts: string | null }
  /** Where you were reading when you left. */
  | { readonly kind: "restore"; readonly ts: string; readonly offset: number }
  | { readonly kind: "latest" };

// Reading positions of conversations left mid-history, for this session.
const readingPositions = new Map<string, { readonly ts: string; readonly offset: number }>();

function readingPosition(list: LegendListRef | null) {
  if (list === null) return null;
  const state = list.getState();
  if (state.distanceFromEnd < 8) return null;
  const first = list.anchorVisibleContent({ hold: false });
  if (first === undefined) return null;
  const rows = state.data as ReadonlyArray<SlackStreamRow>;
  const row = rows.slice(state.indexByKey(first.key) ?? 0).find((item) => item.kind === "message");
  const anchor = row && list.anchorVisibleContent({ key: row.key, hold: false });
  return row && anchor ? { ts: row.key, offset: anchor.offset } : null;
}

/**
 * Opening at the newest messages, Slack starts a newest message or run of unread messages that
 * doesn't fit at its beginning, and shows a conversation's intro when it's just above.
 */
function settleAtLatest(list: LegendListRef | null) {
  if (list === null) return;
  const rows = list.getState().data as ReadonlyArray<SlackStreamRow>;
  const unread = rows.findIndex((row) => row.kind === "unread");
  const index = unread >= 0 ? unread : rows.findLastIndex((row) => row.kind === "message");
  const target = rows[index];
  if (target === undefined) return;
  const anchor = list.anchorVisibleContent({ key: target.key, hold: false });
  if (anchor === undefined || anchor.offset <= 0) return;
  if (index <= rows.findIndex((row) => row.kind === "message")) {
    void list.scrollToOffset({ offset: 0, animated: false });
    return;
  }
  const day = rows[index - 1]?.kind === "day";
  void list.scrollToIndex({
    index: day ? index - 1 : index,
    viewOffset: day ? 0 : STUCK_PILL_PX,
    animated: false,
  });
}

function StreamDay({
  label,
  index,
  listRef,
  onJump,
}: {
  readonly label: string;
  readonly index: number;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly onJump?: (oldest: string) => void;
}) {
  const stuck = useSyncExternalStore(
    (onChange) => listRef.current?.getState().listen("activeStickyIndex", onChange) ?? (() => {}),
    () => listRef.current?.getState().activeStickyIndex === index,
  );
  return <SlackDayDivider label={label} stuck={stuck} {...(onJump ? { onJump } : {})} />;
}

/** A virtualized, bottom-anchored message list; scrolling to the top asks for older history. */
export function SlackStream({
  target,
  rows,
  messages,
  focusTs,
  header,
  anchorEnd = true,
  onStartReached,
}: {
  readonly target: ListTarget;
  readonly rows: ReadonlyArray<SlackStreamRow>;
  readonly messages: ReadonlyArray<SlackMessage>;
  readonly focusTs: string | null;
  readonly header: ReactNode;
  /**
   * A conversation: bottom-aligned, sticky days with "Jump to…", and its reading position kept.
   * A thread reads from its parent down.
   */
  readonly anchorEnd?: boolean;
  readonly onStartReached?: () => void;
}) {
  const { directory } = useSlack();
  const listRef = useRef<LegendListRef | null>(null);
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  const key = listKey(target);
  const { jump, hasNewer } = useSlackState((state) => state.lists[key] ?? EMPTY_LIST);
  const jumpId = jump?.id ?? null;

  const [opening, setOpening] = useState<Opening>(() => {
    if (focusTs !== null) return { kind: "focus", ts: focusTs };
    const saved = anchorEnd ? readingPositions.get(key) : undefined;
    return saved ? { kind: "restore", ...saved } : { kind: "latest" };
  });
  const [sources, setSources] = useState({ focusTs, jumpId });
  if (sources.focusTs !== focusTs || sources.jumpId !== jumpId) {
    setSources({ focusTs, jumpId });
    if (jump !== null && jumpId !== sources.jumpId) setOpening({ kind: "jump", ...jump });
    else if (focusTs !== null) setOpening({ kind: "focus", ts: focusTs });
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves the reading position (module memory) as the list unmounts, while its layout is still measurable
  useLayoutEffect(() => {
    if (!anchorEnd) return;
    const list = listRef;
    return () => {
      const position = readingPosition(list.current);
      if (position === null) readingPositions.delete(key);
      else readingPositions.set(key, position);
    };
  }, [anchorEnd, key]);

  const lastPending = rows.findLast((row) => row.kind === "pending")?.key ?? null;
  const [pendingOnOpen] = useState(lastPending);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the list (DOM) to a message you just sent, like Slack
  useEffect(() => {
    if (lastPending !== null && lastPending !== pendingOnOpen) {
      void listRef.current?.scrollToEnd({ animated: true });
    }
  }, [lastPending, pendingOnOpen]);

  const openingTs = opening.kind === "latest" ? null : opening.ts;
  const targetIndex =
    openingTs === null
      ? -1
      : rows.findIndex((row) => row.kind === "message" && row.message.ts === openingTs);
  const openingKey =
    opening.kind === "focus"
      ? `focus-${opening.ts}`
      : opening.kind === "jump"
        ? `jump-${opening.id}`
        : opening.kind;
  const firstMessage = rows.findIndex((row) => row.kind === "message");
  const initialScroll =
    targetIndex < 0
      ? { initialScrollAtEnd: anchorEnd }
      : opening.kind === "jump" && targetIndex === firstMessage
        ? {}
        : opening.kind === "focus"
          ? { initialScrollIndex: { index: targetIndex, viewPosition: 0.4 } }
          : opening.kind === "restore"
            ? { initialScrollIndex: { index: targetIndex, viewOffset: -opening.offset } }
            : rows[targetIndex - 1]?.kind === "day"
              ? { initialScrollIndex: { index: targetIndex - 1 } }
              : { initialScrollIndex: { index: targetIndex, viewOffset: STUCK_PILL_PX } };
  const stickyDays = anchorEnd
    ? rows.flatMap((row, index) => (row.kind === "day" ? [index] : []))
    : undefined;

  const contextBefore = (ts: string) => () =>
    messages.filter((message) => compareTs(message.ts, ts) <= 0);
  const onJump = anchorEnd
    ? (oldest: string) =>
        void jumpToTime(target, oldest).catch((error: unknown) =>
          toastManager.add({
            type: "error",
            title: "Couldn't jump to that date",
            description: errorMessage(error),
          }),
        )
    : undefined;
  const jumpToLatest = () => {
    setAwayFromEnd(false);
    if (!hasNewer) {
      void listRef.current?.scrollToEnd({ animated: true });
      return;
    }
    void showLatest(target).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Couldn't load the latest messages",
        description: errorMessage(error),
      }),
    );
  };

  return (
    // isolate: the list's sticky day headers carry a high z-index that must not rise over dialogs.
    <div className="relative isolate flex min-h-0 flex-1 flex-col">
      <LegendList<SlackStreamRow>
        // Each opening mounts a fresh list placed on its target: the initial scroll keeps
        // correcting as rows get measured, where a later scrollToIndex lands by estimated heights.
        key={targetIndex < 0 ? `${openingKey}-end` : openingKey}
        ref={listRef}
        data={[...rows]}
        extraData={{ directory, focusTs }}
        keyExtractor={(row) => row.key}
        getItemType={(row) => row.kind}
        estimatedItemSize={64}
        {...initialScroll}
        {...(stickyDays ? { stickyHeaderIndices: stickyDays } : {})}
        onReady={() => {
          if (anchorEnd && targetIndex < 0 && opening.kind !== "focus") {
            settleAtLatest(listRef.current);
          }
        }}
        maintainScrollAtEnd={!hasNewer}
        maintainVisibleContentPosition
        alignItemsAtEnd={anchorEnd}
        onStartReached={onStartReached ?? null}
        onStartReachedThreshold={0.5}
        onEndReached={hasNewer ? () => void loadNewer(target) : null}
        onEndReachedThreshold={0.5}
        onScroll={() => {
          const state = listRef.current?.getState();
          if (state) setAwayFromEnd(state.distanceFromEnd > JUMP_THRESHOLD_PX);
        }}
        className="h-full min-h-0 flex-1"
        // Spacing lives in measured header/footer rows: the list's end-of-content math ignores
        // container padding and would scroll by that much right after the first render.
        ListHeaderComponent={<div className="pt-3">{header}</div>}
        // Below a jumped-to window, newer pages load as the end comes into view.
        ListFooterComponent={<div className={hasNewer ? "h-24" : "h-3"} />}
        renderItem={({ item, index }) => {
          switch (item.kind) {
            case "day":
              return (
                <StreamDay
                  label={item.label}
                  index={index}
                  listRef={listRef}
                  {...(onJump ? { onJump } : {})}
                />
              );
            case "unread":
              return <Divider tone="unread">New messages</Divider>;
            case "replies":
              return (
                <Divider>
                  {item.count} {item.count === 1 ? "reply" : "replies"}
                </Divider>
              );
            case "pending":
              return <PendingRow target={target} pending={item.pending} />;
            case "message":
              return (
                <SlackMessageRow
                  channel={target.channel}
                  message={item.message}
                  grouped={item.grouped}
                  merged={item.merged}
                  inThread={target.threadTs !== null}
                  focused={item.message.ts === focusTs}
                  context={contextBefore(item.message.ts)}
                />
              );
          }
        }}
      />
      {awayFromEnd || hasNewer ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center">
          <Button
            size="xs-pill"
            variant="outline"
            className="pointer-events-auto"
            onClick={jumpToLatest}
          >
            <ArrowDownIcon />
            Jump to latest
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function SkeletonMessage({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex gap-3 px-5">
      <Skeleton shape="card" className="size-9 shrink-0" />
      <div className="flex min-w-0 max-w-xl flex-1 flex-col gap-2 pt-1">
        <Skeleton className="h-3 w-28" />
        {children}
      </div>
    </div>
  );
}

/** Message-shaped placeholders while history loads. */
export function StreamSkeleton() {
  return (
    <div
      aria-hidden
      className="flex min-h-0 flex-1 flex-col justify-end gap-4 overflow-hidden pb-4"
    >
      <SkeletonMessage>
        <Skeleton className="h-3 w-4/5" />
        <Skeleton className="h-3 w-3/5" />
      </SkeletonMessage>
      <SkeletonMessage>
        <Skeleton className="h-3 w-2/3" />
      </SkeletonMessage>
      <SkeletonMessage>
        <Skeleton className="h-3 w-11/12" />
        <Skeleton className="h-3 w-4/5" />
        <Skeleton className="h-3 w-1/3" />
      </SkeletonMessage>
      <SkeletonMessage>
        <Skeleton className="h-3 w-1/2" />
      </SkeletonMessage>
    </div>
  );
}
