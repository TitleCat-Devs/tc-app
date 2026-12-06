import { LegendList } from "@legendapp/list/react";
import {
  ClockIcon,
  PencilLineIcon,
  RefreshCwIcon,
  SendIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";

import {
  deleteScheduledMessage,
  fetchScheduledMessages,
  isMissingScopeError,
  isUnsupportedMethodError,
  type ScheduledMessage,
  type SearchMatch,
} from "./slackApi";
import { useSlack } from "./slackContext";
import { conversationName, dayLabel } from "./slackLogic";
import { draftList, draftTarget } from "./slackSidebar";
import { useSlackSidebar } from "./slackSidebarStore";
import { EMPTY_SEARCH, SENT, loadSent, useSlackState } from "./slackStore";
import { discardComposerDraft } from "./SlackComposer";
import { SlackMrkdwn } from "./SlackMrkdwn";
import { ResultRow } from "./SlackResultsView";
import { reconnectSlack, reportFailure } from "./SlackSidebarMenus";
import { StreamSkeleton } from "./SlackStream";

type Tab = "drafts" | "scheduled" | "sent";

const TABS: ReadonlyArray<{ readonly id: Tab; readonly label: string }> = [
  { id: "drafts", label: "Drafts" },
  { id: "scheduled", label: "Scheduled" },
  { id: "sent", label: "Sent" },
];

type ScheduledState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly messages: ReadonlyArray<ScheduledMessage> }
  | { readonly status: "error"; readonly error: unknown };

/** Slack's "Drafts & sent": Panther's saved drafts, Slack's scheduled messages, and what you sent. */
export function SlackDraftsView() {
  const [tab, setTab] = useState<Tab>("drafts");
  const [scheduled, setScheduled] = useState<ScheduledState>({ status: "loading" });

  const loadScheduled = async () => {
    setScheduled({ status: "loading" });
    const next = await fetchScheduledMessages().then(
      (messages): ScheduledState => ({
        status: "ready",
        messages: messages.toSorted((a, b) => a.post_at - b.post_at),
      }),
      (error: unknown): ScheduledState => ({ status: "error", error }),
    );
    setScheduled(next);
  };
  // Each visit to a Slack-backed tab refetches it, like Slack's own.
  const load = (next: Tab) => {
    if (next === "scheduled") void loadScheduled();
    if (next === "sent") void loadSent();
  };
  const selectTab = (next: Tab) => {
    setTab(next);
    load(next);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="shrink-0 border-b px-4">
        <div className="flex h-12 items-center gap-2">
          <h2 className="truncate font-semibold text-sm">Drafts & sent</h2>
          <span className="flex-1" />
          {tab === "drafts" ? null : (
            <Button size="icon-xs" variant="ghost" aria-label="Refresh" onClick={() => load(tab)}>
              <RefreshCwIcon />
            </Button>
          )}
        </div>
        <div role="tablist" aria-label="Drafts & sent" className="flex gap-5">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => selectTab(item.id)}
              className={cn(
                "-mb-px border-b-2 pb-2 font-medium text-sm outline-none focus-visible:text-foreground",
                tab === item.id
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      {tab === "drafts" ? (
        <DraftsTab />
      ) : tab === "scheduled" ? (
        <ScheduledTab
          state={scheduled}
          onRetry={() => void loadScheduled()}
          onCancelled={(id) =>
            setScheduled((current) =>
              current.status === "ready"
                ? { ...current, messages: current.messages.filter((item) => item.id !== id) }
                : current,
            )
          }
        />
      ) : (
        <SentTab />
      )}
    </div>
  );
}

function EmptyState({
  icon,
  title,
  description,
  children,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) {
  return (
    <Empty className="flex-1">
      <EmptyHeader className="max-w-md">
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
        {children}
      </EmptyHeader>
    </Empty>
  );
}

/** Where a draft or scheduled message goes: "#general", a DM's name, plus "in a thread". */
function useDestination() {
  const { directory } = useSlack();
  return (channel: string, inThread: boolean) => {
    const conversation = directory.conversationsById.get(channel);
    const name =
      conversation === undefined
        ? "Unknown conversation"
        : conversation.is_im || conversation.is_mpim
          ? conversationName(conversation, directory.users, directory.identity.user_id)
          : `#${conversationName(conversation, directory.users, directory.identity.user_id)}`;
    return inThread ? `${name} · in a thread` : name;
  };
}

const whenLabel = (date: Date, now: Date) =>
  `${dayLabel(date, now)} ${date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;

function DraftsTab() {
  const { openConversation } = useSlack();
  const destination = useDestination();
  const prefs = useSlackSidebar((state) => state.prefs);
  const [now] = useState(() => new Date());
  const drafts = draftList(prefs);
  if (drafts.length === 0) {
    return (
      <EmptyState
        icon={<PencilLineIcon />}
        title="Draft messages to send when you're ready"
        description="Start typing a message anywhere, then find it here. Re-read, revise, and send whenever you'd like. Panther keeps these drafts and syncs them to your other devices; Slack doesn't share its own drafts with other apps."
      />
    );
  }
  return (
    <ul className="min-h-0 flex-1 overflow-y-auto" aria-label="Drafts">
      {drafts.map((draft) => {
        const target = draftTarget(draft.key);
        return (
          <li key={draft.key} className="relative border-b">
            <button
              type="button"
              onClick={() =>
                openConversation(
                  target.channel,
                  null,
                  target.threadTs === null ? null : { threadTs: target.threadTs, focusTs: null },
                )
              }
              className="flex w-full flex-col gap-0.5 px-5 py-3 pe-14 text-left hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
            >
              <span className="flex items-baseline gap-2 text-sm">
                <span className="truncate font-semibold">
                  {destination(target.channel, target.threadTs !== null)}
                </span>
                <span className="ml-auto shrink-0 text-muted-foreground text-xs tabular-nums">
                  {whenLabel(new Date(draft.updatedAt), now)}
                </span>
              </span>
              <span className="line-clamp-3 whitespace-pre-wrap text-foreground/90 text-sm">
                {draft.text}
              </span>
            </button>
            <span className="absolute end-4 top-3">
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label="Delete draft"
                onClick={() => discardComposerDraft(draft.key)}
              >
                <Trash2Icon />
              </Button>
            </span>
          </li>
        );
      })}
      <li className="px-5 py-3 text-muted-foreground text-xs">
        Panther keeps these drafts and syncs them to your other devices. Slack doesn't share its own
        drafts with other apps.
      </li>
    </ul>
  );
}

function ScheduledTab({
  state,
  onRetry,
  onCancelled,
}: {
  readonly state: ScheduledState;
  readonly onRetry: () => void;
  readonly onCancelled: (id: string) => void;
}) {
  const { openConversation } = useSlack();
  const destination = useDestination();
  const [now] = useState(() => new Date());
  const [cancelling, setCancelling] = useState<string | null>(null);

  if (state.status === "loading") return <StreamSkeleton />;
  if (state.status === "error") {
    const unsupported = isUnsupportedMethodError(state.error);
    const missingScope = isMissingScopeError(state.error);
    return (
      <EmptyState
        icon={<ClockIcon />}
        title={
          unsupported ? "Scheduled messages are coming soon" : "Couldn't load scheduled messages"
        }
        description={
          unsupported
            ? "TitleCat doesn't pass scheduled messages through yet. They'll show here after the next TitleCat update."
            : missingScope
              ? "Your Slack connection needs new permissions to read scheduled messages."
              : state.error instanceof Error
                ? state.error.message
                : String(state.error)
        }
      >
        <div className="mt-5 flex justify-center">
          {missingScope ? (
            <Button size="sm" onClick={() => void reconnectSlack()}>
              Reconnect Slack
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={onRetry}>
              Try again
            </Button>
          )}
        </div>
      </EmptyState>
    );
  }
  if (state.messages.length === 0) {
    return (
      <EmptyState
        icon={<ClockIcon />}
        title="Send messages at the right time"
        description="Schedule a message with the clock next to Send in any conversation. It waits here until Slack sends it."
      />
    );
  }
  const cancel = async (message: ScheduledMessage) => {
    setCancelling(message.id);
    const cancelled = await deleteScheduledMessage(message.channel_id, message.id).then(
      () => true,
      (error: unknown) => {
        reportFailure("Couldn't cancel the scheduled message", error);
        return false;
      },
    );
    setCancelling(null);
    if (!cancelled) return;
    onCancelled(message.id);
    toastManager.add({ type: "success", title: "Scheduled message cancelled" });
  };
  return (
    <ul className="min-h-0 flex-1 overflow-y-auto" aria-label="Scheduled messages">
      {state.messages.map((message) => (
        <li key={message.id} className="relative border-b">
          <button
            type="button"
            onClick={() => openConversation(message.channel_id)}
            className="flex w-full flex-col gap-0.5 px-5 py-3 pe-14 text-left hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
          >
            <span className="flex items-baseline gap-2 text-sm">
              <span className="truncate font-semibold">
                {destination(message.channel_id, false)}
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground text-xs tabular-nums">
                <ClockIcon className="size-3" />
                Sends {whenLabel(new Date(message.post_at * 1000), now)}
              </span>
            </span>
            <SlackMrkdwn
              text={message.text ?? ""}
              className="line-clamp-3 text-foreground/90 text-sm"
            />
          </button>
          <span className="absolute end-4 top-3">
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label="Cancel scheduled message"
              disabled={cancelling === message.id}
              onClick={() => void cancel(message)}
            >
              <XIcon />
            </Button>
          </span>
        </li>
      ))}
    </ul>
  );
}

function SentTab() {
  const search = useSlackState((state) => state.searches[SENT] ?? EMPTY_SEARCH);
  const [now] = useState(() => new Date());
  if (search.status === "error") {
    return (
      <EmptyState
        icon={<SendIcon />}
        title="Couldn't load sent messages"
        description={search.error ?? ""}
      >
        <div className="mt-5 flex justify-center">
          <Button size="sm" variant="outline" onClick={() => void loadSent()}>
            Try again
          </Button>
        </div>
      </EmptyState>
    );
  }
  if (search.status !== "ready") return <StreamSkeleton />;
  if (search.matches.length === 0) {
    return (
      <EmptyState
        icon={<SendIcon />}
        title="Nothing sent yet"
        description="Messages you send in Slack show up here, newest first."
      />
    );
  }
  return (
    <LegendList<SearchMatch>
      data={[...search.matches]}
      keyExtractor={(match) => `${match.channel?.id}-${match.ts}`}
      estimatedItemSize={88}
      className="h-full min-h-0 flex-1"
      renderItem={({ item }) => <ResultRow match={item} now={now} />}
    />
  );
}
