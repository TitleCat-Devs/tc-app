import { DownloadIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { formatBytes } from "@t3tools/shared/formatBytes";

import { Button } from "../../components/ui/button";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { errorMessage } from "../errorMessage";
import { FileViewer, type FileViewerSource } from "../files/FileViewer";
import { titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { formatMailDate } from "./compose";
import { getAttachment } from "./gmailApi";
import { base64UrlToBytes, displayName, type MailAttachment, type ParsedMessage } from "./mime";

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

/** A mail attachment in the shared file viewer, with who sent it and when. */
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
  const [source, setSource] = useState<FileViewerSource>({ status: "loading" });
  const [refused, setRefused] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the attachment from Gmail and drops it, and its object URL, once the viewer closes
  useEffect(() => {
    const controller = new AbortController();
    let url: string | null = null;
    attachmentBlob(message.id, attachment, controller.signal).then(
      (blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setSource({ status: "ready", blob, url });
      },
      (cause: unknown) => {
        if (controller.signal.aborted) return;
        setRefused(tooLarge(cause));
        setSource({ status: "error", message: failureMessage(cause, attachment) });
      },
    );
    return () => {
      controller.abort();
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [message.id, attachment]);
  const sender = message.from ? displayName(message.from) : "Unknown sender";
  return (
    <FileViewer
      name={attachment.filename}
      mimeType={attachment.mimeType}
      sizeBytes={attachment.size}
      source={source}
      byline={
        <>
          {avatar}
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-sm">{sender}</p>
            <p className="truncate text-xs opacity-70">
              {formatMailDate(message.date)} – {attachment.filename}
            </p>
          </div>
        </>
      }
      onDownload={refused ? undefined : () => void downloadAttachment(message.id, attachment)}
      unavailable={
        <>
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
            render={
              <a
                href={`https://mail.google.com/mail/?authuser=${encodeURIComponent(myEmail)}#all/${message.threadId}`}
                target="_blank"
                rel="noreferrer noopener"
              />
            }
          >
            <ExternalLinkIcon />
            Open in Gmail
          </Button>
        </>
      }
      onClose={onClose}
    />
  );
}
