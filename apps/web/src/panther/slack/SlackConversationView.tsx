import {
  ArrowLeftIcon,
  ExternalLinkIcon,
  HashIcon,
  LockIcon,
  BotMessageSquareIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";

import { getReadMark, markKey } from "./readState";
import { fetchPermalink, type SlackConversation } from "./slackApi";
import { useSlack } from "./slackContext";
import { buildStreamRows, conversationName } from "./slackLogic";
import {
  EMPTY_LIST,
  dismissMissingFocus,
  listKey,
  loadList,
  loadOlder,
  markConversationRead,
  useSlackState,
  type ListTarget,
} from "./slackStore";
import { SlackAvatar } from "./SlackAvatar";
import { SlackComposer } from "./SlackComposer";
import { SlackStream, StreamLoading, type SlackStreamRow } from "./SlackStream";
import { useVisibleInterval } from "./useVisibleInterval";

const CONVERSATION_POLL_MS = 10_000;

export function ConversationIcon({ conversation }: { readonly conversation: SlackConversation }) {
  const { directory } = useSlack();
  if (conversation.is_im) {
    const user = directory.users.get(conversation.user ?? "");
    return (
      <SlackAvatar
        size="sm"
        name={user?.real_name ?? user?.name ?? "?"}
        image={user?.profile?.image_48}
      />
    );
  }
  if (conversation.is_mpim) return <UsersIcon className="size-4 shrink-0" />;
  if (conversation.is_private) return <LockIcon className="size-4 shrink-0" />;
  return <HashIcon className="size-4 shrink-0" />;
}

async function openPermalink(channel: string, ts: string) {
  try {
    window.open(await fetchPermalink(channel, ts), "_blank", "noopener");
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Couldn't open the message",
      description: String(error),
    });
  }
}

export function SlackConversationView({
  conversation,
  focusTs,
  onBack,
}: {
  readonly conversation: SlackConversation;
  readonly focusTs: string | null;
  readonly onBack: () => void;
}) {
  const { directory, askAgent } = useSlack();
  const target: ListTarget = { channel: conversation.id, threadTs: null };
  const list = useSlackState((state) => state.lists[listKey(target)] ?? EMPTY_LIST);
  const readKey = markKey(directory.identity.team_id, conversation.id);
  // The unread divider stays where it was on arrival, even after the mark moves forward.
  const [lastReadOnOpen] = useState(() => getReadMark(readKey) ?? null);
  const [now] = useState(() => new Date());
  const name = conversationName(conversation, directory.users, directory.identity.user_id);
  const newestTs = list.messages.at(-1)?.ts;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads this conversation's history from Slack when it opens
  useEffect(() => {
    void loadList({ channel: conversation.id, threadTs: null }, focusTs);
  }, [conversation.id, focusTs]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the local read mark (localStorage) as new messages arrive while the conversation is open
  useEffect(() => {
    if (newestTs !== undefined && document.visibilityState === "visible")
      markConversationRead(conversation.id);
  }, [conversation.id, newestTs]);

  useVisibleInterval(
    () => void loadList({ channel: conversation.id, threadTs: null }),
    CONVERSATION_POLL_MS,
  );

  const rows: SlackStreamRow[] = [
    ...buildStreamRows(list.messages, {
      lastReadTs: lastReadOnOpen,
      myUserId: directory.identity.user_id,
      now,
    }),
    ...list.pending.map((pending) => ({ kind: "pending" as const, key: pending.id, pending })),
  ];
  const topic = conversation.topic?.value || conversation.purpose?.value;
  const placeholder =
    conversation.is_im || conversation.is_mpim ? `Message ${name}` : `Message #${name}`;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Back to conversations"
          className="md:hidden"
          onClick={onBack}
        >
          <ArrowLeftIcon />
        </Button>
        <ConversationIcon conversation={conversation} />
        <h2 className="truncate font-semibold text-sm">{name}</h2>
        {topic ? (
          <span className="hidden min-w-0 truncate text-muted-foreground text-xs lg:inline">
            {topic}
          </span>
        ) : null}
        <span className="min-w-0 flex-1" />
        <Button
          size="xs"
          variant="ghost"
          disabled={list.messages.length === 0}
          onClick={() => {
            const last = list.messages.at(-1);
            if (last) askAgent(conversation.id, last, list.messages);
          }}
        >
          <BotMessageSquareIcon />
          <span className="hidden sm:inline">Summarize with agent</span>
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Open in Slack"
          render={
            <a
              href={`${directory.identity.url}archives/${conversation.id}`}
              target="_blank"
              rel="noreferrer noopener"
            />
          }
        >
          <ExternalLinkIcon />
        </Button>
      </div>

      {list.missingFocusTs !== null ? (
        <div className="flex items-center gap-3 border-b bg-muted px-4 py-2 text-xs">
          <span className="flex-1 text-muted-foreground">
            That message is further back than Panther loads here.
          </span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => void openPermalink(conversation.id, list.missingFocusTs!)}
          >
            Open in Slack
          </Button>
          <Button size="xs" variant="ghost-muted" onClick={() => dismissMissingFocus(target)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {list.status === "error" ? (
        <Empty className="flex-1">
          <EmptyHeader className="max-w-md">
            <EmptyTitle>Couldn't load {name}</EmptyTitle>
            <EmptyDescription>{list.error}</EmptyDescription>
            <div className="mt-4 flex justify-center">
              <Button size="sm" variant="outline" onClick={() => void loadList(target)}>
                Try again
              </Button>
            </div>
          </EmptyHeader>
        </Empty>
      ) : list.status !== "ready" && list.messages.length === 0 ? (
        <StreamLoading />
      ) : (
        <SlackStream
          key={conversation.id}
          target={target}
          rows={rows}
          messages={list.messages}
          focusTs={focusTs}
          onStartReached={() => void loadOlder(target)}
          header={
            list.loadingOlder ? (
              <div className="flex justify-center py-3">
                <Spinner size="sm" tone="muted" />
              </div>
            ) : list.hasMore ? null : (
              <div className="px-5 pt-6 pb-2">
                <p className="font-semibold text-base">
                  {conversation.is_im || conversation.is_mpim ? name : `#${name}`}
                </p>
                <p className="text-muted-foreground text-sm">
                  {list.messages.length === 0
                    ? "No messages yet. Say hello."
                    : "This is the very beginning of the conversation."}
                </p>
              </div>
            )
          }
        />
      )}

      <div className="shrink-0 px-4 pb-4">
        <SlackComposer key={conversation.id} target={target} placeholder={placeholder} />
      </div>
    </div>
  );
}
