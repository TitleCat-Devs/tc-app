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
import { registerCommands } from "~/shortcuts/dispatcher";

import { overlayOwnsKeys, usePageShortcutLabel } from "../pageShortcuts";
import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { fetchConnections } from "../titlecat/workspaceApi";
import { useSharedTitlecatQuery } from "../useTitlecatQuery";
import { buildAgentPrompt, promptConversationLabel } from "./agentPrompt";
import { fetchPermalink, type SlackMessage } from "./slackApi";
import { SlackContext, type SlackActions } from "./slackContext";
import { messageAuthor } from "./slackLogic";
import { useSlackRoute } from "./slackRoute";
import {
  SEARCH,
  SLACK_CONNECTIONS,
  ensureConversation,
  ensureSlackDirectory,
  loadDirectory,
  runSearch,
  useSlackState,
  type SlackDirectory,
} from "./slackStore";
import { SlackActivityView } from "./SlackActivityView";
import { SlackConversationView, SlackConversationSkeleton } from "./SlackConversationView";
import { SlackDraftsView } from "./SlackDraftsView";
import { SlackSidePanel } from "./SlackPanels";
import { SlackResultsView } from "./SlackResultsView";
import { SlackThreadPanel } from "./SlackThreadPanel";
import { SlackThreadsView } from "./SlackThreadsView";
import { SlackUnreadsView } from "./SlackUnreadsView";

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the Slack directory (identity, people, conversations) on the first visit each session
  useEffect(ensureSlackDirectory, []);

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
  // A directory loaded in the background has no names yet; the visit's full load adds them.
  if (directory.status !== "ready" || directory.directory.users.size === 0) {
    return <SlackConversationSkeleton />;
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

function SlackShell({ directory }: { readonly directory: SlackDirectory }) {
  const navigate = useNavigate();
  const route = useSlackRoute(directory);
  const { view, thread, panel } = route;
  const { setOpenMobile } = useSidebarMobile();
  const viewChannel = view?.kind === "conversation" ? view.channel : null;
  const previousShortcut = usePageShortcutLabel("slack", "panther.slack.previousConversation");
  const nextShortcut = usePageShortcutLabel("slack", "panther.slack.nextConversation");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- looks up a linked conversation you're not a member of, for its name
  useEffect(() => {
    if (viewChannel !== null) void ensureConversation(viewChannel);
  }, [viewChannel]);

  const closeThreadOnEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || (thread === null && panel === null)) return false;
    if (panel !== null) route.closePanel();
    else route.closeThread();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape closes the open side panel or thread, like Slack
  useEffect(
    () =>
      registerCommands(
        {},
        {
          when: (event) => !overlayOwnsKeys(event),
          onKeyDown: (event) => closeThreadOnEscape(event),
        },
      ),
    [],
  );

  const askAgent = async (
    channel: string,
    message: SlackMessage,
    context: ReadonlyArray<SlackMessage>,
  ) => {
    const permalink = await fetchPermalink(channel, message.ts).catch(() => null);
    const conversation = directory.conversationsById.get(channel);
    const prompt = buildAgentPrompt({
      conversation: conversation
        ? promptConversationLabel(conversation, directory.users, directory.identity.user_id)
        : "Slack",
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
    openMembers: (channel) => route.openPanel({ kind: "members", channel }),
    selectView: route.select,
    openCard: (channel, ts, attachment) =>
      route.openPanel({ kind: "card", channel, ts, attachment }),
    askAgent: (channel, message, context) => void askAgent(channel, message, context),
  };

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
                  Choose a channel or direct message in the sidebar.
                  {previousShortcut && nextShortcut
                    ? ` ${previousShortcut} and ${nextShortcut} move between them.`
                    : null}
                </EmptyDescription>
                <div className="mt-4 flex justify-center md:hidden">
                  <Button size="sm" variant="outline" onClick={() => setOpenMobile(true)}>
                    Browse conversations
                  </Button>
                </div>
              </EmptyHeader>
            </Empty>
          ) : view.kind === "conversation" ? (
            <SlackConversationView
              key={view.channel}
              conversation={directory.conversationsById.get(view.channel) ?? { id: view.channel }}
              focusTs={view.focusTs}
              tab={route.tab ?? null}
              onTabChange={route.setTab}
            />
          ) : view.kind === "unreads" ? (
            <SlackUnreadsView />
          ) : view.kind === "activity" ? (
            <SlackActivityView />
          ) : view.kind === "threads" ? (
            <SlackThreadsView />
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
