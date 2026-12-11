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

import { getReadMark, markKey } from "./readState";
import { fetchPermalink, type SlackConversation } from "./slackApi";
import { useSlack } from "./slackContext";
import { SlackMeetButton } from "./SlackMeetButton";
import {
  buildStreamRows,
  conversationName,
  conversationTitle,
  isSlackSystemUser,
} from "./slackLogic";
import {
  EMPTY_LIST,
  dismissMissingFocus,
  listKey,
  loadList,
  loadOlder,
  markConversationRead,
  useSlackState,
  watchSlackList,
  type ListTarget,
} from "./slackStore";
import { ConversationIcon } from "./SlackAvatar";
import { SlackPresenceBadge } from "./SlackPresenceBadge";
import { AboutTab, ConversationLinkTabs, FilesTab, hasAboutTab } from "./SlackConversationTabs";
import type { ConversationTab } from "./slackRoute";
import { SlackTabs } from "./SlackTabs";
import { SlackComposer } from "./SlackComposer";
import {
  MembersButton,
  NotifyMenu,
  SearchInConversation,
  StarToggle,
} from "./SlackConversationHeader";
import { SlackStream, StreamSkeleton, type SlackStreamRow } from "./SlackStream";
import { useSummarizeConversation } from "./useSummarizeConversation";
import { useVisibleInterval } from "./useVisibleInterval";
import { useLiveFeedConnected } from "../liveEvents";
import { AddToSessionButton } from "../links/AddToSessionButton";
import { presentRefs, slackConversationRef } from "../links/itemRef";
import { ItemPresence } from "../links/ItemPresence";

const CONVERSATION_POLL_MS = 10_000;
const LIVE_CONVERSATION_POLL_MS = 120_000;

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
  const { directory, openProfile, openDetails } = useSlack();
  const summarize = useSummarizeConversation();
  const [summarizing, setSummarizing] = useState(false);
  const target: ListTarget = { channel: conversation.id, threadTs: null };
  const list = useSlackState((state) => state.lists[listKey(target)] ?? EMPTY_LIST);
  const readKey = markKey(directory.identity.team_id, conversation.id);
  // The unread divider stays where it was on arrival, even after the mark moves forward.
  const [lastReadOnOpen] = useState(() => getReadMark(readKey) ?? null);
  const [now] = useState(() => new Date());
  const name = conversationName(conversation, directory.users, directory.identity.user_id);
  const partnerUser = directory.users.get(conversation.user ?? "");
  const dmPartner =
    conversation.is_im && !isSlackSystemUser(conversation.user) && partnerUser?.is_bot !== true
      ? conversation.user
      : undefined;
  const title = conversationTitle(conversation, directory.users, directory.identity.user_id);
  const newestTs = list.messages.at(-1)?.ts;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads this conversation's history from Slack when it opens and has change notices reload it
  useEffect(() => {
    const target = { channel: conversation.id, threadTs: null };
    void loadList(target, focusTs);
    return watchSlackList(target);
  }, [conversation.id, focusTs]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes the local read mark (localStorage) as new messages arrive while the conversation is open
  useEffect(() => {
    if (newestTs !== undefined && document.visibilityState === "visible")
      markConversationRead(conversation.id);
  }, [conversation.id, newestTs]);

  const live = useLiveFeedConnected();
  useVisibleInterval(
    () => void loadList({ channel: conversation.id, threadTs: null }),
    live ? LIVE_CONVERSATION_POLL_MS : CONVERSATION_POLL_MS,
  );

  const rows: SlackStreamRow[] = [
    ...buildStreamRows(list.messages, {
      lastReadTs: lastReadOnOpen,
      myUserId: directory.identity.user_id,
      now,
    }),
    ...list.pending.map((pending) => ({ kind: "pending" as const, key: pending.id, pending })),
  ];
  // Slack fills a group DM's purpose with "Group messaging with: @a @b"; members show instead.
  const topic =
    conversation.topic?.value || (conversation.is_mpim ? undefined : conversation.purpose?.value);
  const inSidebar = directory.conversationsById.has(conversation.id);
  const showAbout = hasAboutTab(conversation, directory.users);
  const activeTab = tab === "about" && !showAbout ? null : tab;
  const openNameTarget = () => {
    if (conversation.is_im && conversation.user) openProfile(conversation.user);
    else openDetails(conversation.id);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ConversationHeader
        tabs={
          <div className="flex min-w-0 gap-1">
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
            <ConversationLinkTabs conversation={conversation} />
          </div>
        }
      >
        {inSidebar ? <StarToggle conversation={conversation} /> : null}
        <h2 className="flex min-w-0">
          <button
            type="button"
            onClick={openNameTarget}
            aria-label={conversation.is_im ? `View ${name}'s profile` : `View details for ${name}`}
            className="-mx-1 flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-1 py-0.5 font-semibold text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span className="relative flex shrink-0">
              <ConversationIcon conversation={conversation} users={directory.users} size="sm" />
              {conversation.is_im ? (
                <SlackPresenceBadge userId={dmPartner} surface="background" />
              ) : null}
            </span>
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
          disabled={list.messages.length === 0 || summarizing}
          onClick={() => {
            setSummarizing(true);
            void summarize(directory, conversation, { kind: "week" }).finally(() =>
              setSummarizing(false),
            );
          }}
        >
          <BotMessageSquareIcon />
          <span className="hidden sm:inline">Summarize with agent</span>
        </Button>
        <ItemPresence itemId={`slack:${conversation.id}`} compact />
        <AddToSessionButton
          items={presentRefs([
            slackConversationRef(
              conversation.id,
              conversation.is_im || conversation.is_mpim ? name : `#${name}`,
              topic,
            ),
          ])}
          noun="conversation"
          iconOnly
        />
        {conversation.is_im ? null : <MembersButton conversation={conversation} />}
        <SlackMeetButton channel={conversation.id} />
        {inSidebar && !conversation.is_im ? <NotifyMenu conversation={conversation} /> : null}
        <SearchInConversation conversation={conversation} />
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
                    <p className="font-semibold text-base">{title}</p>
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
            <SlackComposer key={conversation.id} target={target} placeholder={`Message ${title}`} />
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
