import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { randomUUID } from "../../lib/utils";
import { connectAccount } from "../connections/connections";
import { GmailDraftComposer, type GmailDraftComposerHandle } from "./GmailDraftComposer";
import { useMailAccount } from "./mailStore";
import { currentMailbox, invalidateMailSync, mailboxSignal } from "./mailSync";
import { titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { useTitlecatQuery } from "../useTitlecatQuery";

// Accept one visible address. A mail link cannot add hidden recipients or reply headers.
export const SINGLE_ADDRESS = /^[^\s@,;:<>"]+@[^\s@,;:<>"]+\.[^\s@,;:<>"]+$/;

interface MessageTarget {
  readonly email: string;
  readonly subject?: string;
  readonly text?: string;
}

export function useMailto() {
  const [target, setTarget] = useState<MessageTarget | null>(null);
  const openMailto = (href: string) => {
    const url = URL.parse(href);
    if (url?.protocol !== "mailto:") return false;
    let email: string;
    try {
      email = decodeURIComponent(url.pathname);
    } catch {
      return false;
    }
    if (!SINGLE_ADDRESS.test(email)) return false;
    setTarget({
      email,
      subject: (url.searchParams.get("subject") ?? "").replace(/[\r\n]+/g, " "),
      text: url.searchParams.get("body") ?? "",
    });
    return true;
  };
  return {
    openMailto,
    dialog: target && <NewMailDialog {...target} onClose={() => setTarget(null)} />,
  };
}

export function NewMailDialog({
  email,
  subject = "",
  text = "",
  onClose,
}: MessageTarget & { readonly onClose: () => void }) {
  const closeEditor = useRef<GmailDraftComposerHandle>(null);
  const [key] = useState(() => randomUUID());
  const account = useMailAccount();
  const profile = useTitlecatQuery("mail-compose-sender", async () => {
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
  const sender =
    verified && !changed && SINGLE_ADDRESS.test(verified.email) ? verified.email : null;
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
            <GmailDraftComposer
              request={{
                key,
                myEmail: sender,
                title: "Autosaves to Gmail drafts",
                placement: "inline",
                seed: { to: [{ name: "", email }], cc: [], subject, text },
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
