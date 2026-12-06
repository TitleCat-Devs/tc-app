import {
  BotMessageSquareIcon,
  ExternalLinkIcon,
  FilesIcon,
  InfoIcon,
  MessageCircleIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { Spinner } from "~/components/ui/spinner";
import { Skeleton } from "~/components/ui/skeleton";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import type { BriefItem } from "../ai/briefStore";
import { ItemAsk } from "../ai/ItemAsk";
import { ItemBrief } from "../ai/ItemBrief";
import { catchUpBriefItem } from "./agentPrompt";
import { getReadMark, markKey } from "./readState";
import { fetchPermalink, type SlackConversation } from "./slackApi";
import { useSlack } from "./slackContext";
import { SlackMeetButton } from "./SlackMeetButton";
import {
  buildStreamRows,
  compareTs,
  conversationName,
  messageAuthor,
  userDisplayName,
} from "./slackLogic";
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
import { ConversationIcon } from "./SlackAvatar";
import { AboutTab, FilesTab, hasAboutTab } from "./SlackConversationTabs";
import type { ConversationTab } from "./slackRoute";
import { SlackTabs } from "./SlackTabs";
import { SlackComposer, seedComposerDraft } from "./SlackComposer";
import { SlackStream, StreamSkeleton, type SlackStreamRow } from "./SlackStream";
import { useVisibleInterval } from "./useVisibleInterval";

const CONVERSATION_POLL_MS = 10_000;
// One unread message is already its own digest.
const MIN_UNREAD_FOR_CATCH_UP = 2;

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
  tab,
  onTabChange,
}: {
  readonly conversation: SlackConversation;
  readonly focusTs: string | null;
  /** Header tab; null shows the messages. */
  readonly tab: ConversationTab | null;
  readonly onTabChange: (tab: ConversationTab | null) => void;
}) {
  const { directory, askAgent, openProfile, openDetails } = useSlack();
  const target: ListTarget = { channel: conversation.id, threadTs: null };
  const list = useSlackState((state) => state.lists[listKey(target)] ?? EMPTY_LIST);
  const readKey = markKey(directory.identity.team_id, conversation.id);
  // The unread divider stays where it was on arrival, even after the mark moves forward.
  const [lastReadOnOpen] = useState(() => getReadMark(readKey) ?? null);
  const [now] = useState(() => new Date());
  const name = conversationName(conversation, directory.users, directory.identity.user_id);
  const newestTs = list.messages.at(-1)?.ts;
  const [freshOnOpen, setFreshOnOpen] = useState(false);
  // Fixed on the first fresh load, so messages arriving while open don't start another digest.
  const [catchUp, setCatchUp] = useState<BriefItem | null | undefined>(undefined);
  const [composerSeed, setComposerSeed] = useState(0);

  if (catchUp === undefined && freshOnOpen) {
    const myUserId = directory.identity.user_id;
    const firstUnread =
      lastReadOnOpen === null
        ? -1
        : list.messages.findIndex(
            (message) => compareTs(message.ts, lastReadOnOpen) > 0 && message.user !== myUserId,
          );
    const unread = firstUnread < 0 ? [] : list.messages.slice(firstUnread);
    const unreadFromOthers = unread.filter((message) => message.user !== myUserId);
    setCatchUp(
      unreadFromOthers.length < MIN_UNREAD_FOR_CATCH_UP
        ? null
        : catchUpBriefItem({
            conversationId: conversation.id,
            conversation:
              conversation.is_im || conversation.is_mpim
                ? `a direct message with ${name}`
                : `#${name}`,
            me: userDisplayName(directory.users.get(myUserId)) ?? directory.identity.user,
            earlier: list.messages.slice(0, firstUnread),
            unread,
            author: (message) => messageAuthor(message, directory.users, directory.bots),
            names: {
              user: (id) => userDisplayName(directory.users.get(id)),
              channel: (id) => directory.conversationsById.get(id)?.name,
            },
          }),
    );
  }

  const fillReply = (text: string) => {
    seedComposerDraft(target, text);
    setComposerSeed((current) => current + 1);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads this conversation's history from Slack when it opens
  useEffect(() => {
    let live = true;
    void loadList({ channel: conversation.id, threadTs: null }, focusTs).then(() => {
      if (live) setFreshOnOpen(true);
    });
    return () => {
      live = false;
    };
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
  const showAbout = hasAboutTab(conversation, directory.users);
  const activeTab = tab === "about" && !showAbout ? null : tab;
  const openNameTarget = () => {
    if (conversation.is_im && conversation.user) openProfile(conversation.user);
    else openDetails(conversation.id);
  };
  const placeholder =
    conversation.is_im || conversation.is_mpim ? `Message ${name}` : `Message #${name}`;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ConversationHeader
        tabs={
          <SlackTabs
            label="Conversation"
            value={activeTab ?? "messages"}
            onChange={(next) => onTabChange(next === "messages" ? null : next)}
            tabs={[
              { value: "messages", label: "Messages", icon: <MessageCircleIcon /> },
              ...(showAbout
                ? [{ value: "about" as const, label: "About", icon: <InfoIcon /> }]
                : []),
              { value: "files", label: "Files & links", icon: <FilesIcon /> },
            ]}
          />
        }
      >
        <h2 className="flex min-w-0">
          <button
            type="button"
            onClick={openNameTarget}
            aria-label={conversation.is_im ? `View ${name}'s profile` : `View details for ${name}`}
            className="-mx-1 flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-1 py-0.5 font-semibold text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <ConversationIcon conversation={conversation} users={directory.users} size="sm" />
            <span className="min-w-0 truncate">{name}</span>
          </button>
        </h2>
        <span className="flex min-w-0 flex-1 max-lg:hidden">
          {topic ? (
            <Tooltip>
              <TooltipTrigger
                render={<span className="min-w-0 truncate text-muted-foreground text-xs" />}
              >
                {topic}
              </TooltipTrigger>
              <TooltipPopup side="bottom" className="max-w-md">
                {topic}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </span>
        <span className="flex-1 lg:hidden" />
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
        <SlackMeetButton channel={conversation.id} />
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
      </ConversationHeader>

      {activeTab === "files" ? (
        <FilesTab conversation={conversation} messages={list.messages} />
      ) : activeTab === "about" ? (
        <AboutTab conversation={conversation} />
      ) : (
        <>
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

          {catchUp ? (
            <div className="flex shrink-0 flex-col gap-2 border-b px-5 py-3">
              <ItemBrief item={catchUp} label="Catch me up" collapsible onUseReply={fillReply} />
              <ItemAsk item={catchUp} />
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
            <StreamSkeleton />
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

          <div className="shrink-0 px-5 pb-4">
            <SlackComposer
              key={`${conversation.id}:${composerSeed}`}
              target={target}
              placeholder={placeholder}
              autoFocus={composerSeed > 0}
            />
          </div>
        </>
      )}
    </div>
  );
}

function ConversationHeader({
  children,
  tabs,
}: {
  readonly children: ReactNode;
  readonly tabs?: ReactNode;
}) {
  return (
    <div className="shrink-0 border-b">
      <div className="flex h-12 items-center gap-2 px-5">{children}</div>
      {tabs ? <div className="-mt-1.5 px-3">{tabs}</div> : null}
    </div>
  );
}

/** Placeholder while the Slack directory loads: header, a few message shapes and the composer. */
export function SlackConversationSkeleton() {
  return (
    <div aria-busy aria-label="Loading Slack" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ConversationHeader>
        <Skeleton className="size-5" />
        <Skeleton className="h-3.5 w-32" />
      </ConversationHeader>
      <StreamSkeleton />
      <div className="shrink-0 px-5 pb-4">
        <Skeleton shape="card" className="h-21 w-full" />
      </div>
    </div>
  );
}
