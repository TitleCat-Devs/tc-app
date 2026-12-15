import { MailCheckIcon, MailXIcon, ReplyIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import { PageControls, useCursorPage } from "../ui/PageControls";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { randomUUID } from "../../lib/utils";
import { RefreshButton, TitlecatQueryView } from "../PantherPage";
import { QUESTIONS_KEY } from "../home/workApi";
import { titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { IconAction } from "../ui/IconAction";
import { reloadSharedTitlecatQueries } from "../useTitlecatQuery";
import { SessionPerson, SessionTime } from "./SessionParts";
import { sessionTitle } from "./teamSessions";
import {
  askSessionOwner,
  MAX_ANSWER,
  MAX_QUESTION,
  readTeamQuestions,
  respondToTeamQuestion,
  sensitiveCheckpoint,
  sessionActionError,
  type QuestionResponse,
  type ReadSessionResult,
  type TeamQuestion,
} from "./teamSessionsApi";
import { useSessionQuery } from "./useSessionQuery";

export function TeamSessionQuestions({
  data,
  questionId,
  onClose,
  onStale,
}: {
  readonly data: ReadSessionResult;
  readonly questionId: string | null;
  readonly onClose: () => void;
  readonly onStale: () => void;
}) {
  const { session, checkpoint, viewer } = data;
  const pages = useCursorPage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const query = useSessionQuery(
    JSON.stringify([session.id, questionId, pages.cursor]),
    (signal) => readTeamQuestions(session, viewer, questionId, pages.cursor, signal),
    "once",
  );

  const send = (request: Promise<unknown>, asking = false) => {
    setBusy(true);
    setError(null);
    void request.then(
      () => {
        reloadSharedTitlecatQueries(QUESTIONS_KEY);
        query.reload();
        setBusy(false);
      },
      (failure: unknown) => {
        setBusy(false);
        const code = titlecatErrorCode(failure);
        if (code === "conflict" || code === "unavailable") {
          reloadSharedTitlecatQueries(QUESTIONS_KEY);
          if (asking || code === "unavailable") {
            toastManager.add({
              type: "warning",
              title: "The session or question changed",
              description: "Check the latest checkpoint and questions before trying again.",
            });
            onStale();
            return;
          }
          setError("The question changed. Review its latest status before trying again.");
          query.reload();
          return;
        }
        setError(sessionActionError(failure));
      },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {questionId ? "Private question" : session.mine ? "Private questions" : "Ask owner"}
          </DialogTitle>
          <DialogDescription>
            Only the asker and owner can read these messages. No agent runs. Panther deletes them
            when ownership changes or sharing stops.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <details className="text-sm leading-relaxed wrap-anywhere">
            <summary className="cursor-pointer font-medium">
              {sessionTitle(session)} · Current checkpoint
            </summary>
            <p className="pt-2 text-xs text-muted-foreground">
              <SessionPerson email={session.owner} /> · Session version {session.version}
            </p>
            <p dir="auto" className="pt-1 whitespace-pre-wrap select-text">
              {checkpoint}
            </p>
          </details>
          {error ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {error}
            </p>
          ) : null}
          <TitlecatQueryView state={query}>
            {({ questions, nextCursor }) => {
              const allowAsk =
                !questionId &&
                !session.mine &&
                pages.page === 1 &&
                !questions.some((item) => item.status === "open");
              return (
                <>
                  {allowAsk ? (
                    <PrivateNote
                      recipient={session.owner}
                      busy={busy}
                      mode="ask"
                      onSubmit={(question, requestId) =>
                        send(
                          askSessionOwner(session, viewer, { question, requestId, reviewed: true }),
                          true,
                        )
                      }
                    />
                  ) : null}
                  {questions.length === 0 && !allowAsk ? (
                    <p className="text-sm text-muted-foreground">
                      {questionId
                        ? "This question is no longer available."
                        : "No questions here yet."}
                    </p>
                  ) : null}
                  {questions.map((item) => (
                    <QuestionEntry
                      key={item.id + ":" + item.version}
                      item={item}
                      incoming={item.owner === viewer}
                      focused={!!questionId}
                      busy={busy}
                      version={session.version}
                      onRefresh={query.reload}
                      onRespond={(action) => send(respondToTeamQuestion(item, viewer, action))}
                    />
                  ))}
                  {!busy ? (
                    <PageControls {...pages.controls("Private questions", nextCursor)} />
                  ) : null}
                </>
              );
            }}
          </TitlecatQueryView>
          {query.status === "error" ? (
            <Button size="sm" variant="outline" onClick={query.reload}>
              Retry
            </Button>
          ) : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

const statuses = {
  open: "Awaiting reply",
  answered: "Answered",
  declined: "Declined",
  cancelled: "Cancelled",
};

function QuestionEntry({
  item,
  incoming,
  focused,
  busy,
  version,
  onRefresh,
  onRespond,
}: {
  readonly item: TeamQuestion;
  readonly incoming: boolean;
  readonly focused: boolean;
  readonly busy: boolean;
  readonly version: number;
  readonly onRefresh: () => void;
  readonly onRespond: (action: QuestionResponse) => void;
}) {
  const [reply, setReply] = useState(focused);
  return (
    <article className="flex flex-col gap-2 border-t pt-4 text-sm leading-relaxed wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">
          {incoming ? <SessionPerson email={item.asker} /> : "You"}
        </span>
        <SessionTime value={item.createdAt} />
        <Badge variant={item.unread ? "info" : "secondary"}>{statuses[item.status]}</Badge>
      </div>
      {version !== item.sessionVersion ? (
        <p className="text-xs text-muted-foreground">
          Asked on session version {item.sessionVersion}. The current version is {version}.
        </p>
      ) : null}
      <p dir="auto" className="whitespace-pre-wrap select-text">
        {item.question}
      </p>
      {item.status === "answered" ? (
        <div className="flex flex-col gap-1 border-l-2 pl-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
              {incoming ? "You" : <SessionPerson email={item.owner} />}
            </span>
            <SessionTime value={item.updatedAt} />
          </div>
          <p dir="auto" className="whitespace-pre-wrap select-text">
            {item.answer}
          </p>
        </div>
      ) : null}
      {item.status === "open" && incoming && reply ? (
        <PrivateNote
          mode="reply"
          recipient={item.asker}
          busy={busy}
          onDecline={() => onRespond({ action: "decline" })}
          onSubmit={(answer) => onRespond({ action: "reply", reviewed: true, answer })}
        />
      ) : item.status === "open" || item.unread ? (
        <div className="flex flex-wrap items-center gap-1">
          {item.status === "open" && incoming ? (
            <>
              <IconAction label="Reply" disabled={busy} onClick={() => setReply(true)}>
                <ReplyIcon />
              </IconAction>
              <IconAction
                label="Decline"
                tooltip="Decline question"
                destructive
                disabled={busy}
                onClick={() => onRespond({ action: "decline" })}
              >
                <MailXIcon />
              </IconAction>
            </>
          ) : item.status === "open" ? (
            <>
              <IconAction
                label="Cancel question"
                destructive
                disabled={busy}
                onClick={() => onRespond({ action: "cancel" })}
              >
                <XIcon />
              </IconAction>
              {!busy ? <RefreshButton onClick={onRefresh} /> : null}
            </>
          ) : item.unread && !incoming ? (
            <IconAction
              label="Mark as read"
              disabled={busy}
              onClick={() => onRespond({ action: "acknowledge" })}
            >
              <MailCheckIcon />
            </IconAction>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function PrivateNote({
  recipient,
  busy,
  mode,
  onSubmit,
  onDecline,
}: {
  readonly recipient: string;
  readonly busy: boolean;
  readonly mode: "ask" | "reply";
  readonly onSubmit: (text: string, requestId: string) => void;
  readonly onDecline?: () => void;
}) {
  const [text, setText] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [requestId] = useState(randomUUID);
  const id = useId();
  const consent = useId();
  const limit = mode === "ask" ? MAX_QUESTION : MAX_ANSWER;
  const sensitive = sensitiveCheckpoint("", text);
  const ready = reviewed && !busy && !sensitive && text.length <= limit && !!text.trim();
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onSubmit(text, requestId);
      }}
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={id} className="text-sm font-medium">
            {mode === "ask" ? "Question" : "Reply"}
          </label>
          <span className="text-xs text-muted-foreground tabular-nums">
            {text.length} / {limit.toLocaleString()}
          </span>
        </div>
        <Textarea
          id={id}
          value={text}
          placeholder={
            mode === "ask"
              ? "What do you need to know before continuing?"
              : "Answer the question or share where to check."
          }
          autoComplete="off"
          disabled={busy}
          maxLength={limit}
          rows={3}
          onChange={(event) => {
            setReviewed(false);
            setText(event.currentTarget.value);
          }}
        />
      </div>
      {sensitive ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          Remove private material and possible credentials before sending.
        </p>
      ) : null}
      <div className="flex items-start gap-2">
        <Checkbox
          id={consent}
          checked={reviewed}
          onCheckedChange={setReviewed}
          disabled={busy || sensitive || !text.trim()}
        />
        <label htmlFor={consent} className="text-sm leading-snug wrap-anywhere">
          I reviewed this {mode === "ask" ? "question" : "reply"} for {recipient}.
        </label>
      </div>
      <div className="flex items-center justify-between gap-2">
        <div>
          {onDecline && !text.trim() ? (
            <Button type="button" variant="ghost-muted" disabled={busy} onClick={onDecline}>
              Decline
            </Button>
          ) : null}
        </div>
        <Button type="submit" disabled={!ready}>
          {mode === "ask" ? "Send question" : "Send reply"}
        </Button>
      </div>
    </form>
  );
}
