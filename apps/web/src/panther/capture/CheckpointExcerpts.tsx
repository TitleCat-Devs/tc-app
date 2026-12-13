import { threadKey } from "@t3tools/client-runtime/state/entities";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import {
  composerDraftHasUserContent,
  useComposerDraftStore,
  useThreadHasUnsentDraft,
} from "../../composerDraftStore";
import {
  useQuietThreadProjection,
  useThreadHistory,
  useThreadStatus,
  useTimelineVisibleTurnItems,
} from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { revealPantherThread } from "../panel/usePromotePageToPanel";
import { hasCompleteHistory } from "./capturePrivacy";
import { checkpointReplies } from "./checkpointReplies";
import { canSharePantherThread, usePrivatePantherThread } from "./usePrivatePantherThread";

interface ExcerptProps {
  readonly threadRef: ScopedThreadRef;
  readonly onAdd: (text: string) => void;
  readonly maxLength: number;
}

export function CheckpointExcerpts(props: ExcerptProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button
          size="xs"
          variant="outline"
          aria-expanded={open}
          disabled={!open && props.maxLength <= 0}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide replies" : "Choose a reply"}
        </Button>
        <SummaryRequest threadRef={props.threadRef} />
      </div>
      {open && (
        <Preview
          key={threadKey(props.threadRef)}
          threadRef={props.threadRef}
          maxLength={props.maxLength}
          onAdd={(text) => {
            props.onAdd(text);
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

function SummaryRequest({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const host = usePantherPanelHost();
  const hasDraft = useThreadHasUnsentDraft(threadRef);
  const [status, setStatus] = useState<"added" | "unavailable" | null>(null);
  if (
    !host?.threadRef ||
    typeof host.composerDraftTarget === "string" ||
    threadKey(host.composerDraftTarget) !== threadKey(threadRef)
  )
    return null;

  return (
    <>
      <Button
        size="xs"
        variant="outline"
        disabled={hasDraft || !host.active}
        onClick={() => {
          const drafts = useComposerDraftStore.getState();
          if (
            !canSharePantherThread(threadRef) ||
            !readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope) ||
            composerDraftHasUserContent(drafts.getComposerDraft(threadRef))
          ) {
            setStatus("unavailable");
            return;
          }
          drafts.setPrompt(
            threadRef,
            "Draft a brief handover for my review using this conversation. Include the goal, verified findings, key references, outstanding work and anything to check before retrying an action. Omit private details and credentials. Only write the summary here.",
          );
          setStatus("added");
          revealPantherThread(threadRef);
        }}
      >
        Draft a summary request
      </Button>
      <span className="basis-full text-xs text-muted-foreground" role="status">
        {hasDraft && status === "added"
          ? "Request added to your thread. Review it before sending, then paste the parts you want to share."
          : hasDraft
            ? "Your thread has an unsent draft. Review it before adding another request."
            : status === "unavailable"
              ? "Check that this thread is connected and editable, then try again."
              : "Adds an editable request. If you send it, the request and reply follow this thread’s visibility."}
      </span>
    </>
  );
}

function Preview({ threadRef, onAdd, maxLength }: ExcerptProps) {
  const status = useThreadStatus(threadRef);
  const detail = useQuietThreadProjection(threadRef);
  const history = useThreadHistory(threadRef);
  const rows = useTimelineVisibleTurnItems(threadRef);
  const isPrivate = usePrivatePantherThread(threadRef);
  if (status !== "live" || !detail || !hasCompleteHistory(history)) {
    return (
      <p className="text-xs text-muted-foreground" role="status">
        Only a fully loaded thread can supply excerpts. You can still write your own checkpoint.
      </p>
    );
  }
  const replies = isPrivate ? [] : checkpointReplies(detail.projection, rows, maxLength);
  if (!replies.length) {
    return (
      <p className="text-xs text-muted-foreground" role="status">
        {maxLength <= 0
          ? "Your checkpoint is full."
          : "No replies available. Only finished answers without private or attached context can be added."}
      </p>
    );
  }
  return <ReplyPicker replies={replies} onAdd={onAdd} threadRef={threadRef} />;
}

function ReplyPicker({
  replies,
  threadRef,
  onAdd,
}: Omit<ExcerptProps, "maxLength"> & { readonly replies: ReturnType<typeof checkpointReplies> }) {
  // Keep the reviewed answer selected when the agent finishes another turn.
  const [selected, setSelected] = useState(replies[0]!.id);
  const [stale, setStale] = useState(false);
  const index = replies.findIndex((reply) => reply.id === selected);
  const reply = replies[index];
  if (!reply || stale) {
    return (
      <p className="text-xs text-muted-foreground" role="status">
        This reply is no longer available. Close and reopen the picker to review current replies.
      </p>
    );
  }
  return (
    <div className="space-y-2 rounded-lg border p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground" aria-live="polite">
          Reply {index + 1} of {replies.length}
          {reply.truncated && " (excerpt)"}
        </span>
        {replies.length > 1 && (
          <div className="flex gap-1">
            <Button
              size="xs"
              variant="ghost"
              disabled={index === 0}
              onClick={() => setSelected(replies[index - 1]!.id)}
            >
              Newer
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={index === replies.length - 1}
              onClick={() => setSelected(replies[index + 1]!.id)}
            >
              Older
            </Button>
          </div>
        )}
      </div>
      <p
        key={reply.id}
        className="max-h-32 overflow-y-auto text-sm whitespace-pre-wrap wrap-anywhere select-text"
        tabIndex={0}
      >
        {reply.text}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          Review for private details before sharing.
        </span>
        <Button
          size="xs"
          variant="secondary"
          onClick={() => {
            if (canSharePantherThread(threadRef, true)) onAdd(reply.text);
            else setStale(true);
          }}
        >
          Add to draft
        </Button>
      </div>
    </div>
  );
}
