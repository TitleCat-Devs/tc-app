import { useNavigate } from "@tanstack/react-router";
import { HashIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { useSidebarMobile } from "~/components/ui/sidebar";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";

import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { fetchConnections } from "../titlecat/workspaceApi";
import { useSharedTitlecatQuery } from "../useTitlecatQuery";
import { buildAgentPrompt } from "./agentPrompt";
import { fetchPermalink, type SlackConversation, type SlackMessage } from "./slackApi";
import { SlackContext, type SlackActions } from "./slackContext";
import { conversationName, messageAuthor } from "./slackLogic";
import { useSlackRoute } from "./slackRoute";
import {
  MENTIONS,
  SEARCH,
  SLACK_CONNECTIONS,
  THREADS,
  ensureConversation,
  loadDirectory,
  loadMentions,
  loadThreads,
  markMentionsSeen,
  refreshSidebar,
  runSearch,
  useSlackState,
  type SlackDirectory,
} from "./slackStore";
import { SlackConversationView, SlackConversationSkeleton } from "./SlackConversationView";
import { SlackDraftsView } from "./SlackDraftsView";
import { SlackSidePanel } from "./SlackPanels";
import { SlackResultsView } from "./SlackResultsView";
import { SlackThreadPanel } from "./SlackThreadPanel";
import { SlackUnreadsView } from "./SlackUnreadsView";
import { useVisibleInterval } from "./useVisibleInterval";

const SIDEBAR_POLL_MS = 120_000;

export function SlackPage() {
  const connections = useSharedTitlecatQuery(SLACK_CONNECTIONS, fetchConnections);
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
    if (directory.needsConnection) return <ConnectSlack onConnected={onReconnected} />;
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
  if (directory.status !== "ready") return <SlackConversationSkeleton />;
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

function SlackShell({ directory }: { readonly directory: SlackDirectory }) {
  const navigate = useNavigate();
  const route = useSlackRoute(directory);
  const { view, thread, panel } = route;
  const { setOpenMobile } = useSidebarMobile();
  const viewChannel = view?.kind === "conversation" ? view.channel : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- looks up a linked conversation you're not a member of, for its name
  useEffect(() => {
    if (viewChannel !== null) void ensureConversation(viewChannel);
  }, [viewChannel]);

  const closeThreadOnEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || (thread === null && panel === null))
      return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("[role=dialog],[role=menu],[role=listbox],[data-slot$=popup]")) return;
    if (panel !== null) route.closePanel();
    else route.closeThread();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape on the window closes the open side panel or thread, like Slack
  useEffect(() => {
    const listener = (event: KeyboardEvent) => closeThreadOnEscape(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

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
      author: (item) => messageAuthor(item, directory.users, directory.bots),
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
    openConversation: route.openConversation,
    openThread: route.openThread,
    openProfile: (user) => route.openPanel({ kind: "profile", user }),
    openDetails: (channel) => route.openPanel({ kind: "details", channel }),
    openCard: (channel, ts, attachment) =>
      route.openPanel({ kind: "card", channel, ts, attachment }),
    askAgent: (channel, message, context) => void askAgent(channel, message, context),
  };

  const conversation: SlackConversation | undefined =
    view?.kind === "conversation"
      ? (directory.conversationsById.get(view.channel) ?? { id: view.channel })
      : undefined;

  return (
    <SlackContext value={actions}>
      <div className="flex min-h-0 min-w-0 flex-1 bg-background">
        <div
          className={cn(
            "min-h-0 min-w-0 flex-1",
            thread === null && panel === null ? "flex" : "hidden lg:flex",
          )}
        >
          {view === null ? (
            <Empty className="flex-1">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <HashIcon />
                </EmptyMedia>
                <EmptyTitle>Pick a conversation</EmptyTitle>
                <EmptyDescription>
                  Choose a channel or direct message in the sidebar. Alt+Up and Alt+Down move
                  between them.
                </EmptyDescription>
                <div className="mt-4 flex justify-center md:hidden">
                  <Button size="sm" variant="outline" onClick={() => setOpenMobile(true)}>
                    Browse conversations
                  </Button>
                </div>
              </EmptyHeader>
            </Empty>
          ) : view.kind === "conversation" && conversation ? (
            <SlackConversationView
              key={view.channel}
              conversation={conversation}
              focusTs={view.focusTs}
              tab={route.tab ?? null}
              onTabChange={route.setTab}
            />
          ) : view.kind === "unreads" ? (
            <SlackUnreadsView />
          ) : view.kind === "mentions" ? (
            <SlackResultsView
              key="mentions"
              kind="mentions"
              searchKey={MENTIONS}
              query={null}
              onRefresh={() => void loadMentions()}
              onSeen={markMentionsSeen}
            />
          ) : view.kind === "threads" ? (
            <SlackResultsView
              key="threads"
              kind="threads"
              searchKey={THREADS}
              query={null}
              onRefresh={() => void loadThreads()}
            />
          ) : view.kind === "drafts" ? (
            <SlackDraftsView />
          ) : view.kind === "search" ? (
            <SlackResultsView
              key="search"
              kind="search"
              searchKey={SEARCH}
              query={view.query}
              onRefresh={() => void runSearch(SEARCH, view.query)}
            />
          ) : null}
        </div>
        {panel !== null ? (
          <SlackSidePanel panel={panel} onClose={route.closePanel} />
        ) : thread !== null ? (
          <SlackThreadPanel
            key={`${thread.channel}/${thread.threadTs}`}
            channel={thread.channel}
            threadTs={thread.threadTs}
            focusTs={thread.focusTs}
            onClose={route.closeThread}
          />
        ) : null}
      </div>
    </SlackContext>
  );
}
