import {
  MessageId,
  RunId,
  PlanId,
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

import { ConnectedTeamThread } from "./ConnectedTeamThread";
import { ReadOnlyThreadTimeline } from "../../components/chat/ReadOnlyThreadTimeline";
import { titlecatErrorCode, titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import {
  groupCursorLines,
  readSessionPage,
  refreshedTranscript,
  sameTranscriptHistory,
  sessionTitle,
} from "./teamSessions";
import type { ReadSessionResult, SessionMessage, TeamSession } from "./teamSessionsApi";
import { TeamVisual } from "./TeamVisual";
import { TeamTranscriptContext } from "./threadAuthor";

const noAttachments: ReadonlyMap<string, string> = new Map();
const attachmentUrls = () => noAttachments;
const turnItemSource = { detail: () => Atom.make(AsyncResult.initial()) };
const ignore = () => null;

// Preserve native row order and run grouping. Identifiers are scoped to this publication.
function projectTranscript(
  session: TeamSession,
  messages: ReadonlyArray<SessionMessage>,
): OrchestrationV2ThreadProjection {
  const threadId = ThreadId.make(`team-${encodeURIComponent(session.id)}`);
  const providerInstanceId = ProviderInstanceId.make("panther");
  const updatedAt = DateTime.makeUnsafe(Date.parse(session.updatedAt) || 0);
  const items: OrchestrationV2TurnItem[] = [];
  for (const message of messages) {
    const view = session.source === "thread" ? message.view : undefined;
    const key = `${threadId}-${message.id}`;
    const timestamp = message.timestamp && Date.parse(message.timestamp);
    const at = timestamp ? DateTime.makeUnsafe(timestamp) : updatedAt;
    const base = {
      id: TurnItemId.make(key),
      messageId: MessageId.make(key),
      threadId,
      nodeId: null,
      runId: view ? RunId.make(threadId + "-run-" + view.run) : null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: items.length,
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
    items.push(
      message.role === "user"
        ? {
            ...base,
            type: "user_message",
            createdBy: "user",
            creationSource: "web",
            inputIntent: "turn_start",
            attachments: [],
          }
        : { ...base, type: "assistant_message", streaming: false, phase: "final_answer" },
    );
    for (const [index, result] of (view?.items ?? []).entries()) {
      const id = key + "-output-" + index;
      const time = DateTime.makeUnsafe(Date.parse(result.timestamp) || DateTime.toEpochMillis(at));
      const row = {
        ...base,
        id: TurnItemId.make(id),
        ordinal: items.length,
        startedAt: time,
        completedAt: time,
        updatedAt: time,
      };
      if (result.type === "proposed_plan") {
        items.push({
          ...row,
          type: "proposed_plan",
          planId: PlanId.make(id),
          markdown: result.text,
          streaming: false,
        });
      } else if (result.type === "image") {
        items.push({
          ...row,
          type: "assistant_message",
          messageId: MessageId.make(id),
          text: "![Generated image](panther-visual-" + result.attachmentId + ")",
          streaming: false,
          phase: "final_answer",
        });
      } else {
        items.push({
          ...row,
          type: "dynamic_tool",
          toolName: result.type,
          input: null,
          output:
            result.type === "html_render" ? { htmlRender: result } : { sentMessage: result.text },
        });
      }
    }
  }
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

function ThreadProgress({ session }: { readonly session: TeamSession }) {
  if (session.source !== "thread" || session.completed) return null;
  const label = session.stale
    ? "Connection lost. Waiting for an update…"
    : session.status === "working"
      ? "Working…"
      : session.status === "needs-you"
        ? session.mine
          ? "Waiting for your input"
          : "Waiting for the owner"
        : session.outcome === "failed"
          ? "Run failed"
          : session.outcome === "cancelled"
            ? "Cancelled"
            : session.outcome === "interrupted"
              ? "Interrupted"
              : "Waiting for an update…";
  return (
    <div
      role="status"
      className="chat-content-lane flex items-center gap-2 py-3 text-sm text-muted-foreground"
    >
      <span
        aria-hidden
        className={
          session.status === "working"
            ? "size-2 rounded-full bg-info-foreground"
            : "size-2 rounded-full bg-muted-foreground"
        }
      />
      {label}
    </div>
  );
}

export function TeamThreadTimeline({
  data,
  onChanged,
}: {
  readonly data: ReadSessionResult;
  readonly onChanged: () => void;
}) {
  const copy = <SavedThread data={data} onChanged={onChanged} />;
  return data.session.source === "thread" &&
    (data.session.nativeRead || data.session.archiveVersion !== undefined) ? (
    <ConnectedTeamThread key={data.session.id} session={data.session} onChanged={onChanged}>
      {copy}
    </ConnectedTeamThread>
  ) : (
    copy
  );
}

function SavedThread({
  data,
  onChanged,
}: {
  readonly data: ReadSessionResult;
  readonly onChanged: () => void;
}) {
  const [history, setHistory] = useState(data);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const page = history.session === data.session ? history : refreshedTranscript(history, data);
  if (page !== history) setHistory(page);
  const { session, nextCursor } = page;
  const messages = groupCursorLines(session, page.messages);
  const projection = projectTranscript(session, messages);
  async function loadEarlier() {
    if (loading || nextCursor === null) return;
    setLoading(true);
    setError(null);
    try {
      const earlier = await readSessionPage(session.id, { endingAt: nextCursor });
      if (!sameTranscriptHistory(data, earlier)) {
        onChanged();
        return;
      }
      if (earlier.nextCursor !== null && earlier.nextCursor >= nextCursor) {
        setError("Couldn’t load earlier messages. Try again.");
        return;
      }
      setHistory((current) =>
        current.nextCursor === nextCursor && sameTranscriptHistory(current, earlier)
          ? {
              ...current,
              messages: [...earlier.messages, ...current.messages],
              nextCursor: earlier.nextCursor,
            }
          : current,
      );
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
            sessionId: session.id,
            visualRevision: session.source === "thread" ? session.visualRevision : undefined,
            ready: new Set(session.source === "thread" ? session.readyOutputs : []),
            images: new Set(
              messages.flatMap(
                (message) =>
                  message.view?.items.flatMap((item) =>
                    item.type === "image" ? [item.attachmentId] : [],
                  ) ?? [],
              ),
            ),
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
            renderHtmlRender={({ htmlRender }) => (
              <TeamVisual
                key={htmlRender.attachmentId}
                attachmentId={htmlRender.attachmentId}
                reference={htmlRender}
              />
            )}
            renderFooter={() => <ThreadProgress session={session} />}
          >
            {ignore}
          </ReadOnlyThreadTimeline>
        </TeamTranscriptContext>
      )}
    </div>
  );
}
