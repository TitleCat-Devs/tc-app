import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { DownloadIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { AttachmentFilePreview } from "../../components/files/AttachmentFilePreview";
import { FileSurfaceAction, FileSurfaceLoading } from "../../components/files/fileSurfaceChrome";
import { Button } from "../../components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../components/ui/dialog";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { errorMessage } from "../errorMessage";
import { IconAction } from "../ui/IconAction";
import { ADD_TO_THREAD_TOOLTIP } from "@t3tools/shared/panther/addToThread";
import { AddToThreadIcon } from "../AddToThreadIcon";
import { emailItemIds, emailItemRef } from "../links/itemRef";
import { workObject, workObjectRefs } from "../objects/workObject";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { mailboxSignal } from "./mailSync";
import { titlecatSessionId, titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { formatMailDate } from "./compose";
import { getAttachment } from "./gmailApi";
import {
  base64UrlToBytes,
  bytesToBase64Url,
  displayName,
  type MailAttachment,
  type ParsedMessage,
} from "./mime";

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

function assertCompleteFile(file: Blob, expectedSize: number) {
  if (!file.size || (expectedSize > 0 && file.size !== expectedSize)) {
    throw new Error("Gmail did not return the complete file. Try opening the attachment again.");
  }
  if (file.size > PROVIDER_SEND_TURN_MAX_FILE_BYTES) {
    throw new Error(
      "This file exceeds the attachment limit of " +
        formatBytes(PROVIDER_SEND_TURN_MAX_FILE_BYTES) +
        ".",
    );
  }
}

export function AddMailFile({
  message,
  attachment,
  preview,
  onAdded,
}: {
  readonly message: ParsedMessage;
  readonly attachment: MailAttachment;
  readonly preview?: Blob;
  readonly onAdded?: () => void;
}) {
  const panel = usePantherPanelHost();
  const add = useAddItemsToThread();
  const active = panel?.active !== false;
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ scope: string; controller: AbortController } | null>(null);
  const cancel = () => pending.current?.controller.abort();

  const scope = JSON.stringify([
    active,
    message.id,
    attachment.attachmentId,
    attachment.filename,
    panel?.threadRef?.threadId,
    panel?.threadRef?.environmentId,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop a Gmail file read when the reader, current thread or selected message changes
  useEffect(
    () => () => {
      if (pending.current?.scope === scope) pending.current.controller.abort();
    },
    [scope],
  );

  const attach = (newThread: boolean) => {
    const login = titlecatSessionId();
    if (!active || !login || pending.current) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, mailboxSignal()]);
    const current = () => !signal.aborted && titlecatSessionId() === login;
    pending.current = { scope, controller };
    setBusy(true);
    const prepare = async () => {
      const file = preview ?? (await attachmentBlob(message.id, attachment, signal));
      if (!current()) return;
      assertCompleteFile(file, attachment.size);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!current()) return;
      const ref = emailItemRef([message], message.threadId, message.subject);
      const object = workObject({
        kind: "email",
        title: attachment.filename,
        ref,
        body: "",
        details: {
          source: "Gmail attachment",
          complete: true,
          mailFile: {
            mimeType: file.type || "application/octet-stream",
            data: bytesToBase64Url(bytes),
          },
          emailIds: emailItemIds(ref, [message]).slice(1),
        },
      });
      // Opening a new draft unmounts the reader. Its authentication and mailbox guards still apply.
      pending.current = null;
      const destination = await add({
        objects: [object],
        links: workObjectRefs(object),
        isCurrent: current,
        newThread,
      });
      if (destination && current()) onAdded?.();
    };
    return prepare()
      .catch((cause) => {
        if (current())
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Couldn’t add the file",
              description: failureMessage(cause, attachment),
            }),
          );
      })
      .finally(() => {
        if (pending.current?.controller === controller) pending.current = null;
        setBusy(false);
      });
  };

  const label = busy
    ? "Cancel adding " + attachment.filename
    : "Add " + attachment.filename + " to thread";
  const tooltip = busy ? label : ADD_TO_THREAD_TOOLTIP;
  const Icon = busy ? XIcon : AddToThreadIcon;
  const onClick = (event: MouseEvent<HTMLButtonElement>) =>
    busy ? cancel() : void attach(event.shiftKey);
  if (preview) {
    // FileSurfaceAction omits the Shift modifier needed to add to a new thread.
    return (
      <SharedTooltipTrigger
        label={tooltip}
        render={<Button aria-label={label} size="icon-sm" variant="ghost" onClick={onClick} />}
      >
        <Icon className="size-3.5" />
      </SharedTooltipTrigger>
    );
  }
  return (
    <IconAction label={label} tooltip={tooltip} onClick={onClick}>
      <Icon />
    </IconAction>
  );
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
          {source.status === "ready" ? (
            <AddMailFile
              message={message}
              attachment={attachment}
              preview={source.blob}
              onAdded={onClose}
            />
          ) : null}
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
            <div className="mt-3 flex flex-wrap justify-center gap-2">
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
