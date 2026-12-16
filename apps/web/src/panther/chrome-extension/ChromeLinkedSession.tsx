import { useEffect, useEffectEvent, useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { SessionStatus, sessionName } from "../team-sessions/SessionParts";
import {
  readTeamSession,
  sessionSource,
  type ReadSessionResult,
  type SessionCursor,
} from "../team-sessions/teamSessionsApi";
import { subscribeChromeTitlecatSession } from "./chromeTitlecatAccount";

export function ChromeLinkedSession({
  id,
  onClose,
}: {
  readonly id: string;
  readonly onClose: () => void;
}) {
  const thread = sessionSource(id) === "thread";
  const [request, setRequest] = useState<{ readonly cursor: SessionCursor }>(() => ({
    cursor: thread ? { endingAt: "latest" } : 0,
  }));
  const [result, setResult] = useState<ReadSessionResult>();
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const close = useEffectEvent(onClose);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- read the selected publication and cancel on navigation or sign-out
  useEffect(() => {
    const controller = new AbortController();
    const unsubscribe = subscribeChromeTitlecatSession(close);
    void readTeamSession(id, request.cursor, controller.signal).then(
      (page) => {
        if (controller.signal.aborted) return;
        setResult((previous) => ({
          ...page,
          messages: !previous
            ? page.messages
            : thread
              ? [...page.messages, ...previous.messages]
              : [...previous.messages, ...page.messages],
        }));
        setFailed(false);
        setLoading(false);
      },
      () => {
        if (controller.signal.aborted) return;
        setFailed(true);
        setLoading(false);
      },
    );
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [id, request, thread]);

  const next = result?.nextCursor;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{result?.session.title ?? "Linked session"}</DialogTitle>
          <DialogDescription>
            {result ? (
              <span className="flex items-center gap-2">
                {sessionName(result.session.author)}
                <SessionStatus session={result.session} />
              </span>
            ) : (
              "Shared in Panther"
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {loading && !result ? <p role="status">Loading session…</p> : null}
          {failed ? (
            <div className="space-y-2">
              <p>This session couldn’t be loaded. It may have been made private.</p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setFailed(false);
                  setLoading(true);
                  setRequest(({ cursor }) => ({ cursor }));
                }}
              >
                Retry
              </Button>
            </div>
          ) : null}
          {result?.checkpoint ? (
            <p className="whitespace-pre-wrap wrap-anywhere text-sm">{result.checkpoint}</p>
          ) : null}
          {result?.messages.length ? (
            <ol className="grid gap-3">
              {result.messages.map((message) => (
                <li key={message.id} className="rounded-md border p-3">
                  <p className="mb-1 text-xs text-muted-foreground">
                    {message.role === "assistant"
                      ? "Assistant"
                      : sessionName(message.author ?? result.session.author)}
                  </p>
                  <p className="whitespace-pre-wrap wrap-anywhere text-sm">{message.text}</p>
                </li>
              ))}
            </ol>
          ) : result && !result.checkpoint ? (
            <p className="text-sm text-muted-foreground">No messages have been shared yet.</p>
          ) : null}
          {typeof next === "number" ? (
            <Button
              className="mt-3"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => {
                setLoading(true);
                setRequest({ cursor: thread ? { endingAt: next } : next });
              }}
            >
              {thread ? "Earlier messages" : "Next messages"}
            </Button>
          ) : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
