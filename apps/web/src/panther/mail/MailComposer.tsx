import { PaperclipIcon, QuoteIcon, SendIcon, XIcon } from "lucide-react";
import { type Ref, useEffect, useEffectEvent, useImperativeHandle, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Textarea } from "../../components/ui/textarea";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { requestConfirmDialog } from "../../confirmDialog";
import { cn, randomUUID } from "../../lib/utils";
import { errorMessage } from "../errorMessage";
import { titlecatErrorCode, titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { AgentReply } from "./AgentReply";
import type { ComposeSeed } from "./compose";
import { type GmailDraft, sendDraft } from "./gmailApi";
import { ComposerAttachment, ComposerField, ComposerIconButton } from "./MailComposerFields";
import { formatAddress, parseAddressList } from "./mime";
import {
  type ComposeRequest,
  createPersonalDraft,
  MAX_ATTACHMENT_BYTES,
  type PersonalFields,
} from "./personalDraft";

const AUTOSAVE_MS = 2500;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function revealInlineReply(editor: HTMLElement | null) {
  if (editor?.contains(document.activeElement)) editor.scrollIntoView({ block: "nearest" });
}

function addressText(addresses: ComposeSeed["to"] | undefined) {
  return (addresses ?? []).map(formatAddress).join(", ");
}

const REPLY_HINT = "Write a reply or attach a file before sending.";

function emptyReply({ text, attachments }: PersonalFields, quote: string | undefined) {
  if (!quote || attachments.length) return false;
  const body = text.trim();
  return !body || body === quote.trim();
}

type Status =
  | "idle"
  | "dirty"
  | "saving"
  | "saved"
  | "closing"
  | "sending"
  | "locked"
  | "failed"
  | "conflict";

export function MailComposer({
  request,
  closeRef,
  onClose,
  onSaved,
  onSent,
}: {
  readonly request: ComposeRequest;
  readonly closeRef?: Ref<() => void>;
  readonly onClose: () => void;
  readonly onSaved: (draft: GmailDraft) => void;
  readonly onSent: () => void;
}) {
  const [session] = useState(() => createPersonalDraft(request));
  const [fields, setFields] = useState<PersonalFields>(() => ({
    to: addressText(request.seed.to),
    cc: addressText(request.seed.cc),
    bcc: addressText(request.seed.bcc),
    subject: request.seed.subject,
    text: request.seed.text,
    attachments: request.attachments,
  }));
  const { to, cc, bcc, subject, text, attachments } = fields;
  const [showCopies, setShowCopies] = useState(() => !!(cc || bcc));
  const [status, setStatus] = useState<Status>(request.draftMessageId ? "saved" : "idle");
  const [manualSave, setManualSave] = useState(false);
  const [removedQuote, setRemovedQuote] = useState(false);
  const firstFocus = useRef(true);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(fields);
  const insertedReply = useRef<(() => void) | null>(null);
  const mounted = useRef(true);
  const locked = useRef(false);
  const writing = useRef<{ fields: PersonalFields; result: Promise<GmailDraft> } | null>(null);
  const autosaveTimer = useRef<number | undefined>(undefined);
  const fileInput = useRef<HTMLInputElement>(null);

  const cancelTimer = () => {
    window.clearTimeout(autosaveTimer.current);
    autosaveTimer.current = undefined;
  };

  const persist = (snapshot: PersonalFields) => {
    cancelTimer();
    if (writing.current?.fields === snapshot) return writing.current.result;
    const markSaved = insertedReply.current;
    const result = session.save(snapshot).then((draft) => {
      markSaved?.();
      if (insertedReply.current === markSaved) insertedReply.current = null;
      if (mounted.current && session.current()) onSaved(draft);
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
    locked.current = session.isBlocked();
    setStatus(locked.current ? "conflict" : "failed");
    setError(errorMessage(cause));
  };

  const save = () => {
    if (locked.current || !session.current()) return;
    const snapshot = latest.current;
    if (mounted.current) setStatus("saving");
    void persist(snapshot).then(
      () => {
        if (
          mounted.current &&
          session.current() &&
          !locked.current &&
          latest.current === snapshot
        ) {
          setStatus("saved");
          setError(null);
        }
      },
      (cause: unknown) => {
        if (!session.current() || locked.current || latest.current !== snapshot) return;
        if (!mounted.current) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Gmail couldn’t save the latest draft edits",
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
    if (!manualSave) autosaveTimer.current = window.setTimeout(save, AUTOSAVE_MS);
  };

  const insertSuggestion = (body: string, markSaved: () => void) => {
    if (locked.current || !session.current() || latest.current.text !== request.seed.text) return;
    cancelTimer();
    insertedReply.current = markSaved;
    latest.current = { ...latest.current, text: body + request.seed.text };
    setFields(latest.current);
    setManualSave(true);
    setStatus("dirty");
    setError(null);
  };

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
    const recipients = [snapshot.to, snapshot.cc, snapshot.bcc].flatMap((value) =>
      parseAddressList(value),
    );
    const invalid = recipients.filter((address) => !EMAIL.test(address.email));
    if (recipients.length === 0) return setError("Add at least one recipient.");
    if (invalid.length > 0) {
      return setError(
        `Check ${invalid.map((address) => address.email || address.name).join(", ")}.`,
      );
    }
    locked.current = true;
    setStatus("sending");
    setError(null);
    let submitted = false;
    try {
      const draft = await persist(snapshot);
      if (!session.current() || !mounted.current) return;
      if (!draft.message?.id || !draft.message.threadId) {
        setStatus("locked");
        setError("Gmail couldn’t verify the saved draft. Reopen it from Drafts.");
        return;
      }
      submitted = true;
      const { to, cc, bcc } = snapshot;
      await sendDraft(draft.id, draft.message, { to, cc, bcc }, session.signal);
    } catch (cause) {
      if (!session.current() || !mounted.current) return;
      if (!submitted) {
        saveFailed(cause);
      } else if (titlecatErrorStatus(cause) !== 400) {
        setStatus("locked");
        setError("Delivery wasn’t confirmed. Check Sent and Drafts before trying again.");
      } else if (titlecatErrorCode(cause) === "draft_changed") {
        setStatus("locked");
        setError("This draft changed in Gmail. Reopen it from Drafts and review before sending.");
      } else {
        locked.current = false;
        setStatus("saved");
        setError(errorMessage(cause));
      }
      return;
    }
    if (!session.current() || !mounted.current) return;
    toastManager.add(stackedThreadToast({ type: "success", title: "Message sent" }));
    onSent();
  };

  const addFiles = (files: FileList | null) => {
    if (!files?.length) return;
    const added = Array.from(files, (file) => ({
      key: randomUUID(),
      filename: file.name,
      mimeType: file.type || "application/octet-stream",
      size: file.size,
      file,
    }));
    const next = [...latest.current.attachments, ...added];
    if (next.reduce((sum, item) => sum + item.size, 0) > MAX_ATTACHMENT_BYTES) {
      setError("Attachments must total 12 MB or less.");
      return;
    }
    edit({ attachments: next });
  };

  const close = async () => {
    if (status === "locked" || request.openInGmail) return onClose();
    if (status === "failed" || status === "conflict") {
      const discard = await requestConfirmDialog(
        "Gmail couldn’t save your latest edits. Close without saving them?",
        { variant: "destructive" },
      );
      if (discard && mounted.current && session.current()) onClose();
      return;
    }
    if (locked.current || !session.current()) return;
    if (manualSave && status === "dirty") {
      const discard = await requestConfirmDialog(
        "Close without saving your reply? Choose Save draft to keep it in Gmail.",
        { variant: "destructive" },
      );
      if (discard && mounted.current && session.current()) onClose();
      return;
    }
    if (status !== "dirty" && status !== "saving" && autosaveTimer.current === undefined)
      return onClose();
    locked.current = true;
    setStatus("closing");
    try {
      await persist(latest.current);
    } catch (cause) {
      if (!mounted.current || !session.current()) return;
      saveFailed(cause);
      return;
    }
    if (mounted.current && session.current()) onClose();
  };

  // A containing dialog must wait for the same save as the editor's Close button.
  useImperativeHandle(closeRef, () => close);

  if (request.openInGmail) {
    return (
      <section
        aria-label={request.title}
        className="flex flex-col items-start gap-3 rounded-xl border bg-card p-4 text-sm"
      >
        <p>Open this draft in Gmail to keep its embedded images or large message body intact.</p>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            render={<a href={request.openInGmail} target="_blank" rel="noreferrer noopener" />}
          >
            Open in Gmail
          </Button>
          <Button size="sm" variant="outline" onClick={onClose}>
            Close
          </Button>
        </div>
      </section>
    );
  }
  const busy =
    status === "sending" || status === "closing" || status === "locked" || status === "conflict";
  const quote = request.replyQuote;
  const needsReply = emptyReply(fields, quote);
  const hasQuote = !!quote && text.endsWith(quote);
  const focusSubject =
    request.seed.to.length > 0 &&
    !request.seed.subject &&
    !request.seed.text &&
    !request.draftMessageId;
  const statusLabel =
    status === "saving" || status === "closing"
      ? "Saving…"
      : status === "saved"
        ? "Draft saved"
        : status === "sending"
          ? "Sending…"
          : manualSave && status === "dirty"
            ? "Not saved · Save manually"
            : "";

  return (
    <section
      ref={request.placement === "inline" && !closeRef ? revealInlineReply : undefined}
      aria-label={request.title}
      className={cn(
        "flex min-w-0 scroll-my-3 flex-col rounded-xl border bg-card text-card-foreground focus-within:border-ring/50",
        request.placement === "standalone" && "min-h-0 flex-1",
      )}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          if (!event.repeat && !event.nativeEvent.isComposing) void send();
        }
        if (event.key === "Escape" && !closeRef) {
          event.preventDefault();
          void close();
        }
      }}
    >
      <header className="flex min-h-11 items-center gap-2 border-b ps-4 pe-2 text-muted-foreground text-xs">
        <span className="min-w-0 flex-1 truncate font-medium text-card-foreground text-sm">
          {request.placement === "standalone" ? "Autosaves to Gmail" : request.title}
        </span>
        <span aria-live="polite">{statusLabel}</span>
        <ComposerIconButton
          label="Close"
          disabled={status === "sending" || status === "closing"}
          onClick={() => void close()}
        >
          <XIcon />
        </ComposerIconButton>
      </header>
      <div className="px-3 @lg/reader:px-4">
        <ComposerField
          label="To"
          value={to}
          autoFocus={request.seed.to.length === 0}
          readOnly={busy}
          onChange={(value) => edit({ to: value })}
        >
          {showCopies ? null : (
            <Button
              size="compact"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => setShowCopies(true)}
            >
              Cc Bcc
            </Button>
          )}
        </ComposerField>
        {showCopies ? (
          <>
            <ComposerField
              label="Cc"
              value={cc}
              readOnly={busy}
              onChange={(value) => edit({ cc: value })}
            />
            <ComposerField
              label="Bcc"
              value={bcc}
              readOnly={busy}
              onChange={(value) => edit({ bcc: value })}
            />
          </>
        ) : null}
        <ComposerField
          label="Subject"
          value={subject}
          autoFocus={focusSubject}
          readOnly={busy}
          onChange={(value) => edit({ subject: value })}
        />
      </div>
      {request.replySource &&
        !request.draftMessageId &&
        status === "idle" &&
        text === request.seed.text && (
          <AgentReply source={request.replySource} onInsert={insertSuggestion} />
        )}
      <div
        className={cn(
          "flex min-h-0 flex-col px-0.5 py-2 text-sm leading-6 @lg/reader:px-1.5",
          request.placement === "standalone" && "flex-1",
        )}
      >
        <Textarea
          unstyled
          rows={request.placement === "standalone" ? 14 : 8}
          value={text}
          autoFocus={request.seed.to.length > 0 && !focusSubject}
          aria-label="Message"
          placeholder="Write a message…"
          readOnly={busy}
          onChange={(event) => edit({ text: event.target.value })}
          onFocus={(event) => {
            if (firstFocus.current && text === request.seed.text && text.startsWith("\n")) {
              event.currentTarget.setSelectionRange(0, 0);
            }
            firstFocus.current = false;
          }}
        />
      </div>
      {attachments.length > 0 ? (
        <ul className="divide-y divide-border px-3 pb-2 @lg/reader:px-4" aria-label="Attachments">
          {attachments.map((attachment) => (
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
      {error ? (
        <p role="alert" className="px-3 pb-2 text-destructive-foreground text-xs wrap-anywhere">
          {error}
        </p>
      ) : null}
      <footer className="flex min-h-14 flex-wrap items-center gap-1.5 border-t px-3 py-2 @lg/reader:px-4">
        <SharedTooltipTrigger
          label={needsReply ? REPLY_HINT : "Send with ⌘ Enter or Ctrl Enter"}
          render={<Button disabled={busy || needsReply} onClick={() => void send()} />}
        >
          <SendIcon />
          Send
        </SharedTooltipTrigger>
        <ComposerIconButton
          label="Attach files"
          hint="Attach files (12 MB total)"
          variant="ghost"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          <PaperclipIcon />
        </ComposerIconButton>
        {quote && (removedQuote || hasQuote) ? (
          <ComposerIconButton
            label={hasQuote ? "Remove quoted message" : "Restore quoted message"}
            variant={hasQuote ? "ghost" : "ghost-muted"}
            disabled={busy}
            onClick={() => {
              edit({ text: hasQuote ? text.slice(0, -quote.length) : text + quote });
              setRemovedQuote(hasQuote);
            }}
          >
            <QuoteIcon />
          </ComposerIconButton>
        ) : null}
        <input
          ref={fileInput}
          type="file"
          disabled={busy}
          multiple
          hidden
          onChange={(event) => {
            addFiles(event.currentTarget.files);
            event.currentTarget.value = "";
          }}
        />
        <div className="flex-1" />
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || status === "saving"}
          onClick={() => void save()}
        >
          Save draft
        </Button>
      </footer>
    </section>
  );
}
