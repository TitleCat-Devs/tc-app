import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { AlertCircleIcon, ArrowDownIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Skeleton } from "~/components/ui/skeleton";
import { Spinner } from "~/components/ui/spinner";

import type { SlackMessage } from "./slackApi";
import { useSlack } from "./slackContext";
import { compareTs, type StreamRow } from "./slackLogic";
import { discardSend, retrySend, type ListTarget, type PendingMessage } from "./slackStore";
import { SlackAvatar } from "./SlackAvatar";
import { SlackMessageRow } from "./SlackMessageRow";
import { SlackMrkdwn } from "./SlackMrkdwn";

export type SlackStreamRow =
  | StreamRow
  | { readonly kind: "replies"; readonly key: "replies"; readonly count: number }
  | { readonly kind: "pending"; readonly key: string; readonly pending: PendingMessage };

// Past this distance from the newest message, "Jump to latest" shows.
const JUMP_THRESHOLD_PX = 480;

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
  /** Bottom-aligns a short list, like a conversation; a thread reads from its parent down. */
  readonly anchorEnd?: boolean;
  readonly onStartReached?: () => void;
}) {
  const { directory } = useSlack();
  const listRef = useRef<LegendListRef | null>(null);
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  const focusIndex =
    focusTs === null
      ? -1
      : rows.findIndex((row) => row.kind === "message" && row.message.ts === focusTs);

  const contextBefore = (ts: string) => () =>
    messages.filter((message) => compareTs(message.ts, ts) <= 0);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <LegendList<SlackStreamRow>
        // A jump target mounts a fresh list that opens on it: the initial scroll keeps correcting
        // as rows get measured, where a later scrollToIndex lands by estimated heights.
        key={focusIndex < 0 ? "end" : `focus-${focusTs}`}
        ref={listRef}
        data={[...rows]}
        extraData={{ directory, focusTs }}
        keyExtractor={(row) => row.key}
        getItemType={(row) => row.kind}
        estimatedItemSize={64}
        initialScrollAtEnd={focusIndex < 0}
        {...(focusIndex < 0
          ? {}
          : { initialScrollIndex: { index: focusIndex, viewPosition: 0.4 } })}
        maintainScrollAtEnd
        maintainVisibleContentPosition
        alignItemsAtEnd={anchorEnd}
        onStartReached={onStartReached ?? null}
        onStartReachedThreshold={0.5}
        onScroll={() => {
          const state = listRef.current?.getState();
          if (state) setAwayFromEnd(state.distanceFromEnd > JUMP_THRESHOLD_PX);
        }}
        className="h-full min-h-0 flex-1"
        // Spacing lives in measured header/footer rows: the list's end-of-content math ignores
        // container padding and would scroll by that much right after the first render.
        ListHeaderComponent={<div className="pt-3">{header}</div>}
        ListFooterComponent={<div className="h-3" />}
        renderItem={({ item }) => {
          switch (item.kind) {
            case "day":
              return <Divider>{item.label}</Divider>;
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
                  inThread={target.threadTs !== null}
                  focused={item.message.ts === focusTs}
                  context={contextBefore(item.message.ts)}
                />
              );
          }
        }}
      />
      {awayFromEnd ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <Button
            size="xs-pill"
            variant="outline"
            className="pointer-events-auto"
            onClick={() => {
              setAwayFromEnd(false);
              void listRef.current?.scrollToEnd({ animated: true });
            }}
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
