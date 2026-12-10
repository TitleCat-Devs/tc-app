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
import { cn } from "~/lib/utils";
import { registerCommands } from "~/shortcuts/dispatcher";

import { overlayOwnsKeys, usePageShortcutLabel } from "../pageShortcuts";
import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { connectAccount, reloadConnections, useConnections } from "../connections/connections";
import { buildAgentPrompt, promptConversationLabel } from "./agentPrompt";
import { fetchPermalink, type SlackMessage } from "./slackApi";
import { SlackContext, type SlackActions } from "./slackContext";
import { messageAuthor } from "./slackLogic";
import { useSlackRoute } from "./slackRoute";
import {
  SEARCH,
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
  const connections = useConnections();
  return (
    <PantherPage title="Slack">
      <TitlecatQueryView
        state={connections}
        reason="Slack uses your own Slack account through your TitleCat connection."
      >
        {(data) =>
          data.slack.connected ? (
            <SlackWorkspace missingScopes={data.slack.missingScopes ?? []} />
          ) : (
            <ConnectSlack needsReconnect={false} />
          )
        }
      </TitlecatQueryView>
    </PantherPage>
  );
}

/** `needsReconnect`: Slack refuses the saved connection, so it must be approved again. */
function ConnectSlack({ needsReconnect }: { readonly needsReconnect: boolean }) {
  const [opening, setOpening] = useState(false);
  // A connection that stopped working reports as connected; reloading Slack shows whether it works now.
  const check = () => {
    reloadConnections();
    if (needsReconnect) void loadDirectory();
  };
  const connect = () => {
    setOpening(true);
    void connectAccount("slack", needsReconnect ? () => void loadDirectory() : undefined).finally(
      () => setOpening(false),
    );
  };
  return (
    <Empty className="flex-1">
      <EmptyHeader className="max-w-md">
        <EmptyMedia variant="icon">
          <HashIcon />
        </EmptyMedia>
        <EmptyTitle>{needsReconnect ? "Reconnect Slack" : "Connect Slack first"}</EmptyTitle>
        <EmptyDescription>
          {needsReconnect
            ? "Slack stopped accepting Panther's connection, which happens when the Slack app is reinstalled or access is revoked. Approve it again to keep going."
            : "Panther reads and sends Slack messages as you, through the Slack connection in your TitleCat account."}
        </EmptyDescription>
        <div className="mt-5 flex justify-center gap-2">
          <Button size="sm" disabled={opening} onClick={connect}>
            {opening ? <Spinner /> : null}
            {needsReconnect ? "Reconnect Slack" : "Connect Slack"}
          </Button>
          <Button size="sm" variant="outline" onClick={check}>
            Check again
          </Button>
        </div>
      </EmptyHeader>
    </Empty>
  );
}

function SlackWorkspace({ missingScopes }: { readonly missingScopes: ReadonlyArray<string> }) {
  const directory = useSlackState((state) => state.directory);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the Slack directory (identity, people, conversations) on the first visit each session
  useEffect(ensureSlackDirectory, []);

  if (directory.status === "error") {
    if (directory.needsConnection) return <ConnectSlack needsReconnect />;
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
        <div className="flex shrink-0 items-center gap-3 border-b bg-warning/8 px-4 py-1.5 text-warning-foreground text-xs">
          <p className="min-w-0 flex-1">
            Panther needs new Slack permissions ({missingScopes.join(", ")}) for every feature to
            work.
          </p>
          <Button size="xs" variant="outline" onClick={() => void connectAccount("slack")}>
            Grant access
          </Button>
        </div>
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
