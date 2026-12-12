import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { OrchestrationV2ProjectedTurnItem, ScopedThreadRef } from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import { PenLineIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { Button } from "../../components/ui/button";
import { useComposerDraftStore } from "../../composerDraftStore";
import {
  useQuietThreadProjection,
  useThreadStatus,
  useTimelineVisibleTurnItems,
} from "../../state/entities";
import { containsLikelySecret, isPrivateMarker } from "../capture/capturePrivacy";
import {
  SESSION_NOTE_KIND,
  WORK_OBJECT_KIND,
  workObjectRecord,
  type WorkObject,
} from "../objects/workObject";
import { readPantherDraftContextRecords } from "../panel/pantherComposerContextStore";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { titlecatSessionId } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";

export function mailReplySource(
  kind: "gmail" | "support",
  mailbox: string,
  thread: string,
  message: string,
) {
  return JSON.stringify([kind, mailbox, thread, message]);
}

// Keep only the identity of the last draft request in each active chat. The reply never leaves
// the live thread until the employee explicitly inserts it in their own editor.
interface Request {
  source: string;
  contextId: string;
  login: string;
  account: AbortSignal | undefined;
}
const requests = new Map<string, Request>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
function notify() {
  for (const listener of listeners) listener();
}
onTitlecatSessionReset(() => {
  requests.clear();
  notify();
});

export function rememberDraftRequest(
  thread: ScopedThreadRef,
  source: string,
  object: WorkObject,
  login: string,
  account: AbortSignal | undefined,
) {
  const store = useComposerDraftStore.getState();
  const target = store.getDraftIdByRef(thread) ?? thread;
  const prompt = store.getComposerDraft(target)?.prompt;
  if (!prompt || login !== titlecatSessionId() || account?.aborted) return;
  const records = readPantherDraftContextRecords(target, prompt);
  const candidate = records?.length === 1 ? records[0] : undefined;
  const expected = workObjectRecord(object);
  const key = scopedThreadKey(thread);
  requests.delete(key);
  if (
    candidate?.kind === WORK_OBJECT_KIND &&
    "payload" in candidate &&
    "payload" in expected &&
    Equal.equals(candidate.payload, expected.payload)
  ) {
    requests.set(key, { source, login, account, contextId: candidate.contextId });
  }
  notify();
}

export function mailReplyText(
  { runs, thread }: Pick<ThreadStructure, "runs" | "thread">,
  rows: readonly OrchestrationV2ProjectedTurnItem[],
  contextId: string,
) {
  const user = rows.findLast(({ item }) => item.type === "user_message");
  const prompt = user?.item;
  if (
    user?.visibility !== "local" ||
    user.sourceThreadId !== thread.id ||
    prompt?.type !== "user_message" ||
    prompt.threadId !== thread.id ||
    prompt.createdBy !== "user" ||
    prompt.textOmitted ||
    prompt.senderThreadId ||
    prompt.linkedSender ||
    prompt.context?.guest ||
    !prompt.context
  )
    return null;
  const sources = prompt.context.records.filter(
    ({ kind }) => kind === WORK_OBJECT_KIND || kind === SESSION_NOTE_KIND,
  );
  if (
    sources.length !== 1 ||
    sources[0]?.kind !== WORK_OBJECT_KIND ||
    sources[0].contextId !== contextId
  )
    return null;
  const run = runs.findLast(
    (candidate) => candidate.threadId === thread.id && candidate.userMessageId === prompt.messageId,
  );
  if (run?.status !== "completed") return null;
  const row = rows.findLast(
    ({ item }) => item.type === "assistant_message" && item.runId === run.id,
  );
  const answer = row?.item;
  if (
    row?.visibility !== "local" ||
    row.sourceThreadId !== thread.id ||
    answer?.type !== "assistant_message" ||
    answer.threadId !== thread.id ||
    answer.status !== "completed" ||
    answer.parentItemId ||
    answer.streaming ||
    answer.delivery ||
    answer.textOmitted ||
    answer.attachments?.length ||
    answer.toolSource ||
    answer.toolSurface ||
    answer.deferredWork ||
    (answer.phase && answer.phase !== "final_answer") ||
    !answer.text.trim() ||
    isPrivateMarker(answer.text) ||
    containsLikelySecret(answer.text)
  )
    return null;
  return answer.text;
}

export function useAgentReply(source?: string) {
  const host = usePantherPanelHost();
  const thread = host?.active && source ? host.threadRef : null;
  const current = () => {
    const request = thread && requests.get(scopedThreadKey(thread));
    return request &&
      request.source === source &&
      !request.account?.aborted &&
      request.login === titlecatSessionId()
      ? request
      : null;
  };
  const request = useSyncExternalStore(subscribe, current);
  const ref = request ? thread : null;
  const status = useThreadStatus(ref);
  const detail = useQuietThreadProjection(ref);
  const rows = useTimelineVisibleTurnItems(ref);
  if (
    !request ||
    !ref ||
    status !== "live" ||
    detail?.environmentId !== ref.environmentId ||
    detail.projection.thread.id !== ref.threadId
  )
    return null;
  const text = mailReplyText(detail.projection, rows, request.contextId);
  if (!text) return null;
  const isCurrent = () => current() === request;
  return {
    text,
    isCurrent,
    markSaved: () => {
      if (!isCurrent()) return;
      requests.delete(scopedThreadKey(ref));
      notify();
    },
  };
}

export function AgentReply({
  source,
  onInsert,
}: {
  readonly source: string;
  readonly onInsert: (body: string, markSaved: () => void) => void;
}) {
  const reply = useAgentReply(source);
  if (!reply) return null;
  return (
    <section
      aria-label="Agent suggestion"
      className="space-y-2 border-y border-info/20 bg-info/5 px-3 py-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 font-medium text-sm">
          <PenLineIcon aria-hidden className="size-4 text-info-foreground" />
          Agent suggestion
        </p>
        <Button
          size="compact"
          variant="outline"
          onClick={() => {
            if (reply.isCurrent()) onInsert(reply.text, reply.markSaved);
          }}
        >
          Insert into reply
        </Button>
      </div>
      <p className="max-h-44 max-w-[72ch] overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed wrap-anywhere">
        {reply.text}
      </p>
    </section>
  );
}
