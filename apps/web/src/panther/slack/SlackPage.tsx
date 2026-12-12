import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";

import { BrowserSurfaceSlot } from "~/browser/BrowserSurfaceSlot";
import { HiddenThreadContext } from "~/components/chat/backgroundThread";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { buildThreadRouteParams } from "~/threadRoutes";

import { connectAccount, reloadConnections, useConnections } from "../connections/connections";
import { presentRefs } from "../links/itemRef";
import { sessionRef } from "../links/itemSessionsStore";
import { usePantherLocation, usePantherPanelHost } from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { PantherPage, TitlecatSignInButton } from "../PantherPage";
import { isTitlecatSignedIn } from "../titlecat/titlecatAdmin";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useTitlecatSignedIn } from "../useTitlecatQuery";
import {
  activatePantherWebview,
  pantherWebviewGoBack,
  pantherWebviewLoadUrl,
  pantherWebviewReload,
  pantherWebviewTabId,
  registerSlackActionHandlers,
  usePantherWebviewStore,
} from "../webview/pantherWebviewStore";
import { replyCountLabel, resolveSlackMessagePayload, slackAttachmentError } from "./agentPrompt";
import {
  parseSlackSearch,
  SLACK_WEB_HOME_URL,
  slackSearchMessageTs,
  slackWebUrl,
} from "./slackRoute";
import {
  clearSlackWorkspace,
  ensureSlackDirectory,
  needsSlackConnection,
  readSlackDirectory,
  requestSlackReconnect,
  slackAccountSignal,
  useSlackState,
} from "./slackStore";

function ConnectSlackButton() {
  const [opening, setOpening] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={opening}
      onClick={() => {
        setOpening(true);
        void connectAccount("slack").finally(() => setOpening(false));
      }}
    >
      {opening ? <Spinner /> : null}
      Connect Slack
    </Button>
  );
}

/**
 * Slack inside Panther: on desktop, displays the persistent app-root Slack `<webview>` through
 * `BrowserSurfaceSlot` so switching threads or moving between full-page and right-panel tabs never
 * reloads Slack or drops active huddles. On web, links out to Slack in a browser tab.
 */
export function SlackPage() {
  const { searchParams } = usePantherLocation();
  const search = parseSlackSearch(Object.fromEntries(searchParams.entries()));
  const directory = useSlackState((state) => state.directory);
  const activeContext = usePantherWebviewStore((state) => state.slackContext);

  const signedIn = useTitlecatSignedIn();
  const connections = useConnections();
  const slack = connections.status === "ready" ? connections.data.slack : null;
  const needsConnection =
    (directory.status === "error" && directory.needsConnection) ||
    (slack !== null && !slack.unavailable && (!slack.connected || !!slack.missingScopes?.length));
  const canLoad = signedIn && !needsConnection && connections.status !== "loading";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- OAuth changes reset the directory, including after connecting in another window
  useEffect(() => {
    if (canLoad && (directory.status === "idle" || directory.status === "ready"))
      ensureSlackDirectory();
  }, [canLoad, directory.status]);

  const directoryTeamId =
    directory.status === "ready" ? directory.directory.identity.team_id : null;
  const teamId = activeContext.teamId ?? directoryTeamId;
  const wrongWorkspace =
    activeContext.teamId && directoryTeamId && activeContext.teamId !== directoryTeamId;
  const notice = !signedIn
    ? "Sign in with TitleCat to add Slack conversations to your drafts."
    : needsConnection
      ? "Connect Slack to add a message and its replies to your draft."
      : wrongWorkspace
        ? "Open your connected Slack workspace or connect the one you’re viewing."
        : directory.status === "error"
          ? "Panther couldn’t load your Slack workspace."
          : null;
  const targetChannelId = search.c;
  const targetMessageTs = slackSearchMessageTs(search);
  const externalUrl = slackWebUrl(
    teamId,
    targetChannelId ?? activeContext.channelId ?? undefined,
    targetChannelId ? targetMessageTs : null,
  );
  const canEmbed = isElectron && window.desktopBridge?.getSlackWebviewConfig !== undefined;

  return (
    <PantherPage
      title="Slack"
      actions={
        <>
          {canEmbed ? (
            <>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Back"
                onClick={() => pantherWebviewGoBack("slack")}
              >
                <ArrowLeftIcon />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Reload"
                onClick={() => pantherWebviewReload("slack")}
              >
                <RefreshIcon size="md" />
              </Button>
            </>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Open in browser"
            render={<a href={externalUrl} target="_blank" rel="noreferrer" />}
          >
            <ExternalLinkIcon />
          </Button>
        </>
      }
    >
      {notice ? (
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-sm">
          <span className="min-w-40 flex-1 text-muted-foreground">{notice}</span>
          {!signedIn ? (
            <TitlecatSignInButton variant="outline" />
          ) : needsConnection || wrongWorkspace ? (
            <ConnectSlackButton />
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                clearSlackWorkspace();
                reloadConnections();
              }}
            >
              Check again
            </Button>
          )}
        </div>
      ) : null}
      {canEmbed ? (
        <SlackWebviewSurface
          notice={notice}
          teamId={teamId}
          targetChannelId={targetChannelId}
          targetMessageTs={targetMessageTs}
        />
      ) : (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>Open Slack in your browser</EmptyTitle>
            <EmptyDescription>
              In Panther’s desktop app you can add a Slack message and its replies to a draft.
            </EmptyDescription>
          </EmptyHeader>
          <Button size="sm" render={<a href={externalUrl} target="_blank" rel="noreferrer" />}>
            Open Slack
            <ExternalLinkIcon />
          </Button>
        </Empty>
      )}
    </PantherPage>
  );
}

function SlackWebviewSurface({
  notice,
  teamId,
  targetChannelId,
  targetMessageTs,
}: {
  readonly notice: string | null;
  readonly teamId: string | null;
  readonly targetChannelId: string | undefined;
  readonly targetMessageTs: string | null;
}) {
  const navigate = useNavigate();
  const addToThread = useAddItemsToThread();
  const panelHost = usePantherPanelHost();
  const hiddenThread = use(HiddenThreadContext);
  const visible = !hiddenThread && (panelHost === null || panelHost.active);
  const domReady = usePantherWebviewStore((state) => Boolean(state.domReady.slack));
  const askingKeysRef = useRef(new Map<string, AbortSignal>());
  const lastNavigatedTargetRef = useRef<string | null>(null);

  const initialUrl =
    targetChannelId && teamId
      ? slackWebUrl(teamId, targetChannelId, targetMessageTs)
      : SLACK_WEB_HOME_URL;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reopens a fresh Slack guest when the user returns after signing out
  useEffect(() => {
    if (visible) activatePantherWebview("slack", initialUrl);
  }, [initialUrl, visible]);

  const handleAsk = useEffectEvent(
    async (channelId: string, ts: string, threadTs: string | null) => {
      if (!visible) return;
      if (notice) {
        toastManager.add({ type: "info", title: notice });
        return;
      }
      const account = slackAccountSignal();
      const epoch = titlecatSessionEpoch();
      const workspace = usePantherWebviewStore.getState().slackContext.teamId ?? teamId;
      const isCurrent = () => {
        const currentTeam = usePantherWebviewStore.getState().slackContext.teamId;
        const connectedTeam = readSlackDirectory()?.identity.team_id;
        return (
          !account.aborted &&
          epoch === titlecatSessionEpoch() &&
          isTitlecatSignedIn() &&
          (!currentTeam || currentTeam === (workspace ?? connectedTeam)) &&
          (!workspace || !connectedTeam || workspace === connectedTeam)
        );
      };
      const key = `slack:${channelId}:${ts}`;
      if (!isCurrent() || askingKeysRef.current.get(key) === account) return;
      askingKeysRef.current.set(key, account);
      try {
        const { ref, object, replyCount } = await resolveSlackMessagePayload({
          channel: channelId,
          ts,
          threadTs,
          teamId: workspace,
          signal: AbortSignal.any([account, AbortSignal.timeout(120_000)]),
        });
        const attached = isCurrent()
          ? await addToThread({ objects: [object], links: presentRefs([ref]), isCurrent })
          : null;
        if (attached && isCurrent()) {
          toastManager.add({
            type: "success",
            title: replyCount
              ? `Added the Slack thread with ${replyCountLabel(replyCount)} to your draft`
              : "Added the Slack message to your draft",
          });
        }
      } catch (error) {
        if (isCurrent()) {
          if (needsSlackConnection(error)) requestSlackReconnect();
          toastManager.add({
            type: "error",
            title: "Couldn’t add the Slack conversation",
            description: slackAttachmentError(error),
          });
        }
      }
      if (askingKeysRef.current.get(key) === account) askingKeysRef.current.delete(key);
    },
  );

  const handleOpenSession = useEffectEvent((environmentId: string, threadId: string) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(sessionRef({ environmentId, threadId })),
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds the persistent Slack webview's overlay actions to this active Slack view
  useEffect(
    () =>
      registerSlackActionHandlers(
        {
          onAsk: (channelId, ts, threadTs) => void handleAsk(channelId, ts, threadTs),
          onOpenSession: (environmentId, threadId) => handleOpenSession(environmentId, threadId),
        },
        visible,
      ),
    [visible],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- navigates the persistent Slack webview only when an explicit deep-link target changes
  useEffect(() => {
    if (!visible || !targetChannelId || !teamId) return;
    const targetKey = `${teamId}:${targetChannelId}:${targetMessageTs ?? ""}`;
    if (lastNavigatedTargetRef.current === targetKey) return;
    lastNavigatedTargetRef.current = targetKey;
    pantherWebviewLoadUrl("slack", slackWebUrl(teamId, targetChannelId, targetMessageTs));
  }, [visible, teamId, targetChannelId, targetMessageTs]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <BrowserSurfaceSlot
        tabId={pantherWebviewTabId("slack")}
        visible={visible}
        className="flex min-h-0 flex-1 bg-white"
      />
      {!domReady ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/80">
          <Spinner />
        </div>
      ) : null}
    </div>
  );
}
