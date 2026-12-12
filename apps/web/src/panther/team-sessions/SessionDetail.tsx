import { useNavigate } from "@tanstack/react-router";
import {
  ArrowRightLeftIcon,
  BookmarkCheckIcon,
  BookmarkIcon,
  ExternalLinkIcon,
  LockIcon,
  MessageCircleQuestionMarkIcon,
  NotebookPenIcon,
  SquarePenIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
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
import { toastManager } from "../../components/ui/toast";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { RefreshButton, TitlecatQueryView } from "../PantherPage";
import { refreshPantherSessionCapture } from "../capture/usePantherSessionCapture";
import { HANDOVERS_KEY, QUESTIONS_KEY } from "../home/workApi";
import { makeItemSessionPrivate, sessionRef } from "../links/itemSessionsStore";
import { usePantherNavigate } from "../panel/pantherRouter";
import { revealPantherThread } from "../panel/usePromotePageToPanel";
import { TitlecatProjectRow } from "../project/TitlecatProjectRow";
import { titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { reloadSharedTitlecatQueries } from "../useTitlecatQuery";
import { CheckpointEditor, StopSharing } from "./CheckpointEditor";
import {
  SessionDraft,
  sessionDraftDescription,
  TranscriptContinuation,
  useSessionDraftOpener,
} from "./SessionDraft";
import { TeamSessionQuestions } from "./TeamSessionQuestions";
import {
  SessionAvatar,
  SessionBackLink,
  SessionPerson,
  sessionName,
  SessionPager,
  SessionStatus,
  SessionTime,
  SIGN_IN_REASON,
  useSessionPages,
} from "./SessionParts";
import {
  canAcceptHandover,
  estimateFreshTokens,
  readSessionPage,
  sessionTitle,
  sourceName,
  type SessionFilters,
} from "./teamSessions";
import {
  acceptHandover,
  declineHandover,
  followTeamSession,
  sessionActionError,
  sessionSource,
  type ReadSessionResult,
  type SessionMessage,
  type TeamSession,
} from "./teamSessionsApi";
import { CopyTeamLink } from "./CopyTeamLink";
import { TeamThreadTimeline } from "./TeamThreadTimeline";
import { useSessionQuery } from "./useSessionQuery";

type SessionDialog =
  | { readonly kind: "edit" }
  | { readonly kind: "questions" }
  | { readonly kind: "accept" }
  | { readonly kind: "draft" };

export function SessionDetail({
  id,
  questionId,
  filters,
}: {
  readonly id: string;
  readonly questionId: string | null;
  readonly filters: SessionFilters;
}) {
  const navigate = usePantherNavigate();
  const pages = useSessionPages();
  const source = sessionSource(id);
  const [dialog, setDialog] = useState<SessionDialog | null>(
    source !== "panther"
      ? null
      : questionId
        ? { kind: "questions" }
        : filters.view === "handovers"
          ? { kind: "accept" }
          : null,
  );
  const [saving, setSaving] = useState(false);
  const cursor = source === "panther" ? pages.cursor : "latest";
  const query = useSessionQuery(
    `${id}:${cursor}`,
    (signal) => readSessionPage(id, cursor === "latest" ? { endingAt: cursor } : cursor, signal),
    dialog && source === "panther" ? "paused" : source === "archive" ? "once" : "live",
    source !== "panther",
  );
  const backToSessions = () =>
    void navigate({ to: "/sessions", replace: true, search: { ...filters } });
  const close = () => {
    setDialog(null);
    if (questionId)
      void navigate({
        to: "/sessions",
        replace: true,
        search: { ...filters, session: id },
      });
  };
  const changed = () => {
    close();
    query.reload();
  };

  return (
    <div
      className={cn(
        "min-h-0 flex-1 scrollbar-gutter-both",
        source === "panther" ? "overflow-y-auto" : "flex flex-col",
      )}
    >
      <div
        className={
          source === "panther"
            ? "mx-auto flex w-full max-w-3xl flex-col gap-4 px-2 pt-3 pb-10 @sm/sessions:px-3 @2xl/sessions:px-6"
            : "flex min-h-0 flex-1 flex-col"
        }
      >
        <div
          className={
            source === "panther"
              ? "flex items-center justify-between gap-2"
              : "mx-auto flex w-full max-w-[1120px] items-center justify-between gap-2 px-3 pt-2 @2xl/sessions:px-6"
          }
        >
          <SessionBackLink filters={filters} />
          <RefreshButton onClick={query.reload} />
        </div>
        <TitlecatQueryView state={query} reason={SIGN_IN_REASON}>
          {(data) => {
            const { session, checkpoint, viewer, messages, nextCursor } = data;
            const transcript = session.source !== "panther";
            const canTake = canAcceptHandover(session, viewer);
            const owner =
              session.source === "thread" ? session.author || session.owner : session.owner;
            const history =
              !transcript && nextCursor === null && messages.at(-1)?.text === checkpoint
                ? messages.slice(0, -1)
                : messages;
            return (
              <>
                <div
                  className={cn(
                    "scrollbar-gutter-both",
                    transcript
                      ? "mx-auto flex max-h-[45%] w-full max-w-[1120px] shrink-0 flex-col gap-2.5 overflow-auto border-b px-2 pt-2 pb-3 @sm/sessions:px-3 @2xl/sessions:px-6 @3xl/sessions:flex-row @3xl/sessions:items-center @3xl/sessions:justify-between"
                      : "flex flex-col gap-3",
                  )}
                >
                  <header className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex items-center gap-2.5">
                      <SessionAvatar name={sessionName(owner)} mine={session.mine} />
                      <div className="flex min-w-0 flex-col gap-1">
                        <h2
                          className="text-lg font-semibold leading-snug tracking-tight wrap-anywhere select-text"
                          dir="auto"
                        >
                          {sessionTitle(session)}
                        </h2>
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
                          <SessionPerson
                            email={owner}
                            name={
                              transcript
                                ? session.mine
                                  ? "You"
                                  : sessionName(owner)
                                : session.mine
                                  ? "Owned by you"
                                  : "Owned by " + sessionName(owner)
                            }
                          />
                          {session.source === "thread" ? (
                            <span>Shared with TitleCat</span>
                          ) : session.source === "archive" ? (
                            <span>{sourceName(session)} archive</span>
                          ) : null}
                          {session.source !== "archive" || session.indexing ? (
                            <SessionStatus session={session} />
                          ) : null}
                          <SessionTime value={session.updatedAt} />
                        </div>
                      </div>
                    </div>
                    {!transcript ? (
                      <p className="text-xs leading-relaxed text-muted-foreground wrap-anywhere">
                        {session.owner !== session.author && (
                          <>
                            Shared by <SessionPerson email={session.author} />.{" "}
                          </>
                        )}
                        {session.detached || session.owner !== session.author
                          ? "Only checkpoint notes are shared. Updates are manual."
                          : "The team sees checkpoint notes and live status. The conversation is separate."}
                      </p>
                    ) : null}
                    {session.source === "thread" && session.omitted > 0 ? (
                      <p className="text-muted-foreground text-xs">
                        {session.omitted.toLocaleString()} older{" "}
                        {session.omitted === 1 ? "message" : "messages"} omitted
                      </p>
                    ) : null}
                    {session.source === "archive" && session.indexing ? (
                      <p className="text-muted-foreground text-xs">
                        Indexing is in progress. More messages may appear when you refresh.
                      </p>
                    ) : null}
                  </header>
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    {canTake ? (
                      <Button size="sm" onClick={() => setDialog({ kind: "accept" })}>
                        <ArrowRightLeftIcon /> Review handover
                      </Button>
                    ) : null}
                    {!transcript && session.mine ? (
                      <Button size="sm" onClick={() => setDialog({ kind: "edit" })}>
                        <NotebookPenIcon />{" "}
                        {session.offeredTo ? "Manage handover" : "Update or hand over"}
                      </Button>
                    ) : null}
                    {!transcript ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setDialog({ kind: "questions" })}
                      >
                        <MessageCircleQuestionMarkIcon />
                        {session.mine ? "Private questions" : "Ask owner"}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant={transcript ? "default" : "outline"}
                      onClick={() => setDialog({ kind: "draft" })}
                    >
                      <SquarePenIcon /> {transcript ? "Continue in new thread" : "Prepare draft"}
                    </Button>
                    {session.source === "thread" && <CopyTeamLink id={session.id} />}
                    <FollowButton session={session} onChanged={query.reload} />
                    {session.source === "thread" &&
                    session.mine &&
                    session.environmentId &&
                    session.threadId ? (
                      <OriginalThreadActions
                        environmentId={session.environmentId}
                        threadId={session.threadId}
                        onPrivate={backToSessions}
                      />
                    ) : null}
                    {!transcript && session.canRevoke ? (
                      <StopSharing session={session} onRevoked={backToSessions} />
                    ) : null}
                  </div>
                </div>
                {!transcript && session.offeredTo ? (
                  <p className="flex items-start gap-2 text-sm text-info-foreground wrap-anywhere">
                    <ArrowRightLeftIcon className="mt-0.5 size-4 shrink-0" />
                    <span>
                      {canTake ? (
                        "Offered to you. Review the checkpoint before accepting."
                      ) : (
                        <>
                          Offered to <SessionPerson email={session.offeredTo} />.{" "}
                          {session.mine ? (
                            "You keep ownership"
                          ) : (
                            <>
                              <SessionPerson email={session.owner} /> keeps ownership
                            </>
                          )}{" "}
                          until they accept.
                        </>
                      )}
                    </span>
                  </p>
                ) : null}
                {!transcript && checkpoint ? (
                  <section className="flex flex-col gap-2.5 border-t pt-4 pb-2">
                    <h3 className="font-semibold text-sm">Latest checkpoint</h3>
                    <p
                      className="select-text whitespace-pre-wrap text-sm leading-relaxed wrap-anywhere"
                      dir="auto"
                    >
                      {checkpoint}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      About {estimateFreshTokens(session, checkpoint).toLocaleString()} fresh input
                      tokens in a new draft.
                    </p>
                  </section>
                ) : null}
                {transcript ? (
                  <TeamThreadTimeline data={data} onChanged={changed} />
                ) : history.length || pages.page > 1 ? (
                  <section className="flex min-w-0 flex-col gap-3">
                    <h3 className="border-b pb-2 font-semibold text-sm">Earlier checkpoints</h3>
                    {history.length ? (
                      <ol className="divide-y">
                        {history.map((message) => (
                          <SessionEntry key={message.id} session={session} message={message} />
                        ))}
                      </ol>
                    ) : (
                      <p className="py-4 text-muted-foreground text-sm">
                        You’ve reached the latest checkpoint.
                      </p>
                    )}
                    <SessionPager pages={pages} next={nextCursor} label="Checkpoint pages" />
                  </section>
                ) : null}
                {dialog?.kind === "edit" && session.mine && !transcript ? (
                  <Dialog
                    open
                    onOpenChange={(open) => {
                      if (!open && !saving) close();
                    }}
                  >
                    <DialogPopup showCloseButton={!saving}>
                      <DialogHeader>
                        <DialogTitle>Update or hand over</DialogTitle>
                        <DialogDescription>{sessionTitle(session)}</DialogDescription>
                      </DialogHeader>
                      <DialogPanel>
                        <CheckpointEditor
                          threadRef={null}
                          session={session}
                          checkpoint={checkpoint}
                          viewer={viewer}
                          onCancel={close}
                          onSaved={changed}
                          onBusyChange={setSaving}
                        />
                      </DialogPanel>
                    </DialogPopup>
                  </Dialog>
                ) : null}
                {dialog?.kind === "accept" && canTake ? (
                  <ReviewHandover data={data} onCancel={close} onAnswered={changed} />
                ) : null}
                {dialog?.kind === "questions" && !transcript ? (
                  <TeamSessionQuestions
                    data={data}
                    questionId={questionId}
                    onClose={close}
                    onStale={changed}
                  />
                ) : null}
                {dialog?.kind === "draft" && transcript ? (
                  <TranscriptContinuation
                    data={data}
                    cursor={cursor}
                    onClose={close}
                    onUnavailable={changed}
                  />
                ) : dialog?.kind === "draft" ? (
                  <SessionDraft
                    data={data}
                    cursor={cursor}
                    onClose={close}
                    onUnavailable={changed}
                  />
                ) : null}
              </>
            );
          }}
        </TitlecatQueryView>
      </div>
    </div>
  );
}

function OriginalThreadActions({
  environmentId,
  threadId,
  onPrivate,
}: {
  readonly environmentId: string;
  readonly threadId: string;
  readonly onPrivate: () => void;
}) {
  const navigate = useNavigate();
  const ref = sessionRef({ environmentId, threadId });
  const local = useQuietThreadShell(ref);
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      {local && !local.deletedAt && !local.archivedAt ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            revealPantherThread(ref);
            void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
          }}
        >
          <ExternalLinkIcon /> Open original
        </Button>
      ) : null}
      <Button size="sm" variant="ghost" onClick={() => setConfirm(true)}>
        <LockIcon /> Make private
      </Button>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Make this thread private?</AlertDialogTitle>
            <AlertDialogDescription>
              This hides the whole thread from your teammates, including future messages. Copies
              already saved in other drafts or threads will remain.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              onClick={() => {
                makeItemSessionPrivate(ref);
                onPrivate();
              }}
            >
              Make private
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

function SessionEntry({
  session,
  message,
}: {
  readonly session: TeamSession;
  readonly message: SessionMessage;
}) {
  const [expanded, setExpanded] = useState(false);
  const long = message.text.length > 2_400;
  const author = message.author ?? session.author;
  return (
    <li className="flex flex-col gap-2 py-4 first:pt-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
        <span className="font-medium text-foreground wrap-anywhere">
          <SessionPerson email={author} />
        </span>
        <SessionTime value={message.timestamp} />
        {message.truncated ? <span>Source truncated</span> : null}
      </div>
      <p
        className="select-text whitespace-pre-wrap text-sm leading-relaxed wrap-anywhere"
        dir="auto"
      >
        {long && !expanded
          ? `${message.text.slice(0, 2_400)}…`
          : message.text || "Message unavailable."}
      </p>
      {long ? (
        <div>
          <Button
            size="sm"
            aria-expanded={expanded}
            variant="ghost"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Show less" : "Show full text"}
          </Button>
        </div>
      ) : null}
    </li>
  );
}

function FollowButton({
  session,
  onChanged,
}: {
  readonly session: TeamSession;
  readonly onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      aria-pressed={session.following}
      aria-label={session.following ? "Unfollow this session" : "Save this session in Following"}
      onClick={() => {
        setBusy(true);
        void followTeamSession(session)
          .then(onChanged, () => {
            toastManager.add({ type: "error", title: "Couldn’t update Following" });
          })
          .finally(() => setBusy(false));
      }}
    >
      {session.following ? <BookmarkCheckIcon /> : <BookmarkIcon />}
      {session.following ? "Unfollow" : "Follow"}
    </Button>
  );
}

function ReviewHandover({
  data,
  onAnswered,
  onCancel,
}: {
  readonly data: ReadSessionResult;
  readonly onAnswered: () => void;
  readonly onCancel: () => void;
}) {
  const { session, viewer, checkpoint } = data;
  const { destination, openDraft } = useSessionDraftOpener();
  const heading = useRef<HTMLParagraphElement>(null);
  const [response, setResponse] = useState<"accept" | "draft" | "decline" | null>(null);
  const busy = response !== null;
  const [error, setError] = useState<string | null>(null);
  const answer = (choice: "accept" | "draft" | "decline") => {
    if (busy) return;
    setResponse(choice);
    setError(null);
    const request =
      choice === "decline" ? declineHandover(session, viewer) : acceptHandover(session, viewer);
    void request.then(
      async (result) => {
        if (!session.detached) refreshPantherSessionCapture();
        reloadSharedTitlecatQueries(HANDOVERS_KEY, QUESTIONS_KEY);
        if (choice === "draft" && "session" in result) {
          const opened =
            result.checkpoint === checkpoint &&
            result.session.title === session.title &&
            (await openDraft(result.session, result.checkpoint).catch(() => false));
          if (!opened) {
            toastManager.add({
              type: "warning",
              title: "Handover accepted without a draft",
              description:
                "You own this session. Review the checkpoint and choose Prepare draft to try again.",
            });
          }
        } else {
          toastManager.add({
            type: "success",
            title: choice === "accept" ? "You now own this session" : "Handover declined",
          });
        }
        onAnswered();
      },
      (failure: unknown) => {
        const code = titlecatErrorCode(failure);
        if (code === "conflict" || code === "unavailable") {
          reloadSharedTitlecatQueries(HANDOVERS_KEY, QUESTIONS_KEY);
          toastManager.add({
            type: "warning",
            title: "The handover changed",
            description: "Review the latest checkpoint before deciding.",
          });
          onAnswered();
          return;
        }
        setError(sessionActionError(failure));
        setResponse(null);
      },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <DialogPopup showCloseButton={!busy} initialFocus={heading}>
        <DialogHeader>
          <DialogTitle>Review handover</DialogTitle>
          <DialogDescription>
            <SessionPerson email={session.owner} /> offered you this handover. Accepting transfers
            the checkpoints to you and clears private questions and replies.
            {!session.detached ? " Live updates will stop." : ""} Declining clears the offer.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <p ref={heading} tabIndex={-1} className="text-sm font-medium wrap-anywhere outline-none">
            {sessionTitle(session)}
          </p>
          <p
            className="border-s-2 border-border ps-3 select-text whitespace-pre-wrap text-sm leading-relaxed wrap-anywhere"
            dir="auto"
          >
            {checkpoint}
          </p>
          <p className="text-sm text-warning-foreground">
            Check pending actions before retrying. Accepting won’t stop work already in progress.
          </p>
          {checkpoint ? (
            <p className="text-xs text-muted-foreground">
              {destination
                ? sessionDraftDescription(destination)
                : "You can accept without a draft, or choose where new threads should open."}{" "}
              Sending the checkpoint costs about{" "}
              {estimateFreshTokens({ ...session, owner: viewer }, checkpoint).toLocaleString()}{" "}
              fresh input tokens. The sender’s prompt cache stays with them.
            </p>
          ) : null}
          {!destination && !busy && <TitlecatProjectRow mode="setup" />}
          {error ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {error}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button disabled={busy} variant="ghost" onClick={() => answer("decline")}>
            {response === "decline" ? "Declining…" : "Decline"}
          </Button>
          <Button disabled={busy || !checkpoint} variant="outline" onClick={() => answer("accept")}>
            {response === "accept" ? "Accepting…" : "Accept only"}
          </Button>
          <Button disabled={busy || !checkpoint || !destination} onClick={() => answer("draft")}>
            {response === "draft" ? "Opening…" : "Accept and open draft"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
