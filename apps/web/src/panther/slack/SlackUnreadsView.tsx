import { BellIcon, CheckCheckIcon, InboxIcon, MessagesSquareIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Skeleton } from "~/components/ui/skeleton";

import type { SlackConversation } from "./slackApi";
import { useSlack } from "./slackContext";
import { buildStreamRows, compareTs, conversationName } from "./slackLogic";
import { markKey, useReadMarks } from "./readState";
import {
  EMPTY_LIST,
  loadList,
  markConversationRead,
  useSlackState,
  useUnreadConversations,
  watchSlackList,
} from "./slackStore";
import { ConversationIcon } from "./SlackAvatar";
import { SlackMessageRow } from "./SlackMessageRow";

/** Conversations loaded at once; the rest wait until earlier ones are read. */
const MAX_CONVERSATIONS = 12;
const MAX_MESSAGES = 5;

/** Every unread conversation's new messages in one place, newest conversation first. */
export function SlackUnreadsView() {
  const { directory, selectView } = useSlack();
  const unread = useUnreadConversations();
  const conversations = directory.conversations
    .filter((conversation) => unread.has(conversation.id))
    .toSorted((a, b) =>
      compareTs(directory.latest.get(b.id) ?? "0", directory.latest.get(a.id) ?? "0"),
    );
  const shown = conversations.slice(0, MAX_CONVERSATIONS);
  const shownKey = shown.map((conversation) => conversation.id).join(",");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches Slack history for the unread conversations on screen and has change notices reload it
  useEffect(() => {
    const targets = shownKey
      .split(",")
      .filter((channel) => channel !== "")
      .map((channel) => ({ channel, threadTs: null }));
    for (const target of targets) void loadList(target);
    const unwatch = targets.map(watchSlackList);
    return () => {
      for (const stop of unwatch) stop();
    };
  }, [shownKey]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <h2 className="truncate font-semibold text-sm">All unreads</h2>
        <span className="flex-1" />
        {conversations.length > 0 ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              for (const conversation of conversations) markConversationRead(conversation.id);
            }}
          >
            <CheckCheckIcon />
            Mark all read
          </Button>
        ) : null}
      </div>
      {conversations.length === 0 ? (
        <Empty className="flex-1">
          <EmptyHeader className="max-w-md">
            <EmptyMedia variant="icon">
              <InboxIcon />
            </EmptyMedia>
            <EmptyTitle>You're all caught up</EmptyTitle>
            <EmptyDescription>
              New messages in your channels and direct messages show up here. Muted and hidden
              conversations don't.
            </EmptyDescription>
            <div className="mt-4 flex justify-center gap-2">
              <Button size="sm" variant="outline" onClick={() => selectView({ kind: "activity" })}>
                <BellIcon />
                Show all activity
              </Button>
              <Button size="sm" variant="outline" onClick={() => selectView({ kind: "threads" })}>
                <MessagesSquareIcon />
                Show threads
              </Button>
            </div>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {shown.map((conversation) => (
            <UnreadConversation key={conversation.id} conversation={conversation} />
          ))}
          {conversations.length > shown.length ? (
            <p className="px-5 py-4 text-muted-foreground text-xs">
              {conversations.length - shown.length} more unread conversations show up as you catch
              up.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

function UnreadConversation({ conversation }: { readonly conversation: SlackConversation }) {
  const { directory, openConversation } = useSlack();
  const list = useSlackState((state) => state.lists[conversation.id] ?? EMPTY_LIST);
  const marks = useReadMarks();
  const lastRead = marks[markKey(directory.identity.team_id, conversation.id)];
  const [now] = useState(() => new Date());
  const me = directory.identity.user_id;
  const fresh = list.messages
    .filter(
      (message) =>
        message.user !== me && (lastRead === undefined || compareTs(message.ts, lastRead) > 0),
    )
    .slice(-MAX_MESSAGES);
  const rows = buildStreamRows(fresh, { lastReadTs: null, myUserId: me, now });
  const name = conversationName(conversation, directory.users, me);

  return (
    <section aria-label={name} className="border-b px-5 py-3">
      <div className="mb-2 flex items-center gap-2">
        <ConversationIcon conversation={conversation} users={directory.users} />
        <h3 className="min-w-0 flex-1 truncate font-semibold text-sm">{name}</h3>
        <Button size="xs" variant="ghost" onClick={() => openConversation(conversation.id)}>
          Open
        </Button>
        <Button size="xs" variant="ghost" onClick={() => markConversationRead(conversation.id)}>
          Mark read
        </Button>
      </div>
      {list.status !== "ready" && list.messages.length === 0 ? (
        <div aria-hidden className="flex flex-col gap-2">
          <Skeleton className="h-3 w-2/3" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ) : fresh.length === 0 ? (
        <p className="text-muted-foreground text-xs">New activity. Open it to catch up.</p>
      ) : (
        <div className="-mx-5">
          {rows.map((row) =>
            row.kind === "message" ? (
              <SlackMessageRow
                key={row.key}
                channel={conversation.id}
                message={row.message}
                grouped={row.grouped}
                merged={row.merged}
                context={() =>
                  list.messages.filter((message) => compareTs(message.ts, row.message.ts) <= 0)
                }
                inThread={false}
                focused={false}
                withDay
              />
            ) : null,
          )}
        </div>
      )}
    </section>
  );
}
