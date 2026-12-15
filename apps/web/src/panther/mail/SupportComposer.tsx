import { useBlocker } from "@tanstack/react-router";
import { PaperclipIcon, Trash2Icon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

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
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Textarea } from "../../components/ui/textarea";
import { randomUUID } from "../../lib/utils";
import { errorMessage } from "../errorMessage";
import { IconAction } from "../ui/IconAction";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { useWorkspaceCloseGuard } from "../panel/workspaceClose";
import { titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { ComposerRecipients } from "./ComposerRecipients";
import { MailHelpWrite } from "./MailHelpWrite";
import { ComposerAttachment, ComposerField } from "./MailComposerFields";
import { SharedMailError } from "./MailStates";
import { recipientError } from "./recipients";
import { supportRecipients, type SupportReply } from "./sharedMail";
import {
  checkSupportDelivery,
  discardSupportDraft,
  fetchSupportDraft,
  saveSupportDraft,
  sendSupportDraft,
  type SupportDraft,
  type SupportSave,
} from "./sharedMailApi";
import {
  attachmentError,
  draftFields,
  EMPTY_SUPPORT_DRAFT,
  reviewError,
  sameDraft,
  supportAttempt,
  supportDelivery,
  supportSave,
} from "./supportDraft";
import { SupportPreview, SupportReview } from "./SupportReview";

interface ComposerProps {
  readonly sender: string;
  readonly reply: SupportReply | null;
  readonly onClose: (result: "closed" | "sent" | "saved" | "discarded" | "refresh") => void;
}

interface EditorProps extends ComposerProps {
  readonly failure: string | null;
  readonly onRejected: (id: string, message: string) => void;
}

export function SupportComposer({
  draftId,
  ...props
}: ComposerProps & { readonly draftId: string | null }) {
  // A refused send can release a pending draft and change its revision. Only a fresh,
  // authorized response can reopen it for edits or another review.
  const [rejected, setRejected] = useState<{
    id: string;
    message: string;
    generation: number;
  } | null>(null);
  const id = rejected?.id ?? draftId;
  const editor: EditorProps = {
    ...props,
    failure: rejected?.message ?? null,
    onRejected: (id, message) =>
      setRejected((last) => ({ id, message, generation: (last?.generation ?? 0) + 1 })),
    onClose: (result) => props.onClose(rejected && result === "closed" ? "refresh" : result),
  };
  return id ? (
    <LoadDraft key={rejected?.generation ?? 0} id={id} {...editor} />
  ) : (
    <SupportEditor initial={null} {...editor} />
  );
}

function LoadDraft({ id, ...props }: EditorProps & { readonly id: string }) {
  const draft = useTitlecatQuery(`support-draft:${id}`, (signal) => fetchSupportDraft(id, signal));
  if (draft.status === "ready") return <SupportEditor initial={draft.data} {...props} />;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose("closed");
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Support draft</DialogTitle>
          {props.failure ? <DialogDescription>{props.failure}</DialogDescription> : null}
        </DialogHeader>
        <DialogPanel>
          {draft.status === "error" ? (
            <SharedMailError message={draft.message} onRetry={draft.reload} />
          ) : (
            <p role="status" className="text-muted-foreground text-sm">
              Opening draft…
            </p>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function SupportEditor({
  initial,
  sender,
  reply,
  failure,
  onRejected,
  onClose: closeEditor,
}: EditorProps & { readonly initial: SupportDraft | null }) {
  const initialFields = initial
    ? draftFields(initial)
    : reply
      ? supportRecipients(sender, reply)
      : EMPTY_SUPPORT_DRAFT;
  const [saved, setSaved] = useState(initial);
  const [fields, setFields] = useState(initialFields);
  const [files, setFiles] = useState<readonly { id: string; file: File }[]>([]);
  const [retained, setRetained] = useState(initial?.attachments);
  const [mode, setMode] = useState<"edit" | "review" | "discard" | "close">("edit");
  const [pending, setPending] = useState(initial ? supportAttempt(initial) : null);
  const [retry, setRetry] = useState<SupportSave | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(failure);
  const fileInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const released = useRef(false);
  const dirty =
    !sameDraft(fields, saved ?? initialFields) ||
    files.length > 0 ||
    retained?.length !== saved?.attachments?.length;
  const locked = busy || !!retry;
  // Older servers omit attachment IDs and would drop the body of a bodyText edit.
  const legacy = !!saved && !saved.attachments;
  const readOnly = !!pending || saved?.editable === false || legacy;
  const host = usePantherPanelHost();
  const [epoch] = useState(titlecatSessionEpoch);
  const current = () => !released.current && epoch === titlecatSessionEpoch();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a late delivery or save must never dismiss another editor
  useLayoutEffect(() => {
    released.current = false;
    return () => {
      released.current = true;
    };
  }, []);
  const warnOnExit = dirty || locked;
  const canLeave = () => {
    if (!current() || !warnOnExit) return true;
    if (!busy) setMode("close");
    return false;
  };
  useWorkspaceCloseGuard(
    host,
    (destination) => (destination !== undefined && destination === host?.href) || canLeave(),
  );

  // Browser Back can bypass the dialog's own close request.
  useBlocker({
    shouldBlockFn: () => !canLeave(),
    enableBeforeUnload: () => current() && warnOnExit,
  });
  const onClose: ComposerProps["onClose"] = (result) => {
    if (!current()) return;
    released.current = true;
    closeEditor(result);
  };

  const dismiss = () => {
    if (busy) return;
    if (mode === "discard" || mode === "close") setMode("edit");
    else if (dirty) setMode("close");
    else onClose(pending ? "refresh" : saved !== initial ? "saved" : "closed");
  };

  const persist = async (review: boolean) => {
    if (!current() || busy || readOnly) return;
    const problem = review ? reviewError(fields) : recipientError(fields, { allowEmpty: true });
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    if (saved && !dirty) {
      if (review) setMode("review");
      else onClose(saved !== initial ? "saved" : "closed");
      return;
    }
    setBusy(true);
    let request = retry;
    try {
      request =
        request ??
        (await supportSave(
          fields,
          saved,
          reply,
          files.map(({ file }) => file),
          randomUUID(),
          retained,
        ));
      if (!current()) return;
      const draft = await saveSupportDraft(saved?.id ?? request.requestId, request);
      if (!current()) return;
      setRetry(null);
      setSaved(draft);
      setFields(draftFields(draft));
      setRetained(draft.attachments);
      setFiles([]);
      setPending(supportAttempt(draft));
      if (!draft.editable || draft.pending_attempt || !draft.attachments) setMode("edit");
      else if (!review) onClose("saved");
      else setMode("review");
    } catch (cause) {
      if (!current()) return;
      const status = titlecatErrorStatus(cause);
      if (request && (status === null || status === 408 || status >= 500)) {
        // If a PUT reached the server, replay exactly that request so uploads can't be duplicated.
        setRetry(request);
        setError("The save wasn’t confirmed. Retry to check the same draft.");
      } else {
        setRetry(null);
        setError(
          status === 409
            ? "This draft changed. Copy any edits you want to keep, then reopen it."
            : errorMessage(cause),
        );
      }
      setMode("edit");
    }
    setBusy(false);
  };

  const discard = async () => {
    if (!current() || busy || !saved || readOnly || retry) return;
    setBusy(true);
    await discardSupportDraft(saved.id, Number(saved.revision)).then(
      () => onClose("discarded"),
      (cause: unknown) => {
        if (!current()) return;
        setError(errorMessage(cause));
        setMode("edit");
        setBusy(false);
      },
    );
  };

  const deliver = async (check: boolean, reviewedIds: readonly string[] | null) => {
    if (!current() || !saved || submitting.current || busy) return;
    if (!check && (mode !== "review" || readOnly || dirty || retry)) return;
    const attempt = check ? pending : { attemptId: randomUUID(), version: Number(saved.revision) };
    if (!attempt) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    const result = await (
      check
        ? checkSupportDelivery(saved.id, attempt)
        : sendSupportDraft(saved.id, attempt, reviewedIds)
    ).then(
      (receipt) => supportDelivery(receipt, attempt),
      () => supportDelivery(null, attempt),
    );
    if (!current()) return;
    if (result.state === "sent") {
      onClose("sent");
      return;
    }
    if (result.state === "rejected") {
      onRejected(
        saved.id,
        result.changed
          ? "The conversation changed. Review all messages before sending again."
          : result.message,
      );
      return;
    }
    setMode("edit");
    setPending(result.attempt);
    setError(result.message);
    submitting.current = false;
    setBusy(false);
  };

  const addFiles = (selected: FileList | null) => {
    if (!selected?.length) return;
    const next = [...files, ...Array.from(selected, (file) => ({ id: randomUUID(), file }))];
    const problem = attachmentError(
      next.map(({ file }) => file),
      retained,
      saved?.files.length,
    );
    if (!problem) setFiles(next);
    setError(problem);
  };
  const title = pending
    ? "Check Support delivery"
    : mode === "review"
      ? "Review before sending"
      : mode === "discard"
        ? "Discard this Support draft?"
        : mode === "close"
          ? "Save your changes?"
          : saved?.reply_to || reply
            ? "Reply from Support"
            : "Write as Support";

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
    >
      <DialogPopup className="sm:max-w-2xl" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {!(saved && (readOnly || mode === "review")) && (
            <DialogDescription>
              From <span className="wrap-anywhere">{sender}</span>
            </DialogDescription>
          )}
          {error ? (
            <p role="alert" className="text-destructive-foreground text-sm wrap-anywhere">
              {error}
            </p>
          ) : null}
        </DialogHeader>
        {readOnly && saved ? (
          <>
            <DialogPanel>
              <p className="text-muted-foreground text-sm">
                {pending
                  ? "Checking delivery won’t send the message again."
                  : legacy
                    ? "This server can only display Support drafts. Reopen this draft after the server update to edit or send it."
                    : "This draft is no longer editable. Check Sent for delivery."}
              </p>
              <SupportPreview draft={saved} sender={sender} />
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={dismiss}>
                Close
              </Button>
              {pending ? (
                <Button disabled={busy} onClick={() => void deliver(true, null)}>
                  {busy ? "Checking…" : "Check delivery"}
                </Button>
              ) : null}
            </DialogFooter>
          </>
        ) : mode === "review" && saved ? (
          <SupportReview
            sender={sender}
            draft={saved}
            busy={busy}
            onEdit={() => setMode("edit")}
            onSend={(reviewedIds) => void deliver(false, reviewedIds)}
          />
        ) : mode === "discard" || mode === "close" ? (
          <>
            <DialogPanel>
              <p className="text-sm">
                {mode === "discard"
                  ? "This removes the saved draft and its attachments from your Support drafts."
                  : saved
                    ? "Closing without saving keeps the previous version."
                    : "Closing without saving loses this message."}
              </p>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => setMode("edit")}>
                Keep editing
              </Button>
              {mode === "discard" ? (
                <Button
                  variant="destructive"
                  disabled={busy}
                  data-agent-confirm="Discards this Support draft and its attachments"
                  onClick={() => void discard()}
                >
                  Discard draft
                </Button>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    data-agent-confirm="Closes the draft without saving your changes"
                    onClick={() => onClose("refresh")}
                  >
                    Close without saving
                  </Button>
                  <Button disabled={busy} onClick={() => void persist(false)}>
                    {retry ? "Retry save" : "Save and close"}
                  </Button>
                </>
              )}
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogPanel>
              <div className="border-t">
                <ComposerRecipients
                  myEmail={sender}
                  support={{ reply }}
                  fields={fields}
                  readOnly={locked}
                  autoFocus={!reply?.helpWrite && !fields.to}
                  onChange={(change) => {
                    setFields((current) => ({ ...current, ...change }));
                    setError(null);
                  }}
                />
                <ComposerField
                  label="Subject"
                  autoComplete="off"
                  value={fields.subject}
                  disabled={locked}
                  maxLength={998}
                  onChange={(subject) => {
                    setFields((current) => ({ ...current, subject }));
                    setError(null);
                  }}
                />
              </div>
              <MailHelpWrite
                support
                fields={{ text: fields.body }}
                request={reply}
                readOnly={locked}
                onChange={({ text }) => {
                  setFields((current) => ({ ...current, body: text }));
                  setError(null);
                }}
              />
              <div className="-mx-2.5 rounded-lg text-sm leading-6 focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/40">
                <Textarea
                  unstyled
                  aria-label="Message"
                  spellCheck
                  value={fields.body}
                  maxLength={100000}
                  placeholder="Write a message…"
                  disabled={locked}
                  rows={7}
                  onChange={(event) => {
                    setFields({ ...fields, body: event.target.value });
                    setError(null);
                  }}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault();
                      void persist(true);
                    }
                  }}
                />
              </div>
              <ul className="divide-y divide-border empty:hidden" aria-label="Attachments">
                {retained?.map((file) => (
                  <ComposerAttachment
                    key={file.id}
                    name={file.name}
                    size={file.size}
                    disabled={locked}
                    onRemove={() => setRetained(retained.filter((item) => item.id !== file.id))}
                  />
                )) ??
                  (saved?.files.length ? (
                    <li className="truncate text-sm">{saved.files.join(", ")}</li>
                  ) : null)}
                {files.map(({ file, id }) => (
                  <ComposerAttachment
                    key={id}
                    name={file.name}
                    size={file.size}
                    disabled={locked}
                    onRemove={() => setFiles(files.filter((item) => item.id !== id))}
                  />
                ))}
              </ul>
              <input
                type="file"
                aria-label="Choose attachments"
                hidden
                multiple
                ref={fileInput}
                onChange={(event) => {
                  addFiles(event.target.files);
                  event.target.value = "";
                }}
              />
            </DialogPanel>
            <DialogFooter>
              <div className="flex items-center gap-2 sm:flex-1">
                <div className="me-auto flex items-center gap-1 pointer-coarse:gap-2 sm:pointer-coarse:gap-3">
                  <IconAction
                    label="Attach files"
                    disabled={locked}
                    onClick={() => fileInput.current?.click()}
                  >
                    <PaperclipIcon />
                  </IconAction>
                  {saved ? (
                    <IconAction
                      label="Discard draft"
                      destructive
                      disabled={locked}
                      onClick={() => setMode("discard")}
                    >
                      <Trash2Icon />
                    </IconAction>
                  ) : null}
                </div>
                <Button
                  variant="outline"
                  disabled={busy || (!dirty && !saved)}
                  onClick={() => void persist(false)}
                >
                  {retry ? "Retry save" : saved && !dirty ? "Close" : "Save and close"}
                </Button>
              </div>
              <SharedTooltipTrigger
                label="Save this draft and review it before sending. In the message, press ⌘ Enter or Ctrl Enter."
                render={<Button disabled={locked} onClick={() => void persist(true)} />}
              >
                {busy ? "Saving…" : "Review and send"}
              </SharedTooltipTrigger>
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
