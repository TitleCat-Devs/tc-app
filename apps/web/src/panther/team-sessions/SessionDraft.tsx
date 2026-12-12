import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { SquarePenIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { composerDraftHasUserContent, useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useRightPanelStore } from "../../rightPanelStore";
import { attachWorkObjectsToComposer } from "../panel/pantherComposerContextStore";
import { revealPantherThread } from "../panel/usePromotePageToPanel";
import { readTitlecatProject } from "../project/titlecatProject";
import { TitlecatProjectRow } from "../project/TitlecatProjectRow";
import { useSessionProject } from "../sessions/sessionProject";
import { titlecatErrorCode, titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import {
  estimateFreshTokens,
  latestSessionExchange,
  readSessionPage,
  sameDraftSession,
  sameLatestExchange,
  sameSessionMessage,
  sessionContext,
  sessionExcerpt,
  sessionTitle,
} from "./teamSessions";
import {
  MAX_CHECKPOINT,
  type ReadSessionResult,
  type SessionMessage,
  type TeamSession,
} from "./teamSessionsApi";
import { sameEmployee, useSessionEpoch, useSessionQuery } from "./useSessionQuery";

export function useSessionDraftOpener() {
  const epoch = useSessionEpoch();
  const { ref, destination, getProject } = useSessionProject();
  const openNewThread = useNewThreadHandler();
  const stillCurrent = () => {
    const current = readTitlecatProject().ref;
    return (
      sameEmployee(epoch) &&
      current?.environmentId === ref?.environmentId &&
      current?.projectId === ref?.projectId
    );
  };
  const openDraft = async (session: TeamSession, text: string) => {
    if (!destination || !stillCurrent()) return false;
    const project = await getProject();
    if (!project || !stillCurrent()) return false;
    const object = sessionContext(session, text);
    const opened = await openNewThread(scopeProjectRef(project.environmentId, project.id));
    if (!opened || !stillCurrent()) return false;
    const drafts = useComposerDraftStore.getState();
    const draft = drafts.getDraftSession(opened.draftId);
    if (
      !draft ||
      draft.promotedTo ||
      draft.environmentId !== project.environmentId ||
      draft.threadId !== opened.threadId ||
      draft.projectId !== project.id ||
      composerDraftHasUserContent(drafts.getComposerDraft(opened.draftId))
    ) {
      toastManager.add({
        type: "warning",
        title: "Draft changed",
        description: "No session context was added.",
      });
      return false;
    }
    const threadRef = scopeThreadRef(project.environmentId, opened.threadId);
    useRightPanelStore.getState().setMaximized(threadRef, false);
    revealPantherThread(threadRef);
    // Presence links are team-visible. The user asked for a private, unsent snapshot.
    attachWorkObjectsToComposer({ target: opened.draftId, threadRef, objects: [object] });
    return true;
  };
  return { destination, openDraft };
}

interface DraftProps {
  readonly data: ReadSessionResult;
  readonly cursor: number | "latest";
  readonly onClose: () => void;
  readonly onUnavailable: () => void;
}

async function readDraftPage(props: DraftProps, cursor: number | "latest", signal?: AbortSignal) {
  const { session } = props.data;
  try {
    return await readSessionPage(session.id, cursor, signal);
  } catch (error) {
    const code = titlecatErrorCode(error);
    const status = titlecatErrorStatus(error);
    if (
      !signal?.aborted &&
      session.source === "thread" &&
      (code === "private_session" ||
        code === "unavailable" ||
        status === 401 ||
        status === 403 ||
        status === 404)
    )
      props.onUnavailable();
    throw error;
  }
}

export function TranscriptContinuation(props: DraftProps) {
  // Keep the reviewed exchange fixed while the detail view keeps checking access.
  const latest = useSessionQuery(
    props.data.session.id,
    (signal) => readDraftPage(props, "latest", signal),
    "paused",
  );
  return <SessionDraft {...props} messageId={null} latest={latest} />;
}

const changedSource = "The session changed. Refresh and review the current source first.";

function exchangeDescription(messages: ReadonlyArray<SessionMessage>) {
  if (messages.length === 2) return "Only the latest user message and the last reply are included.";
  if (messages[0]?.role === "user")
    return "Only the latest user message is included. No reply is available.";
  if (messages[0]?.role === "assistant")
    return "Only the latest reply is included. Its user message is unavailable.";
  return "No messages are available to include. Write your own summary below.";
}

export function SessionDraft(
  props: DraftProps & {
    readonly messageId: string | null;
    readonly latest?: ReturnType<typeof useSessionQuery<ReadSessionResult>>;
  },
) {
  const { messageId, cursor, latest, onClose } = props;
  const [data] = useState(props.data);
  const message = data.messages.find((item) => item.id === messageId);
  const { session, checkpoint } = data;
  const page =
    latest?.status === "ready" && sameDraftSession(data, latest.data) ? latest.data : null;
  const exchange = page ? latestSessionExchange(page.messages) : null;
  const excerpt = message ? sessionExcerpt(message) : exchange;
  const [writeSummary, setWriteSummary] = useState(false);
  const empty = exchange?.messages.length === 0;
  const usingSummary = writeSummary || empty;
  const [summary, setSummary] = useState("");
  const [edited, setEdited] = useState<string>();
  const text = usingSummary
    ? summary
    : (edited ?? excerpt?.body ?? (session.source === "panther" ? (checkpoint ?? "") : ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const { destination, openDraft } = useSessionDraftOpener();
  const tokens = estimateFreshTokens(session, text);

  const open = async (trigger: HTMLElement) => {
    const review = usingSummary ? null : page;
    const current = await readDraftPage(props, review ? "latest" : cursor);
    // A live privacy check can remove the dialog while the validation request is in flight.
    if (!trigger.isConnected) return;
    if (
      !sameDraftSession(data, current) ||
      (messageId !== null && !message) ||
      (message && !current.messages.some((item) => sameSessionMessage(message, item))) ||
      (review && !sameLatestExchange(review, current))
    ) {
      setError(changedSource);
      return;
    }
    if (await openDraft(session, text)) onClose();
    else
      setError("Couldn’t open a draft. Check your project in Settings → Accounts and try again.");
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogPopup showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{latest ? "Continue in new thread" : "Prepare a new draft"}</DialogTitle>
          <DialogDescription>
            {destination
              ? `The draft opens in ${destination} with only this snapshot and a link. You decide what to ask and when to send it.`
              : "Reconnect the project or choose where new threads should open."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {!destination && <TitlecatProjectRow mode="setup" />}
          <div className="space-y-1">
            <p className="font-medium text-sm wrap-anywhere" dir="auto">
              {sessionTitle(session)}
            </p>
            <p className="text-muted-foreground text-xs wrap-anywhere">{session.owner}</p>
          </div>
          {latest && !empty ? (
            <ToggleGroup
              aria-label="Draft context"
              disabled={busy}
              value={[usingSummary ? "summary" : "exchange"]}
              onValueChange={([value]) => {
                if (!value) return;
                setWriteSummary(value === "summary");
                setError(null);
              }}
            >
              <Toggle value="exchange">Latest exchange</Toggle>
              <Toggle value="summary">My summary</Toggle>
            </ToggleGroup>
          ) : null}
          {latest && !usingSummary && !page ? (
            latest.status === "loading" ? (
              <p role="status" className="text-sm text-muted-foreground">
                Loading the latest exchange…
              </p>
            ) : (
              <div className="space-y-2">
                <p role="alert" className="text-sm text-destructive-foreground">
                  {latest.status === "ready"
                    ? changedSource
                    : "Couldn’t load the latest messages. Try again or write your own summary."}
                </p>
                <Button size="sm" variant="outline" onClick={latest.reload}>
                  Try again
                </Button>
              </div>
            )
          ) : (
            <>
              <div className="space-y-1.5">
                {exchange && page && (!usingSummary || empty) ? (
                  <div className="space-y-1 text-xs text-muted-foreground">
                    <p>{exchangeDescription(exchange.messages)}</p>
                    {session.source === "archive" &&
                    (page.session.indexing || page.nextCursor !== null) ? (
                      <p className="text-warning-foreground">
                        The archive may be incomplete. Check the context before continuing.
                      </p>
                    ) : null}
                  </div>
                ) : null}
                <div className="flex items-center justify-between gap-2">
                  <label className="text-sm font-medium" htmlFor={id}>
                    Context to attach
                  </label>
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {text.length.toLocaleString()} / {MAX_CHECKPOINT.toLocaleString()}
                  </span>
                </div>
                <Textarea
                  id={id}
                  rows={7}
                  maxLength={MAX_CHECKPOINT}
                  value={text}
                  disabled={busy}
                  placeholder="Summarize what matters for the new thread."
                  onPaste={(event) => {
                    if (session.source === "panther") return;
                    const { value, selectionStart, selectionEnd } = event.currentTarget;
                    const paste = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
                    if (
                      value.length - (selectionEnd - selectionStart) + paste.length >
                      MAX_CHECKPOINT
                    ) {
                      event.preventDefault();
                      setError(
                        `Nothing was pasted. Keep the context within ${MAX_CHECKPOINT.toLocaleString()} characters.`,
                      );
                    }
                  }}
                  onChange={(event) => {
                    if (usingSummary) setSummary(event.currentTarget.value);
                    else setEdited(event.currentTarget.value);
                    setError(null);
                  }}
                />
                {!usingSummary && excerpt?.truncated ? (
                  <p className="text-warning-foreground text-xs">
                    This excerpt is shortened. Check that it includes the details you need.
                  </p>
                ) : null}
              </div>
              <div className="space-y-1 text-xs leading-relaxed">
                <p className="font-medium tabular-nums">
                  {tokens
                    ? `About ${tokens.toLocaleString()} fresh input tokens`
                    : "Add a short summary to estimate input"}
                </p>
                <p className="text-muted-foreground">
                  Estimate for this attachment only. The new thread starts without the original
                  conversation or its cached input. Actual usage depends on the model.
                </p>
              </div>
            </>
          )}
          {error ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {error}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!tokens || !destination || busy}
            onClick={(event) => {
              setBusy(true);
              setError(null);
              void open(event.currentTarget)
                .catch(() => {
                  setError("Couldn’t open a draft. Check access to the source and your workspace.");
                })
                .finally(() => setBusy(false));
            }}
          >
            <SquarePenIcon /> {busy ? "Opening…" : "Open unsent draft"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
