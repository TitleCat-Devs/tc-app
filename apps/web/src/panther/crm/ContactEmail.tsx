import { CheckIcon, CopyIcon, MailIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Button, InlineButton } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { toastManager } from "../../components/ui/toast";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { randomUUID } from "../../lib/utils";
import { connectAccount } from "../connections/connections";
import { MailComposer, type MailComposerHandle } from "../mail/MailComposer";
import { useMailAccount } from "../mail/mailStore";
import { currentMailbox, invalidateMailSync, mailboxSignal } from "../mail/mailSync";
import { titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { useTitlecatQuery } from "../useTitlecatQuery";

// Each CRM field should seed exactly one recipient, never a list or a header.
const ADDRESS = /^[^\s@,;:<>"]+@[^\s@,;:<>"]+\.[^\s@,;:<>"]+$/;

export function ContactEmail({
  email,
  compact = false,
}: {
  readonly email: string;
  readonly compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: "Couldn’t copy the email address" }),
  });
  const write = {
    "aria-label": `Email ${email}`,
    "aria-haspopup": "dialog" as const,
    title: `Write to ${email}`,
    onClick: () => setOpen(true),
  };
  return (
    <div className="flex items-center gap-1">
      {!ADDRESS.test(email) ? (
        compact ? null : (
          <span className="wrap-anywhere">{email}</span>
        )
      ) : compact ? (
        <Button size="icon-sm" variant="ghost-muted" {...write}>
          <MailIcon />
        </Button>
      ) : (
        <div className="min-w-0 wrap-anywhere [--inline-button-text-align:start] [--inline-button-white-space:normal]">
          <InlineButton {...write}>
            <MailIcon aria-hidden className="me-1 size-4 shrink-0" />
            {email}
          </InlineButton>
        </div>
      )}
      <Button
        size="icon-sm"
        variant="ghost-muted"
        aria-label={isCopied ? "Address copied" : `Copy ${email}`}
        title={isCopied ? "Address copied" : "Copy email address"}
        onClick={() => copyToClipboard(email)}
      >
        {isCopied ? <CheckIcon /> : <CopyIcon />}
      </Button>
      {open ? <ContactMessage email={email} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function ContactMessage({
  email,
  onClose,
}: {
  readonly email: string;
  readonly onClose: () => void;
}) {
  const closeEditor = useRef<MailComposerHandle>(null);
  const [key] = useState(() => randomUUID());
  const account = useMailAccount();
  const profile = useTitlecatQuery("crm-compose-sender", async () => {
    try {
      const { email } = await currentMailbox();
      return { email, signal: mailboxSignal() };
    } catch (error) {
      const code = titlecatErrorCode(error);
      if (code === "not_connected" || code === "missing_scope" || code === "reconnect_required")
        return null;
      throw error;
    }
  });
  const verified = profile.status === "ready" ? profile.data : undefined;
  const changed = verified && (verified.signal.aborted || verified.email !== account);
  const sender = verified && !changed && ADDRESS.test(verified.email) ? verified.email : null;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) (closeEditor.current?.close ?? onClose)();
      }}
    >
      <DialogPopup showCloseButton={!sender}>
        <DialogHeader>
          <DialogTitle>New message</DialogTitle>
          <DialogDescription>
            {sender ? `Gmail account ${sender}` : `To ${email}`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {sender ? (
            <MailComposer
              request={{
                key,
                myEmail: sender,
                title: "Autosaves to Gmail drafts",
                placement: "inline",
                seed: { to: [{ name: "", email }], cc: [], subject: "", text: "" },
                attachments: [],
              }}
              editorRef={closeEditor}
              inDialog
              onClose={onClose}
              onSaved={(draft) => invalidateMailSync(draft.message.threadId)}
              onSent={onClose}
            />
          ) : profile.status === "loading" ? (
            <p role="status" className="text-muted-foreground text-sm">
              Checking your Google account…
            </p>
          ) : (
            <>
              <p role="alert" className="text-sm">
                {verified === null
                  ? "Connect Google to write from your own Gmail account."
                  : changed
                    ? "Your Google account changed. Check Drafts in the original account before starting again."
                    : "Couldn’t verify your Gmail address. Try again before writing."}
              </p>
              <div className="flex flex-wrap gap-2">
                {verified === null ? (
                  <Button size="sm" onClick={() => void connectAccount("google", profile.reload)}>
                    Connect Google
                  </Button>
                ) : null}
                <Button size="sm" variant="outline" onClick={profile.reload}>
                  Retry
                </Button>
              </div>
            </>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
