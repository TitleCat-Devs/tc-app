import { type HistoryLocation, useRouter } from "@tanstack/react-router";
import { SendIcon, Trash2Icon, XIcon } from "lucide-react";
import {
  type Ref,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { useComposerDraftStore } from "../../composerDraftStore";
import { requestConfirmDialog } from "../../confirmDialog";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { resolveThreadRouteTarget } from "../../threadRoutes";
import { errorMessage } from "../errorMessage";
import { parseHrefParts, usePantherPanelHost } from "../panel/pantherRouter";
import { parsePantherHref } from "../panel/pantherSurface";
import { useWorkspaceCloseGuard } from "../panel/workspaceClose";
import { isStandaloneWorkspace } from "../panel/workspaceNavigation";
import { titlecatErrorCode, titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { ComposerRecipients } from "./ComposerRecipients";
import type { SavedDraft } from "./gmailApi";
import { writingText } from "./mailBody";
import { MailBodyEditor } from "./MailBodyEditor";
import { ComposerAttachment, ComposerField, ComposerIconButton } from "./MailComposerFields";
import { MailHelpWrite } from "./MailHelpWrite";
import { DraftPreview } from "./MailMessageView";
import { sameMailLocation } from "./mailModel";
import { refreshDrafts } from "./mailSync";
import { formatAddress } from "./mime";
import {
  type ComposeRequest,
  createPersonalDraft,
  type DraftConflict,
  isDraftConflict,
  type PersonalFields,
} from "./personalDraft";
import { recipientError } from "./recipients";

const AUTOSAVE_MS = 2500;
const REPLY_HINT = "Write a reply or attach a file before sending.";

function revealInlineReply(editor: HTMLElement | null) {
  if (editor?.contains(document.activeElement)) editor.scrollIntoView({ block: "nearest" });
}

function emptyReply(fields: PersonalFields, quote: string | undefined) {
  if (!quote || fields.attachments.some((file) => !file.contentId)) return false;
  const body = writingText(fields, quote).trim();
  return !body || body === quote.trim();
}

type Status =
  | "idle"
  | "dirty"
  | "saving"
  | "saved"
  | "closing"
  | "copying"
  | "discarding"
  | "sending"
  | "locked"
  | "failed"
  | "conflict"
  | "checking";

const statusLabels: Partial<Record<Status, string>> = {
  dirty: "Saving…",
  saving: "Saving…",
  closing: "Saving…",
  copying: "Saving a copy…",
  saved: "Draft saved",
  discarding: "Discarding…",
  sending: "Sending…",
  checking: "Checking Gmail…",
};

export interface MailComposerHandle {
  readonly close: (next?: () => void) => Promise<boolean>;
  readonly discard: () => void;
  readonly refresh: () => void;
}

export function confirmDraftDiscard() {
  return requestConfirmDialog(
    "Discard this draft and its attachments? The rest of the conversation will stay in Gmail.",
    { variant: "destructive", initialFocus: "cancel" },
  );
}

export function MailComposer({
  request: original,
  editorRef,
  inDialog,
  onClose,
  onSaved,
  onSent,
}: {
  readonly request: ComposeRequest;
  readonly editorRef?: Ref<MailComposerHandle>;
  readonly inDialog?: boolean;
  readonly onClose: (reason?: "navigate") => void;
  readonly onSaved: (draft: SavedDraft) => void;
  readonly onSent: () => void;
}) {
  const [session] = useState(() => createPersonalDraft(original));
  const [request, setRequest] = useState(original);
  const [fields, setFields] = useState(session.initial);
  const [status, setStatus] = useState<Status>(request.draftMessageId ? "saved" : "idle");
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<DraftConflict | null>(null);
  const host = usePantherPanelHost();
  const router = useRouter();
  const active = host?.active !== false;
  const environment = host?.environmentId ?? host?.threadRef?.environmentId;
  const latest = useRef(fields);
  const mounted = useRef(true);
  const sendButton = useRef<HTMLButtonElement>(null);
  const locked = useRef(false);
  const released = useRef(false);
  const refreshing = useRef(false);
  const writing = useRef<{ fields: PersonalFields; result: Promise<SavedDraft> } | null>(null);
  const autosaveTimer = useRef<number | undefined>(undefined);

  const cancelTimer = () => {
    window.clearTimeout(autosaveTimer.current);
    autosaveTimer.current = undefined;
  };

  const refreshList = () => {
    if (original.myEmail && session.current()) void refreshDrafts();
  };

  const persist = (snapshot: PersonalFields, copy = false) => {
    cancelTimer();
    if (writing.current?.fields === snapshot) return writing.current.result;
    const save = copy ? session.saveCopy(snapshot) : session.save(snapshot);
    const result = save.then((draft) => {
      if (mounted.current && session.current()) onSaved(draft);
      else refreshList();
      return draft;
    });
    writing.current = { fields: snapshot, result };
    const release = () => {
      if (writing.current?.result === result) writing.current = null;
    };
    void result.then(release, release);
    return result;
  };

  const saveFailed = (cause: unknown) => {
    if (isDraftConflict(cause)) {
      cancelTimer();
      locked.current = true;
      setConflict(cause);
      setStatus("conflict");
    } else {
      locked.current = false;
      setStatus("failed");
    }
    setError(errorMessage(cause));
  };

  const save = (copy = false) => {
    if ((locked.current && !copy) || !session.current()) return;
    const snapshot = latest.current;
    if (copy) {
      setConflict(null);
      setError(null);
    }
    if (mounted.current) setStatus(copy ? "copying" : "saving");
    void persist(snapshot, copy).then(
      () => {
        if (!mounted.current || !session.current() || latest.current !== snapshot) return;
        if (copy) locked.current = false;
        if (!locked.current) {
          setStatus("saved");
          setError(null);
        }
      },
      (cause: unknown) => {
        if (!session.current() || (locked.current && !copy) || latest.current !== snapshot) return;
        if (!mounted.current) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Gmail couldn’t save the latest draft edits",
              description: errorMessage(cause),
            }),
          );
          return;
        }
        saveFailed(cause);
      },
    );
  };

  const edit = (change: Partial<PersonalFields>) => {
    if (locked.current || !session.current()) return;
    latest.current = { ...latest.current, ...change };
    setFields(latest.current);
    setStatus("dirty");
    setError(null);
    cancelTimer();
    autosaveTimer.current = window.setTimeout(() => save(), AUTOSAVE_MS);
  };

  const adopt = (remote: NonNullable<DraftConflict["remote"]>) => {
    cancelTimer();
    latest.current = session.adopt(remote);
    setRequest(remote.request);
    setFields(latest.current);
    setConflict(null);
    setError(null);
    setStatus("saved");
    locked.current = false;
    session.retainAttachments();
    onSaved(remote.draft);
  };

  const replaceLocalVersion = async (remote: NonNullable<DraftConflict["remote"]>) => {
    const snapshot = latest.current;
    if (!session.isClean(snapshot)) {
      const replace = await requestConfirmDialog(
        "Replace your local changes and attachments with the Gmail version? Save a new draft instead to keep both versions.",
        { variant: "destructive", initialFocus: "cancel" },
      );
      if (!replace) return;
    }
    if (mounted.current && session.current() && latest.current === snapshot) adopt(remote);
  };

  const checkGmail = async () => {
    if (
      document.hidden ||
      !session.current() ||
      locked.current ||
      writing.current ||
      refreshing.current
    )
      return;
    refreshing.current = true;
    const result = await session.refresh().then(
      (loaded) => ({ loaded }),
      (failure: unknown) => ({ failure }),
    );
    refreshing.current = false;
    if (!mounted.current || !session.current() || locked.current || writing.current) return;
    if ("loaded" in result) {
      if (result.loaded && session.isClean(latest.current)) adopt(result.loaded);
      return;
    }
    const { failure } = result;
    // A failed poll isn't evidence of deletion. A save still checks its revision on the server.
    if (isDraftConflict(failure)) {
      if (failure.remote && session.isClean(latest.current)) adopt(failure.remote);
      else saveFailed(failure);
    } else if (request.review?.message.content.pendingBodies.length) {
      setError("Couldn’t load the whole draft. Try again or open it in Gmail.");
    }
  };
  const checkOnFocus = useEffectEvent(checkGmail);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- check the Gmail revision while this editor is visible and on return from another app
  useEffect(() => {
    if (!active) return;
    session.retainAttachments();
    const refresh = () => void checkOnFocus();
    refresh();
    const interval = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active, session]);

  const flushOnUnmount = useEffectEvent(() => {
    if (autosaveTimer.current === undefined) return;
    cancelTimer();
    if (session.current()) save();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- flushes pending edits only to the same connected Gmail account
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      flushOnUnmount();
    };
  }, []);

  const send = async () => {
    if (locked.current || !session.current()) return;
    const snapshot = latest.current;
    if (emptyReply(snapshot, request.replyQuote)) return setError(REPLY_HINT);
    const problem = recipientError(snapshot);
    if (problem) return setError(problem);
    locked.current = true;
    setStatus("sending");
    setError(null);
    let submitted = false;
    try {
      const draft = await persist(snapshot);
      if (!session.current() || !mounted.current) return;
      await session.send(draft, snapshot, () => {
        submitted = mounted.current;
        return submitted;
      });
    } catch (cause) {
      if (!session.current() || !mounted.current) return;
      if (!submitted || isDraftConflict(cause)) {
        saveFailed(cause);
      } else if (
        titlecatErrorStatus(cause) !== 400 &&
        titlecatErrorCode(cause) !== "send_not_started"
      ) {
        setStatus("locked");
        setError("Delivery wasn’t confirmed. Check Sent and Drafts before trying again.");
      } else {
        locked.current = false;
        setStatus("saved");
        setError(errorMessage(cause));
      }
      return;
    }
    if (!session.current() || !mounted.current || !submitted) return;
    refreshList();
    toastManager.add(stackedThreadToast({ type: "success", title: "Message sent" }));
    released.current = true;
    onSent();
  };

  const discard = async () => {
    if (locked.current || !session.current()) return;
    const snapshot = latest.current;
    const confirmed = await confirmDraftDiscard();
    if (
      !confirmed ||
      !mounted.current ||
      !session.current() ||
      locked.current ||
      latest.current !== snapshot
    )
      return;
    cancelTimer();
    locked.current = true;
    setStatus("discarding");
    setError(null);
    try {
      await session.discard();
    } catch (cause) {
      if (!mounted.current || !session.current()) return;
      if (isDraftConflict(cause) || !session.isClean(snapshot)) saveFailed(cause);
      else {
        locked.current = false;
        setStatus("saved");
        setError(errorMessage(cause));
      }
      return;
    }
    refreshList();
    if (mounted.current && session.current()) {
      toastManager.add(stackedThreadToast({ type: "success", title: "Draft discarded" }));
      released.current = true;
      onClose();
    }
  };

  const prepareClose = useStableCallback(async () => {
    if (released.current) return true;
    if (!mounted.current || !session.current()) return false;
    if (status === "locked") return true;
    if (status === "conflict" || status === "failed") {
      const abandon =
        session.isClean(latest.current) ||
        (await requestConfirmDialog(
          "Close without saving your local changes? The Gmail version will be left alone.",
          { variant: "destructive", initialFocus: "cancel" },
        ));
      if (!abandon || !mounted.current || !session.current()) return false;
      cancelTimer();
      refreshList();
      return true;
    }
    if (locked.current) return false;
    if (
      (status === "idle" || status === "saved") &&
      autosaveTimer.current === undefined &&
      !writing.current
    ) {
      if (status === "saved") refreshList();
      return true;
    }
    locked.current = true;
    setStatus("closing");
    try {
      await persist(latest.current);
    } catch (cause) {
      if (mounted.current && session.current()) saveFailed(cause);
      return false;
    }
    if (!mounted.current || !session.current()) return false;
    locked.current = false;
    setStatus("saved");
    refreshList();
    return true;
  });

  const close = async (next: () => void = onClose) => {
    if (!(await prepareClose())) return false;
    released.current = true;
    next();
    return true;
  };

  const checkWorkspaceExit = useStableCallback((destination?: string) => {
    if (!destination) return prepareClose();
    if (released.current || !host || destination === host.href) return true;
    const current = parseHrefParts(host.href);
    const next = parseHrefParts(destination);
    if (
      current.pathname === next.pathname &&
      (host.section !== "mail" ||
        sameMailLocation(current.searchParams, Object.fromEntries(next.searchParams)))
    )
      return true;
    return close(() => onClose("navigate"));
  });

  useWorkspaceCloseGuard(host, checkWorkspaceExit);

  const blockNavigation = useStableCallback(async (next: HistoryLocation) => {
    if (released.current) return false;
    if (host) {
      const { matchedRoutes, routeParams } = router.getMatchedRoutes(next.pathname);
      const target = resolveThreadRouteTarget(routeParams);
      const nextEnvironment = isStandaloneWorkspace(next.pathname)
        ? (next.state.pantherEnvironmentId ?? readPrimaryEnvironmentId())
        : target?.kind === "server"
          ? target.threadRef.environmentId
          : target &&
            useComposerDraftStore.getState().getDraftSession(target.draftId)?.environmentId;
      if (
        matchedRoutes.some((route) => route.id === "/_chat") &&
        (!nextEnvironment || nextEnvironment === environment)
      ) {
        if (parsePantherHref(next.pathname)?.section !== host.section) return false;
        return !(await checkWorkspaceExit(next.href));
      }
    }
    return !(await close(() => onClose("navigate")));
  });
  const needsSave = useStableCallback(
    () =>
      !released.current &&
      (!session.isClean(latest.current) || !!writing.current || locked.current),
  );
  // The workspace owner is in history state. Changing environments remounts every tab.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- protect both Mail and CRM drafts during navigation and browser reload
  useLayoutEffect(
    () =>
      router.history.block({
        blockerFn: ({ nextLocation }) => blockNavigation(nextLocation),
        enableBeforeUnload: needsSave,
      }),
    [router, blockNavigation, needsSave],
  );

  useImperativeHandle(editorRef, () => ({ close, discard, refresh: checkGmail }));

  const pending =
    status === "closing" ||
    status === "sending" ||
    status === "discarding" ||
    status === "checking" ||
    status === "copying";
  const busy = pending || status === "locked" || status === "conflict";
  const needsReply = emptyReply(fields, request.replyQuote);
  const review = request.review;
  const loadingBody = !!review?.message.content.pendingBodies.length;
  const sendButtonControl = (editing = false) => (
    <SharedTooltipTrigger
      label={needsReply ? REPLY_HINT : "Send with ⌘ Enter or Ctrl Enter"}
      render={
        <Button
          ref={sendButton}
          disabled={busy || editing || needsReply}
          onClick={() => void send()}
        />
      }
    >
      <SendIcon />
      Send
    </SharedTooltipTrigger>
  );
  const focusSubject =
    request.seed.to.length > 0 &&
    !request.seed.subject &&
    !request.seed.text &&
    !request.draftMessageId;
  const files = fields.attachments.filter((file) => !file.contentId);
  const remote = conflict?.remote;
  const discardButton = (
    <ComposerIconButton
      label="Discard draft"
      variant="ghost-destructive"
      disabled={busy}
      onClick={() => void discard()}
    >
      <Trash2Icon />
    </ComposerIconButton>
  );

  return (
    <section
      ref={request.placement === "inline" && !inDialog ? revealInlineReply : undefined}
      aria-label={request.title}
      className={cn(
        "flex min-w-0 scroll-my-3 flex-col rounded-xl border bg-card text-card-foreground focus-within:border-ring/50",
        request.placement === "standalone" && "min-h-0 flex-1",
      )}
      onKeyDown={(event) => {
        if (event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          if (!event.repeat && !event.nativeEvent.isComposing) sendButton.current?.click();
        }
        if (event.key === "Escape" && !inDialog) {
          event.preventDefault();
          void close();
        }
      }}
    >
      <header className="flex min-h-11 items-center gap-2 border-b ps-4 pe-2 text-muted-foreground text-xs">
        <span className="min-w-0 flex-1 truncate font-medium text-card-foreground text-sm">
          {fields.from
            ? `From ${fields.from}`
            : request.placement === "standalone"
              ? "Autosaves to Gmail"
              : request.title}
        </span>
        <span aria-live="polite">{statusLabels[status]}</span>
        <ComposerIconButton label="Close" disabled={pending} onClick={() => void close()}>
          <XIcon />
        </ComposerIconButton>
      </header>
      {conflict ? (
        <div className="space-y-2 border-b bg-muted/40 px-4 py-3 text-sm">
          <p role="alert">{conflict.message}</p>
          {remote ? (
            <details className="text-xs">
              <summary className="cursor-pointer">Review Gmail version</summary>
              <div className="mt-2 max-h-52 space-y-1 overflow-y-auto wrap-anywhere">
                {remote.request.seed.from && <p>From {remote.request.seed.from}</p>}
                {(["to", "cc", "bcc"] as const).map((field) => {
                  const value = remote.request.seed[field]?.map(formatAddress).join(", ");
                  return value ? (
                    <p key={field}>
                      <span className="capitalize">{field}</span> {value}
                    </p>
                  ) : null;
                })}
                <p className="font-medium">{remote.request.seed.subject}</p>
                <p className="whitespace-pre-wrap">{remote.request.seed.text}</p>
                {remote.request.attachments.map((file) => (
                  <p key={file.key}>{file.filename}</p>
                ))}
              </div>
            </details>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {!review && (
              <Button size="sm" disabled={pending} onClick={() => save(true)}>
                Save as new draft
              </Button>
            )}
            {remote && (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => void replaceLocalVersion(remote)}
              >
                Use Gmail version
              </Button>
            )}
            {conflict.reason === "unavailable" && (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={async () => {
                  setStatus("checking");
                  const result = await session.retryRead();
                  if (mounted.current && session.current()) saveFailed(result);
                }}
              >
                Check again
              </Button>
            )}
          </div>
        </div>
      ) : null}
      {review ? (
        <>
          <div className="min-h-0 space-y-3 overflow-y-auto p-4 text-sm">
            <div className="space-y-1 border-b pb-3 wrap-anywhere">
              <p>To {fields.to}</p>
              {fields.cc && <p>Cc {fields.cc}</p>}
              {fields.bcc && <p>Bcc {fields.bcc}</p>}
              <p className="font-medium">{fields.subject}</p>
            </div>
            {loadingBody ? (
              !error && <p aria-busy="true">Loading draft…</p>
            ) : (
              <DraftPreview
                key={review.message.id}
                message={review.message}
                myEmail={request.myEmail ?? ""}
              />
            )}
            {error && !conflict && <p role="alert">{error}</p>}
          </div>
          <footer className="flex min-h-14 flex-wrap items-center gap-2 border-t px-3 py-2 @lg/reader:px-4">
            {!loadingBody && sendButtonControl()}
            {loadingBody && error && !conflict && (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  void checkGmail();
                }}
              >
                Try again
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              render={<a href={review.url} target="_blank" rel="noreferrer noopener" />}
            >
              {loadingBody ? "Open in Gmail" : "Edit in Gmail"}
            </Button>
            <div className="flex-1" />
            {discardButton}
          </footer>
        </>
      ) : (
        <>
          <div className="px-3 @lg/reader:px-4">
            <ComposerRecipients
              key={request.key}
              fields={fields}
              readOnly={busy}
              autoFocus={!request.helpWrite && request.seed.to.length === 0}
              onChange={edit}
              myEmail={request.myEmail}
            />
            <ComposerField
              label="Subject"
              value={fields.subject}
              autoFocus={!request.helpWrite && focusSubject}
              readOnly={busy}
              onChange={(value) => edit({ subject: value })}
            />
          </div>
          <MailHelpWrite
            key={`write:${request.key}`}
            fields={fields}
            readOnly={busy}
            onChange={edit}
            request={request}
          />
          <MailBodyEditor
            key={request.key}
            fields={fields}
            readOnly={busy}
            autoFocus={!request.helpWrite && request.seed.to.length > 0 && !focusSubject}
            onChange={edit}
            onError={setError}
            placement={request.placement}
            quote={request.replyQuote}
            readAttachment={session.readAttachment}
          >
            {(tools, editing) => (
              <>
                {files.length ? (
                  <ul
                    className="divide-y divide-border px-3 pb-2 @lg/reader:px-4"
                    aria-label="Attachments"
                  >
                    {files.map((attachment) => (
                      <ComposerAttachment
                        key={attachment.key}
                        name={attachment.filename}
                        size={attachment.size}
                        disabled={busy}
                        onRemove={() =>
                          edit({
                            attachments: latest.current.attachments.filter(
                              (entry) => entry.key !== attachment.key,
                            ),
                          })
                        }
                      />
                    ))}
                  </ul>
                ) : null}
                {error && !conflict && (
                  <p
                    role="alert"
                    className="px-3 pb-2 text-destructive-foreground text-xs wrap-anywhere"
                  >
                    {error}
                  </p>
                )}
                <footer className="flex min-h-14 flex-wrap items-center gap-1.5 border-t px-3 py-2 @lg/reader:px-4">
                  {sendButtonControl(editing)}
                  {tools}
                  {status === "failed" && (
                    <Button size="sm" variant="ghost" onClick={() => save()}>
                      Retry save
                    </Button>
                  )}
                  <div className="flex-1" />
                  {discardButton}
                </footer>
              </>
            )}
          </MailBodyEditor>
        </>
      )}
    </section>
  );
}
