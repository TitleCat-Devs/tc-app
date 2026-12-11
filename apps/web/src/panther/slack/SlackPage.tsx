import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon, ExternalLinkIcon } from "lucide-react";
import { use, useEffect, useEffectEvent, useRef } from "react";

import { BrowserSurfaceSlot } from "~/browser/BrowserSurfaceSlot";
import { HiddenThreadContext } from "~/components/chat/backgroundThread";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";
import { buildThreadRouteParams } from "~/threadRoutes";

import { errorMessage } from "../errorMessage";
import { presentRefs, slackMessageRef } from "../links/itemRef";
import { sessionRef } from "../links/itemSessionsStore";
import { usePantherLocation, usePantherPanelHost } from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { PantherPage } from "../PantherPage";
import {
  activatePantherWebview,
  pantherWebviewGoBack,
  pantherWebviewLoadUrl,
  pantherWebviewReload,
  pantherWebviewTabId,
  registerSlackActionHandlers,
  usePantherWebviewStore,
} from "../webview/pantherWebviewStore";
import { promptConversationLabel, slackMessageObject } from "./agentPrompt";
import { fetchMessage, fetchPermalink, type SlackMessage } from "./slackApi";
import {
  conversationTitle,
  formatSlackText,
  messageAuthor,
  messageBodies,
  tsToParam,
  type MentionNames,
} from "./slackLogic";
import {
  parseSlackSearch,
  SLACK_WEB_HOME_URL,
  slackSearchMessageTs,
  slackWebUrl,
} from "./slackRoute";
import {
  ensureBots,
  ensureConversation,
  ensureSlackDirectory,
  ensureUsers,
  readSlackDirectory,
  useSlackState,
} from "./slackStore";

function buildSlackHelpers() {
  const directory = readSlackDirectory();
  const users = directory?.users ?? new Map();
  const bots = directory?.bots ?? new Map();
  const conversationsById = directory?.conversationsById ?? new Map();
  const myUserId = directory?.identity.user_id ?? "";
  const author = (message: SlackMessage) => messageAuthor(message, users, bots);
  const names: MentionNames = {
    user: (id: string) => users.get(id)?.profile?.display_name || users.get(id)?.real_name,
    channel: (id: string) => conversationsById.get(id)?.name,
  };
  return { directory, users, conversationsById, myUserId, author, names };
}

function fallbackPermalink(channel: string, ts: string, threadTs?: string | null): string | null {
  const base = readSlackDirectory()?.identity.url;
  if (!base) return null;
  const reply = threadTs !== undefined && threadTs !== null && threadTs !== ts;
  return `${base}archives/${channel}/${tsToParam(ts)}${
    reply ? `?${new URLSearchParams({ thread_ts: threadTs, cid: channel })}` : ""
  }`;
}

async function resolveSlackMessagePayload(channelId: string, ts: string, threadTs?: string | null) {
  await ensureConversation(channelId);
  const [message, fetchedPermalink] = await Promise.all([
    fetchMessage(channelId, ts, threadTs),
    fetchPermalink(channelId, ts).catch(() => null),
  ]);
  if (message === null) {
    throw new Error("Could not load that Slack message. Make sure Slack is connected in Settings.");
  }
  await Promise.all([
    ensureUsers([message.user, ...(message.reply_users ?? [])]),
    ensureBots([message]),
  ]);
  const { conversationsById, users, myUserId, author, names } = buildSlackHelpers();
  const conversation = conversationsById.get(channelId);
  const label = conversation ? promptConversationLabel(conversation, users, myUserId) : "Slack";
  const channelTitle = conversation ? conversationTitle(conversation, users, myUserId) : "Slack";
  const sender = author(message).name;
  const plainBody = messageBodies(message)
    .map((body) => formatSlackText(body, names))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const title = plainBody
    ? `${sender} in ${channelTitle}: ${plainBody.slice(0, 72)}`
    : `${sender} in ${channelTitle}`;
  const permalink =
    fetchedPermalink ?? fallbackPermalink(channelId, ts, message.thread_ts ?? threadTs);
  const ref = slackMessageRef(channelId, ts, title, plainBody || message.text);
  const object = await slackMessageObject({
    channel: channelId,
    conversation: label,
    message,
    title: ref?.title ?? `Message in ${label}`,
    ref,
    permalink,
    author,
    names,
  });
  return { ref, object, title };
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the Slack directory for channel deep-linking and WorkObject names
  useEffect(ensureSlackDirectory, []);

  const directoryTeamId =
    directory.status === "ready" ? directory.directory.identity.team_id : null;
  const teamId = activeContext.teamId ?? directoryTeamId;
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
      {canEmbed ? (
        <SlackWebviewSurface
          teamId={teamId}
          targetChannelId={targetChannelId}
          targetMessageTs={targetMessageTs}
        />
      ) : (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>Slack opens in the desktop app</EmptyTitle>
            <EmptyDescription>
              Slack can’t be embedded in a browser tab, so it opens in a new one here.
            </EmptyDescription>
          </EmptyHeader>
          <Button size="sm" render={<a href={externalUrl} target="_blank" rel="noreferrer" />}>
            Open Slack in browser
            <ExternalLinkIcon />
          </Button>
        </Empty>
      )}
    </PantherPage>
  );
}

function SlackWebviewSurface({
  teamId,
  targetChannelId,
  targetMessageTs,
}: {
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
  const askingKeysRef = useRef(new Set<string>());
  const lastNavigatedTargetRef = useRef<string | null>(null);

  const initialUrl =
    targetChannelId && teamId
      ? slackWebUrl(teamId, targetChannelId, targetMessageTs)
      : SLACK_WEB_HOME_URL;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- activates the persistent app-root Slack webview on first open
  useEffect(() => {
    activatePantherWebview("slack", initialUrl);
  }, [initialUrl]);

  const handleAsk = useEffectEvent(
    async (channelId: string, ts: string, threadTs: string | null) => {
      const key = `slack:${channelId}:${ts}`;
      if (askingKeysRef.current.has(key)) return;
      askingKeysRef.current.add(key);
      try {
        const { ref, object } = await resolveSlackMessagePayload(channelId, ts, threadTs);
        await addToThread({ objects: [object], links: presentRefs([ref]) });
      } catch (error) {
        toastManager.add({
          type: "error",
          title: "Couldn't add Slack message to thread",
          description: errorMessage(error),
        });
      }
      askingKeysRef.current.delete(key);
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
    if (!targetChannelId || !teamId) return;
    const targetKey = `${teamId}:${targetChannelId}:${targetMessageTs ?? ""}`;
    if (lastNavigatedTargetRef.current === targetKey) return;
    lastNavigatedTargetRef.current = targetKey;
    pantherWebviewLoadUrl("slack", slackWebUrl(teamId, targetChannelId, targetMessageTs));
  }, [teamId, targetChannelId, targetMessageTs]);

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
