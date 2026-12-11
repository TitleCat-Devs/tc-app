import { formatBytes } from "@t3tools/shared/formatBytes";
import { DownloadIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { AttachmentFilePreview } from "../../components/files/AttachmentFilePreview";
import { FileSurfaceAction, FileSurfaceLoading } from "../../components/files/fileSurfaceChrome";
import { Button } from "../../components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { errorMessage } from "../errorMessage";
import { titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { formatMailDate } from "./compose";
import { getAttachment } from "./gmailApi";
import { base64UrlToBytes, displayName, type MailAttachment, type ParsedMessage } from "./mime";

type AttachmentSource =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly blob: Blob }
  | { readonly status: "error"; readonly message: string; readonly refused: boolean };

async function attachmentBlob(messageId: string, attachment: MailAttachment, signal?: AbortSignal) {
  const data =
    attachment.data ?? (await getAttachment(messageId, attachment.attachmentId ?? "", signal));
  return new Blob([base64UrlToBytes(data).slice().buffer], {
    type: attachment.mimeType || "application/octet-stream",
  });
}

// The admin server's Gmail proxy refuses responses over about 2 MB, which base64 reaches at ~1.5 MB.
const tooLarge = (cause: unknown) => titlecatErrorCode(cause) === "too_large";

function failureMessage(cause: unknown, attachment: MailAttachment) {
  return tooLarge(cause)
    ? `This attachment is ${formatBytes(attachment.size)}, too large to open through TitleCat. Open it in Gmail instead.`
    : errorMessage(cause);
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function downloadAttachment(messageId: string, attachment: MailAttachment) {
  try {
    save(await attachmentBlob(messageId, attachment), attachment.filename);
  } catch (cause) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: `Could not download ${attachment.filename}`,
        description: failureMessage(cause, attachment),
      }),
    );
  }
}

/** A mail attachment in a dialog backed by upstream's AttachmentFilePreview, with sender details. */
export function MailAttachmentViewer({
  message,
  attachment,
  myEmail,
  avatar,
  onClose,
}: {
  readonly message: ParsedMessage;
  readonly myEmail: string;
  readonly attachment: MailAttachment;
  readonly avatar: ReactNode;
  readonly onClose: () => void;
}) {
  const [source, setSource] = useState<AttachmentSource>({ status: "loading" });
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the attachment from Gmail and cancels the request once the viewer closes
  useEffect(() => {
    const controller = new AbortController();
    attachmentBlob(message.id, attachment, controller.signal).then(
      (blob) => {
        if (controller.signal.aborted) return;
        setSource({ status: "ready", blob });
      },
      (cause: unknown) => {
        if (controller.signal.aborted) return;
        setSource({
          status: "error",
          message: failureMessage(cause, attachment),
          refused: tooLarge(cause),
        });
      },
    );
    return () => {
      controller.abort();
    };
  }, [message.id, attachment]);

  const sender = message.from ? displayName(message.from) : "Unknown sender";
  const refused = source.status === "error" && source.refused;
  const gmailUrl = `https://mail.google.com/mail/?authuser=${encodeURIComponent(myEmail)}#all/${message.threadId}`;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="h-[92dvh] max-w-6xl overflow-hidden"
      >
        <DialogTitle className="sr-only">{attachment.filename}</DialogTitle>
        <header className="flex shrink-0 items-center gap-3 border-b bg-background px-4 py-2.5">
          {avatar}
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-sm">{sender}</p>
            <p className="truncate text-muted-foreground text-xs">
              {[
                formatMailDate(message.date),
                attachment.filename,
                attachment.size > 0 ? formatBytes(attachment.size) : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <div ref={setActionsSlot} className="flex shrink-0 items-center gap-0.5 empty:hidden" />
          {source.status !== "ready" && !refused ? (
            <FileSurfaceAction
              label="Download"
              onPress={() => void downloadAttachment(message.id, attachment)}
            >
              <DownloadIcon className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
          <FileSurfaceAction label="Close" onPress={onClose}>
            <XIcon className="size-3.5" />
          </FileSurfaceAction>
        </header>
        {source.status === "ready" ? (
          <AttachmentFilePreview
            name={attachment.filename}
            mimeType={attachment.mimeType}
            sizeBytes={attachment.size}
            file={source.blob}
            actionsTarget={actionsSlot}
          />
        ) : source.status === "error" ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 bg-background px-6 text-center">
            <p className="font-medium text-sm">Can't show this file here</p>
            <p className="max-w-sm text-muted-foreground text-xs leading-relaxed">
              {source.message}
            </p>
            <div className="mt-3 flex gap-2">
              {refused ? null : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void downloadAttachment(message.id, attachment)}
                >
                  <DownloadIcon />
                  Download
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                render={<a href={gmailUrl} target="_blank" rel="noreferrer noopener" />}
              >
                <ExternalLinkIcon />
                Open in Gmail
              </Button>
            </div>
          </div>
        ) : (
          <FileSurfaceLoading className="bg-background" />
        )}
      </DialogPopup>
    </Dialog>
  );
}
