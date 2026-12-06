import { PaperclipIcon, SendIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { cn, randomUUID } from "../../lib/utils";
import { buildMimeMessage, type ComposeSeed, encodeRawMessage } from "./compose";
import {
  createDraft,
  type GmailDraft,
  getAttachment,
  listDraftIdsByMessage,
  sendDraft,
  updateDraft,
} from "./gmailApi";
import { formatSize } from "./mailModel";
import { base64UrlToBytes, formatAddress, parseAddressList } from "./mime";
import { errorMessage } from "./MailStates";

export interface ComposeAttachment {
  readonly key: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
  readonly bytes?: Uint8Array;
  /** An attachment still in Gmail (forwarded or already in a saved draft). */
  readonly source?: {
    readonly messageId: string;
    readonly attachmentId?: string;
    readonly data?: string;
  };
}

export interface ComposeRequest {
  readonly key: string;
  readonly title: string;
  readonly placement: "inline" | "standalone";
  readonly seed: ComposeSeed;
  readonly attachments: readonly ComposeAttachment[];
  readonly draftId?: string;
  /** The saved draft's message, whose draft ID is looked up on first save. */
  readonly draftMessageId?: string;
}

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const AUTOSAVE_MS = 2500;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function addressText(addresses: ComposeSeed["to"] | undefined) {
  return (addresses ?? []).map(formatAddress).join(", ");
}

function invalidAddresses(value: string) {
  return parseAddressList(value).filter((address) => !EMAIL.test(address.email));
}

export function MailComposer({
  request,
  onClose,
  onSaved,
  onSent,
}: {
  readonly request: ComposeRequest;
  readonly onClose: () => void;
  readonly onSaved: (draft: GmailDraft) => void;
  readonly onSent: () => void;
}) {
  const [to, setTo] = useState(() => addressText(request.seed.to));
  const [cc, setCc] = useState(() => addressText(request.seed.cc));
  const [bcc, setBcc] = useState(() => addressText(request.seed.bcc));
  const [showCopies, setShowCopies] = useState(
    () => request.seed.cc.length > 0 || (request.seed.bcc?.length ?? 0) > 0,
  );
  const [subject, setSubject] = useState(request.seed.subject);
  const [text, setText] = useState(request.seed.text);
  const [attachments, setAttachments] = useState(request.attachments);
  const [status, setStatus] = useState<"idle" | "dirty" | "saving" | "saved" | "sending">(
    request.draftId || request.draftMessageId ? "saved" : "idle",
  );
  const [error, setError] = useState<string | null>(null);
  const draftId = useRef(request.draftId);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const autosaveTimer = useRef<number | undefined>(undefined);
  const fileInput = useRef<HTMLInputElement>(null);
  const threadId = useRef(request.seed.threadId);

  const resolveAttachments = async (list: readonly ComposeAttachment[]) => {
    const resolved = await Promise.all(
      list.map(async (attachment) => {
        if (attachment.bytes || !attachment.source) return attachment;
        const data =
          attachment.source.data ??
          (await getAttachment(attachment.source.messageId, attachment.source.attachmentId ?? ""));
        const { source: _source, ...rest } = attachment;
        return { ...rest, bytes: base64UrlToBytes(data) };
      }),
    );
    setAttachments((current) =>
      current.map(
        (attachment) => resolved.find((entry) => entry.key === attachment.key) ?? attachment,
      ),
    );
    return resolved;
  };

  const buildRaw = async () => {
    const resolved = await resolveAttachments(attachments);
    const mime = buildMimeMessage(
      {
        to: parseAddressList(to),
        cc: parseAddressList(cc),
        bcc: parseAddressList(bcc),
        subject,
        text,
        inReplyTo: request.seed.inReplyTo,
        references: request.seed.references,
        attachments: resolved.map((attachment) => ({
          filename: attachment.filename,
          mimeType: attachment.mimeType,
          bytes: attachment.bytes ?? new Uint8Array(),
        })),
      },
      `panther-${randomUUID()}`,
    );
    return encodeRawMessage(mime);
  };

  const saveDraft = async (raw: string) => {
    if (draftId.current === undefined && request.draftMessageId) {
      const ids = await listDraftIdsByMessage();
      draftId.current = ids.get(request.draftMessageId);
    }
    const draft =
      draftId.current === undefined
        ? await createDraft(raw, threadId.current)
        : await updateDraft(draftId.current, raw, threadId.current);
    draftId.current = draft.id;
    if (threadId.current === undefined) threadId.current = draft.message?.threadId;
    onSaved(draft);
    return draft;
  };

  const save = () => {
    window.clearTimeout(autosaveTimer.current);
    autosaveTimer.current = undefined;
    const run = saving.current.then(async () => {
      setStatus("saving");
      const raw = await buildRaw();
      await saveDraft(raw);
      setStatus((value) => (value === "saving" ? "saved" : value));
    });
    saving.current = run.catch((cause: unknown) => {
      setStatus("dirty");
      setError(errorMessage(cause));
    });
    return run;
  };

  const markDirty = () => {
    setStatus("dirty");
    setError(null);
    window.clearTimeout(autosaveTimer.current);
    autosaveTimer.current = window.setTimeout(() => void save(), AUTOSAVE_MS);
  };

  const flushOnUnmount = useEffectEvent(() => {
    if (autosaveTimer.current === undefined || status !== "dirty") return;
    void save();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves unsaved edits to Gmail when the composer goes away
  useEffect(() => () => flushOnUnmount(), []);

  const send = async () => {
    const recipients = [to, cc, bcc].flatMap((value) => parseAddressList(value));
    const invalid = [to, cc, bcc].flatMap(invalidAddresses);
    if (recipients.length === 0) return setError("Add at least one recipient.");
    if (invalid.length > 0) {
      return setError(
        `Check ${invalid.map((address) => address.email || address.name).join(", ")}.`,
      );
    }
    const total = attachments.reduce((sum, attachment) => sum + attachment.size, 0);
    if (total > MAX_ATTACHMENT_BYTES) return setError("Attachments must total 20 MB or less.");
    window.clearTimeout(autosaveTimer.current);
    autosaveTimer.current = undefined;
    setStatus("sending");
    setError(null);
    const sent = await saving.current
      .then(async () => {
        const raw = await buildRaw();
        const draft = await saveDraft(raw);
        await sendDraft(draft.id, raw, threadId.current);
        return true;
      })
      .catch((cause: unknown) => {
        setError(errorMessage(cause));
        return false;
      });
    if (!sent) {
      setStatus("dirty");
      return;
    }
    toastManager.add(stackedThreadToast({ type: "success", title: "Message sent" }));
    onSent();
  };

  const addFiles = async (files: FileList | null) => {
    if (!files) return;
    const added = await Promise.all(
      [...files].map(async (file) => ({
        key: randomUUID(),
        filename: file.name,
        mimeType: file.type || "application/octet-stream",
        size: file.size,
        bytes: new Uint8Array(await file.arrayBuffer()),
      })),
    );
    setAttachments((current) => [...current, ...added]);
    markDirty();
  };

  const close = () => {
    if (status === "dirty") void save();
    onClose();
  };

  const busy = status === "sending";
  const statusLabel =
    status === "saving"
      ? "Saving…"
      : status === "saved"
        ? "Draft saved"
        : status === "sending"
          ? "Sending…"
          : "";

  return (
    <section
      aria-label={request.title}
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border bg-card text-card-foreground",
        request.placement === "standalone" && "min-h-0 flex-1",
      )}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          void send();
        }
        if (event.key === "Escape") {
          event.preventDefault();
          close();
        }
      }}
    >
      <header className="flex items-center gap-2 border-b bg-muted px-3 py-1.5 text-muted-foreground text-xs">
        <span className="min-w-0 flex-1 truncate font-medium">{request.title}</span>
        <span aria-live="polite">{statusLabel}</span>
        <Button size="icon-xs" variant="ghost" aria-label="Close" onClick={close}>
          <XIcon />
        </Button>
      </header>
      <ComposerField label="To">
        <div className="min-w-0 flex-1">
          <Input
            unstyled
            value={to}
            autoFocus={request.seed.to.length === 0}
            aria-label="To"
            onChange={(event) => {
              setTo(event.target.value);
              markDirty();
            }}
          />
        </div>
        {showCopies ? null : (
          <Button size="xs" variant="ghost-muted" onClick={() => setShowCopies(true)}>
            Cc Bcc
          </Button>
        )}
      </ComposerField>
      {showCopies ? (
        <>
          <ComposerField label="Cc">
            <div className="min-w-0 flex-1">
              <Input
                unstyled
                value={cc}
                aria-label="Cc"
                onChange={(event) => {
                  setCc(event.target.value);
                  markDirty();
                }}
              />
            </div>
          </ComposerField>
          <ComposerField label="Bcc">
            <div className="min-w-0 flex-1">
              <Input
                unstyled
                value={bcc}
                aria-label="Bcc"
                onChange={(event) => {
                  setBcc(event.target.value);
                  markDirty();
                }}
              />
            </div>
          </ComposerField>
        </>
      ) : null}
      <ComposerField label="Subject">
        <div className="min-w-0 flex-1">
          <Input
            unstyled
            value={subject}
            aria-label="Subject"
            onChange={(event) => {
              setSubject(event.target.value);
              markDirty();
            }}
          />
        </div>
      </ComposerField>
      <div
        className={cn("flex min-h-0 flex-col p-2", request.placement === "standalone" && "flex-1")}
      >
        <Textarea
          unstyled
          rows={request.placement === "standalone" ? 14 : 8}
          value={text}
          autoFocus={request.seed.to.length > 0}
          aria-label="Message"
          onChange={(event) => {
            setText(event.target.value);
            markDirty();
          }}
          onFocus={(event) => {
            if (request.seed.text.startsWith("\n")) event.currentTarget.setSelectionRange(0, 0);
          }}
        />
      </div>
      {attachments.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5 px-3 pb-2" aria-label="Attachments">
          {attachments.map((attachment) => (
            <li
              key={attachment.key}
              className="flex items-center gap-1.5 rounded-md border bg-muted py-0.5 ps-2 pe-0.5 text-xs"
            >
              <PaperclipIcon className="size-3 text-muted-foreground" />
              <span className="max-w-48 truncate">{attachment.filename}</span>
              <span className="text-muted-foreground">{formatSize(attachment.size)}</span>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Remove ${attachment.filename}`}
                onClick={() => {
                  setAttachments((current) =>
                    current.filter((entry) => entry.key !== attachment.key),
                  );
                  markDirty();
                }}
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="px-3 pb-2 text-destructive-foreground text-xs">
          {error}
        </p>
      ) : null}
      <footer className="flex items-center gap-1.5 border-t px-3 py-2">
        <Button size="sm" disabled={busy} onClick={() => void send()}>
          <SendIcon />
          Send
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Attach files"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          <PaperclipIcon />
        </Button>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            void addFiles(event.currentTarget.files);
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

function ComposerField({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-1 border-b ps-3 pe-2 text-sm">
      <span className="w-14 shrink-0 text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}
