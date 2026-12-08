import { EllipsisVerticalIcon, ExternalLinkIcon, LinkIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { fetchPermalink } from "./slackApi";
import { useSlack } from "./slackContext";
import { buildStreamRows, conversationTitle } from "./slackLogic";
import {
  EMPTY_LIST,
  listKey,
  loadList,
  useSlackState,
  watchSlackList,
  type ListTarget,
} from "./slackStore";
import { SlackComposer } from "./SlackComposer";
import { SlackStream, StreamSkeleton, type SlackStreamRow } from "./SlackStream";
import { reportFailure } from "./SlackSidebarMenus";
import { markThreadRead } from "./slackThreads";
import { useVisibleInterval } from "./useVisibleInterval";
import { useLiveFeedConnected } from "../liveEvents";

const THREAD_POLL_MS = 10_000;
const LIVE_THREAD_POLL_MS = 120_000;

export function SlackThreadPanel({
  channel,
  threadTs,
  focusTs,
  onClose,
}: {
  readonly channel: string;
  readonly threadTs: string;
  readonly focusTs: string | null;
  readonly onClose: () => void;
}) {
  const { directory } = useSlack();
  const target: ListTarget = { channel, threadTs };
  const list = useSlackState((state) => state.lists[listKey(target)] ?? EMPTY_LIST);
  const [now] = useState(() => new Date());
  const conversation = directory.conversationsById.get(channel);
  const channelLabel = conversation
    ? conversationTitle(conversation, directory.users, directory.identity.user_id)
    : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the thread's replies from Slack when the panel opens and has change notices reload them
  useEffect(() => {
    void loadList({ channel, threadTs });
    return watchSlackList({ channel, threadTs });
  }, [channel, threadTs]);

  const live = useLiveFeedConnected();
  useVisibleInterval(
    () => void loadList({ channel, threadTs }),
    live ? LIVE_THREAD_POLL_MS : THREAD_POLL_MS,
  );

  const team = directory.identity.team_id;
  const newest = list.messages.at(-1)?.ts;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the open thread as read on this device (localStorage) for the Threads view
  useEffect(() => {
    if (newest !== undefined) markThreadRead(team, { channel, threadTs }, newest);
  }, [team, channel, threadTs, newest]);

  const [parent, ...replies] = list.messages;
  const rows: SlackStreamRow[] = parent
    ? [
        { kind: "message", key: parent.ts, message: parent, grouped: false },
        { kind: "replies", key: "replies", count: replies.length },
        ...buildStreamRows(replies, {
          lastReadTs: null,
          myUserId: directory.identity.user_id,
          now,
        }),
        ...list.pending.map((pending) => ({ kind: "pending" as const, key: pending.id, pending })),
      ]
    : [];

  return (
    <aside
      aria-label="Thread"
      className="flex min-h-0 w-full flex-col bg-background lg:w-[26rem] lg:shrink-0 lg:border-l xl:w-[30rem]"
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-3 pl-5">
        <h2 className="font-semibold text-sm">Thread</h2>
        {channelLabel ? (
          <span className="min-w-0 truncate text-muted-foreground text-xs">{channelLabel}</span>
        ) : null}
        <span className="flex-1" />
        <ThreadMenu channel={channel} threadTs={threadTs} />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button size="icon-sm" variant="ghost" aria-label="Close thread" onClick={onClose} />
            }
          >
            <XIcon />
          </TooltipTrigger>
          <TooltipPopup side="bottom">Close thread (Esc)</TooltipPopup>
        </Tooltip>
      </div>
      {list.status === "error" ? (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>Couldn't load this thread</EmptyTitle>
            <EmptyDescription>{list.error}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : parent === undefined ? (
        <StreamSkeleton />
      ) : (
        <SlackStream
          key={threadTs}
          target={target}
          rows={rows}
          messages={list.messages}
          focusTs={focusTs}
          header={null}
          anchorEnd={false}
        />
      )}
      <div className="shrink-0 px-4 pb-4">
        <SlackComposer
          key={listKey(target)}
          target={target}
          placeholder="Reply…"
          // Slack starts a thread at its parent with the reply box ready, unless opened to a reply.
          autoFocus={focusTs === null}
          {...(channelLabel ? { broadcastLabel: `Also send to ${channelLabel}` } : {})}
        />
      </div>
    </aside>
  );
}

/** Slack's thread header menu. Following a thread and marking it unread have no API for Panther. */
function ThreadMenu({
  channel,
  threadTs,
}: {
  readonly channel: string;
  readonly threadTs: string;
}) {
  const withPermalink = (use: (link: string) => Promise<unknown> | void, failure: string) =>
    void fetchPermalink(channel, threadTs)
      .then(use)
      .catch((error: unknown) => reportFailure(failure, error));
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={<Button size="icon-sm" variant="ghost" aria-label="More thread actions" />}
            />
          }
        >
          <EllipsisVerticalIcon />
        </TooltipTrigger>
        <TooltipPopup side="bottom">More actions</TooltipPopup>
      </Tooltip>
      <MenuPopup align="end">
        <MenuItem
          onClick={() =>
            withPermalink(async (link) => {
              await navigator.clipboard.writeText(link);
              toastManager.add({ type: "success", title: "Link copied" });
            }, "Couldn't copy the link")
          }
        >
          <LinkIcon />
          Copy link
        </MenuItem>
        <MenuItem
          onClick={() =>
            withPermalink(
              (link) => void window.open(link, "_blank", "noopener"),
              "Couldn't open the thread",
            )
          }
        >
          <ExternalLinkIcon />
          Open in Slack
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
