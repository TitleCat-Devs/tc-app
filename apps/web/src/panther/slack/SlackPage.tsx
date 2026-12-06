import { useNavigate } from "@tanstack/react-router";
import { HashIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";

import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { fetchConnections } from "../titlecat/workspaceApi";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { buildAgentPrompt } from "./agentPrompt";
import { fetchPermalink, type SlackConversation, type SlackMessage } from "./slackApi";
import { SlackContext, type SlackActions } from "./slackContext";
import { conversationName, messageAuthor } from "./slackLogic";
import {
  MENTIONS,
  SEARCH,
  THREADS,
  ensureConversation,
  loadDirectory,
  loadMentions,
  loadThreads,
  markMentionsSeen,
  needsSlackConnection,
  refreshSidebar,
  runSearch,
  useSlackState,
  useUnreadConversations,
  useUnreadMentionCount,
  type SlackDirectory,
} from "./slackStore";
import { SlackConversationView } from "./SlackConversationView";
import { SlackResultsView } from "./SlackResultsView";
import { SlackSidebar, type SlackView } from "./SlackSidebar";
import { SlackThreadPanel } from "./SlackThreadPanel";
import { useVisibleInterval } from "./useVisibleInterval";

const SIDEBAR_POLL_MS = 60_000;
const VIEW_STORAGE_KEY = "panther:slack:view";

export function SlackPage() {
  const connections = useTitlecatQuery("connections", (signal) => fetchConnections(signal));
  return (
    <PantherPage title="Slack">
      <TitlecatQueryView
        state={connections}
        reason="Slack uses your own Slack account through your TitleCat connection."
      >
        {(data) =>
          data.slack.connected ? (
            <SlackWorkspace
              missingScopes={data.slack.missingScopes ?? []}
              onReconnected={connections.reload}
            />
          ) : (
            <ConnectSlack onConnected={connections.reload} />
          )
        }
      </TitlecatQueryView>
    </PantherPage>
  );
}

function ConnectSlack({ onConnected }: { readonly onConnected: () => void }) {
  const [opening, setOpening] = useState(false);
  const [opened, setOpened] = useState(false);
  // connectUrl expires after a few minutes, so fetch a fresh one at click time.
  const connect = async () => {
    setOpening(true);
    const connections = await fetchConnections().catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: "Couldn't start the Slack connection",
        description: String(error),
      });
      return null;
    });
    setOpening(false);
    if (connections === null) return;
    if (connections.slack.connected) {
      onConnected();
      return;
    }
    if (connections.slack.connectUrl === undefined) {
      toastManager.add({ type: "error", title: "TitleCat didn't return a Slack connection link." });
      return;
    }
    window.open(connections.slack.connectUrl, "_blank", "noopener");
    setOpened(true);
  };
  return (
    <Empty className="flex-1">
      <EmptyHeader className="max-w-md">
        <EmptyMedia variant="icon">
          <HashIcon />
        </EmptyMedia>
        <EmptyTitle>Connect Slack first</EmptyTitle>
        <EmptyDescription>
          Panther reads and sends Slack messages as you, through the Slack connection in your
          TitleCat account.
        </EmptyDescription>
        <div className="mt-5 flex justify-center gap-2">
          <Button size="sm" disabled={opening} onClick={() => void connect()}>
            {opening ? <Spinner /> : null}
            Connect Slack
          </Button>
          {opened ? (
            <Button size="sm" variant="outline" onClick={onConnected}>
              I've connected Slack
            </Button>
          ) : null}
        </div>
      </EmptyHeader>
    </Empty>
  );
}

function SlackWorkspace({
  missingScopes,
  onReconnected,
}: {
  readonly missingScopes: ReadonlyArray<string>;
  readonly onReconnected: () => void;
}) {
  const directory = useSlackState((state) => state.directory);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the Slack directory (identity, people, conversations) on first visit
  useEffect(() => {
    if (directory.status === "idle") void loadDirectory();
  }, [directory.status]);

  useVisibleInterval(() => void refreshSidebar(), SIDEBAR_POLL_MS);

  if (directory.status === "error") {
    if (needsSlackConnection(directory.message))
      return <ConnectSlack onConnected={onReconnected} />;
    return (
      <Empty className="flex-1">
        <EmptyHeader className="max-w-md">
          <EmptyTitle>Couldn't load Slack</EmptyTitle>
          <EmptyDescription>{directory.message}</EmptyDescription>
          <div className="mt-5 flex justify-center">
            <Button size="sm" variant="outline" onClick={() => void loadDirectory()}>
              Try again
            </Button>
          </div>
        </EmptyHeader>
      </Empty>
    );
  }
  if (directory.status !== "ready") {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }
  return (
    <>
      {missingScopes.length > 0 ? (
        <p className="shrink-0 border-b bg-warning/8 px-4 py-2 text-warning-foreground text-xs">
          Your Slack connection is missing {missingScopes.join(", ")}. Reconnect Slack in TitleCat
          Admin to use every feature.
        </p>
      ) : null}
      <SlackShell directory={directory.directory} />
    </>
  );
}

function readStoredView(directory: SlackDirectory): SlackView | null {
  try {
    const raw = localStorage.getItem(VIEW_STORAGE_KEY);
    const stored = raw === null ? null : (JSON.parse(raw) as SlackView);
    if (stored?.kind === "conversation") {
      return directory.conversationsById.has(stored.channel) ? { ...stored, focusTs: null } : null;
    }
    return stored?.kind === "mentions" || stored?.kind === "threads" ? stored : null;
  } catch {
    return null;
  }
}

function storeView(view: SlackView) {
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, JSON.stringify(view));
  } catch {
    // Remembering the last conversation is a convenience; private windows may refuse it.
  }
}

interface ThreadTarget {
  readonly channel: string;
  readonly threadTs: string;
  readonly focusTs: string | null;
}

function SlackShell({ directory }: { readonly directory: SlackDirectory }) {
  const navigate = useNavigate();
  const [view, setView] = useState<SlackView | null>(() => readStoredView(directory));
  const [thread, setThread] = useState<ThreadTarget | null>(null);
  const [mobilePane, setMobilePane] = useState<"sidebar" | "main">(
    view === null ? "sidebar" : "main",
  );
  const unread = useUnreadConversations();
  const mentionCount = useUnreadMentionCount();

  const select = (next: SlackView) => {
    setView(next);
    setThread(null);
    setMobilePane("main");
    if (next.kind !== "search")
      storeView(next.kind === "conversation" ? { ...next, focusTs: null } : next);
    if (next.kind === "mentions") void loadMentions();
    if (next.kind === "threads") void loadThreads();
    if (next.kind === "search") void runSearch(SEARCH, next.query);
    if (next.kind === "conversation") void ensureConversation(next.channel);
  };

  const askAgent = async (
    channel: string,
    message: SlackMessage,
    context: ReadonlyArray<SlackMessage>,
  ) => {
    const permalink = await fetchPermalink(channel, message.ts).catch(() => null);
    const conversation = directory.conversationsById.get(channel);
    const label = conversation
      ? conversation.is_im || conversation.is_mpim
        ? `a direct message with ${conversationName(conversation, directory.users, directory.identity.user_id)}`
        : `#${conversationName(conversation, directory.users, directory.identity.user_id)}`
      : "Slack";
    const prompt = buildAgentPrompt({
      conversation: label,
      message,
      context,
      permalink,
      author: (item) => messageAuthor(item, directory.users),
      names: {
        user: (id) =>
          directory.users.get(id)?.profile?.display_name || directory.users.get(id)?.real_name,
        channel: (id) => directory.conversationsById.get(id)?.name,
      },
    });
    void navigate({ href: `/new?${new URLSearchParams({ prompt }).toString()}` });
  };

  const actions: SlackActions = {
    directory,
    openConversation: (channel, focusTs = null) =>
      select({ kind: "conversation", channel, focusTs }),
    openThread: (channel, threadTs, focusTs = null) => {
      setThread({ channel, threadTs, focusTs });
      setMobilePane("main");
    },
    askAgent: (channel, message, context) => void askAgent(channel, message, context),
  };

  const conversation: SlackConversation | undefined =
    view?.kind === "conversation"
      ? (directory.conversationsById.get(view.channel) ?? { id: view.channel, name: view.channel })
      : undefined;
  const back = () => setMobilePane("sidebar");

  return (
    <SlackContext value={actions}>
      <div className="flex min-h-0 flex-1">
        <div
          className={cn(
            "min-h-0",
            mobilePane === "main" ? "hidden md:flex" : "flex w-full md:w-auto",
          )}
        >
          <SlackSidebar view={view} unread={unread} mentionCount={mentionCount} onSelect={select} />
        </div>
        <main
          className={cn(
            "min-h-0 min-w-0 flex-1 bg-background",
            mobilePane === "sidebar" ? "hidden md:flex" : "flex",
          )}
        >
          <div
            className={cn("min-h-0 min-w-0 flex-1", thread === null ? "flex" : "hidden lg:flex")}
          >
            {view === null ? (
              <Empty className="flex-1">
                <EmptyHeader>
                  <EmptyTitle>Pick a conversation</EmptyTitle>
                  <EmptyDescription>
                    Choose a channel or direct message on the left.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : view.kind === "conversation" && conversation ? (
              <SlackConversationView
                key={view.channel}
                conversation={conversation}
                focusTs={view.focusTs}
                onBack={back}
              />
            ) : view.kind === "mentions" ? (
              <SlackResultsView
                key="mentions"
                kind="mentions"
                searchKey={MENTIONS}
                onRefresh={() => void loadMentions()}
                onBack={back}
                onSeen={markMentionsSeen}
              />
            ) : view.kind === "threads" ? (
              <SlackResultsView
                key="threads"
                kind="threads"
                searchKey={THREADS}
                onRefresh={() => void loadThreads()}
                onBack={back}
              />
            ) : view.kind === "search" ? (
              <SlackResultsView
                key="search"
                kind="search"
                searchKey={SEARCH}
                onRefresh={() => void runSearch(SEARCH, view.query)}
                onBack={back}
              />
            ) : null}
          </div>
          {thread !== null ? (
            <SlackThreadPanel
              key={`${thread.channel}/${thread.threadTs}`}
              channel={thread.channel}
              threadTs={thread.threadTs}
              focusTs={thread.focusTs}
              onClose={() => setThread(null)}
            />
          ) : null}
        </main>
      </div>
    </SlackContext>
  );
}
