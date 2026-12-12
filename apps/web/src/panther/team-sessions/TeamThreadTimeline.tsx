import {
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState } from "react";

import { ReadOnlyThreadTimeline } from "../../components/chat/ReadOnlyThreadTimeline";
import { titlecatErrorCode, titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import {
  groupCursorLines,
  readSessionPage,
  refreshedTranscript,
  sameDraftSession,
  sessionTitle,
} from "./teamSessions";
import type { ReadSessionResult, SessionMessage, TeamSession } from "./teamSessionsApi";
import { TeamTranscriptContext } from "./threadAuthor";

const noAttachments: ReadonlyMap<string, string> = new Map();
const attachmentUrls = () => noAttachments;
const turnItemSource = { detail: () => Atom.make(AsyncResult.initial()) };
const ignore = () => null;

// Team sessions contain only the published conversation. Give the timeline local row keys,
// never the owner's machine, project, thread or provider identities.
function projectTranscript(
  session: TeamSession,
  messages: ReadonlyArray<SessionMessage>,
): OrchestrationV2ThreadProjection {
  const threadId = ThreadId.make(`team-${encodeURIComponent(session.id)}`);
  const providerInstanceId = ProviderInstanceId.make("panther");
  const updatedAt = DateTime.makeUnsafe(Date.parse(session.updatedAt) || 0);
  const items = messages.map((message, index): OrchestrationV2TurnItem => {
    const key = `${threadId}-${message.id}`;
    const timestamp = message.timestamp && Date.parse(message.timestamp);
    const at = timestamp ? DateTime.makeUnsafe(timestamp) : updatedAt;
    const base = {
      id: TurnItemId.make(key),
      messageId: MessageId.make(key),
      threadId,
      nodeId: null,
      runId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: index,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      text: message.text
        ? message.truncated
          ? `${message.text}\n\n[Source truncated]`
          : message.text
        : "Message unavailable.",
    } as const;
    return message.role === "user"
      ? {
          ...base,
          type: "user_message",
          createdBy: "user",
          creationSource: "web",
          inputIntent: "turn_start",
          attachments: [],
        }
      : { ...base, type: "assistant_message", streaming: false, phase: "final_answer" };
  });
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("panther-team"),
      title: sessionTitle(session),
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: session.tool },
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: items[0]?.updatedAt ?? updatedAt,
      updatedAt,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: items,
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: items.map((item, position) => ({
      position,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item,
    })),
    updatedAt,
  };
}

function sameTranscript(a: ReadSessionResult, b: ReadSessionResult) {
  return (
    sameDraftSession(a, b) &&
    a.session.updatedAt === b.session.updatedAt &&
    a.session.messageCount === b.session.messageCount
  );
}

export function TeamThreadTimeline({
  data,
  onChanged,
}: {
  readonly data: ReadSessionResult;
  readonly onChanged: () => void;
}) {
  const [history, setHistory] = useState<ReadSessionResult>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const page = history ? refreshedTranscript(history, data) : data;
  if (history && page !== history) setHistory(page === data ? undefined : page);
  const { session, nextCursor } = page;
  const messages = groupCursorLines(session, page.messages);
  const projection = projectTranscript(session, messages);
  async function loadEarlier() {
    if (loading || nextCursor === null) return;
    setLoading(true);
    setError(null);
    try {
      const earlier = await readSessionPage(session.id, { endingAt: nextCursor });
      if (!sameTranscript(data, earlier)) {
        onChanged();
        return;
      }
      if (earlier.nextCursor !== null && earlier.nextCursor >= nextCursor) {
        setError("Couldn’t load earlier messages. Try again.");
        return;
      }
      setHistory({ ...earlier, messages: [...earlier.messages, ...page.messages] });
    } catch (failure) {
      const status = titlecatErrorStatus(failure);
      const code = titlecatErrorCode(failure);
      if (
        status === 401 ||
        status === 403 ||
        status === 404 ||
        code === "private_session" ||
        code === "unavailable"
      ) {
        onChanged();
      } else {
        setError("Couldn’t load earlier messages. Try again.");
      }
    }
  }
  return (
    <div
      data-chat-canvas
      className="flex min-h-0 min-w-0 flex-1 flex-col [--chat-lane-inset-end:0px] [--chat-lane-inset-start:0px] [--chat-timeline-gutter:0px]"
    >
      {messages.length === 0 && nextCursor === null ? (
        <p className="m-auto p-4 text-muted-foreground text-sm">
          No visible messages in this session.
        </p>
      ) : (
        <TeamTranscriptContext
          value={{
            author: session.mine ? null : session.author || session.owner,
            untimed: new Set(
              messages
                .filter((message) => !message.timestamp)
                .map((message) => projection.thread.id + "-" + message.id),
            ),
          }}
        >
          <ReadOnlyThreadTimeline
            threadKey={projection.thread.id}
            projection={projection}
            historyControls={
              nextCursor === null
                ? undefined
                : {
                    hasMoreHistory: true,
                    loading,
                    error,
                    onLoadEarlier: () => void loadEarlier().finally(() => setLoading(false)),
                  }
            }
            turnItemSource={turnItemSource}
            attachmentUrls={attachmentUrls}
            onImageExpand={ignore}
            onFileOpen={ignore}
            renderHtmlRender={ignore}
          >
            {ignore}
          </ReadOnlyThreadTimeline>
        </TeamTranscriptContext>
      )}
    </div>
  );
}
