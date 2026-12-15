import { PaperclipIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Textarea } from "../../components/ui/textarea";
import { toastManager } from "../../components/ui/toast";
import { escapeHtml } from "../escapeHtml";
import { MailHtmlFrame } from "../mail/MailHtmlFrame";
import { LinkedText } from "../mail/MailMessageView";
import { prepareMailHtml } from "../mail/mailHtml";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { draftAttachmentUrl, type CrmDraft } from "./crmApi";
import { splitPlaceholders } from "./crmModel";

async function downloadAttachment(draftId: string, fileId: string) {
  const controller = new AbortController();
  const unsubscribe = onTitlecatSessionReset(() => controller.abort());
  let tab: Window | null = null;
  try {
    const shell = window.desktopBridge;
    if (!shell) {
      tab = window.open("about:blank", "_blank");
      if (!tab) throw new Error("Allow pop-ups to download this file.");
      tab.opener = null;
    }
    const url = await draftAttachmentUrl(draftId, fileId, controller.signal);
    controller.signal.throwIfAborted();
    if (shell) await shell.openExternal(url);
    else tab?.location.replace(url);
  } catch {
    tab?.close();
    if (!controller.signal.aborted) {
      toastManager.add({
        type: "error",
        title: "Couldn’t download the attachment",
        description: "Check file access and allow pop-ups, then try again.",
      });
    }
  } finally {
    unsubscribe();
  }
}

export function CrmDraftBody({
  draft,
  body,
  editing,
  disabled,
  onChange,
}: {
  readonly draft: CrmDraft;
  readonly body: string;
  readonly editing: boolean;
  readonly disabled: boolean;
  readonly onChange: (body: string) => void;
}) {
  const bodyChanged = body !== (draft.bodyText ?? "");
  const previewHtml = bodyChanged
    ? draft.signatureHtml
      ? `<div>${escapeHtml(body).replace(/\r\n?|\n/g, "<br>")}</div>${draft.signatureHtml}`
      : null
    : draft.bodyHtml;

  return (
    <div className="flex flex-col gap-3">
      {editing ? (
        <>
          {draft.bodyHtml ? (
            <p className="text-muted-foreground text-xs">
              Editing replaces body formatting. The signature and quoted messages stay in place.
            </p>
          ) : null}
          <Textarea
            autoFocus
            aria-label="Body"
            rows={14}
            value={body}
            maxLength={100000}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
          />
        </>
      ) : (
        <DraftPreview
          key={draft.version}
          body={previewHtml ?? body}
          html={previewHtml !== null}
          placeholderFormat={draft.placeholderFormat}
        />
      )}
      {draft.attachments.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {draft.attachments.map((file) => (
            <li key={file.id} className="min-w-0">
              <Button
                size="sm"
                variant="outline"
                aria-label={`Download ${file.name}`}
                onClick={() => void downloadAttachment(draft.id, file.id)}
              >
                <PaperclipIcon />
                <span className="max-w-48 truncate">{file.name}</span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const NO_INLINE_IMAGES = new Map<string, string>();

function DraftPreview({
  body,
  html,
  placeholderFormat,
}: {
  readonly body: string;
  readonly html: boolean;
  readonly placeholderFormat: number;
}) {
  const [showRemoteImages, setShowRemoteImages] = useState(false);
  const parts = splitPlaceholders(body, placeholderFormat);
  if (html) {
    const marked = parts
      .map((part) => (part.placeholder ? `<mark>${part.text}</mark>` : part.text))
      .join("");
    const prepared = prepareMailHtml(marked, { showRemoteImages, inlineImages: NO_INLINE_IMAGES });
    return (
      <div className="min-w-0 overflow-hidden border-t border-border/70 pt-4">
        {!showRemoteImages && prepared.remoteImageCount ? (
          <Button size="xs" variant="outline" onClick={() => setShowRemoteImages(true)}>
            Load external images
          </Button>
        ) : null}
        <MailHtmlFrame prepared={prepared} />
      </div>
    );
  }
  return (
    <div className="min-w-0 whitespace-pre-wrap wrap-anywhere border-t border-border/70 pt-4 text-sm leading-relaxed">
      {parts.map((part, index) =>
        part.placeholder ? (
          // oxlint-disable-next-line react/no-array-index-key -- parts are positional and rebuilt from the text
          <mark key={index} className="rounded-sm bg-warning/16 px-0.5 text-warning-foreground">
            {part.text}
          </mark>
        ) : (
          // oxlint-disable-next-line react/no-array-index-key -- parts are positional and rebuilt from the text
          <LinkedText key={index} text={part.text} />
        ),
      )}
    </div>
  );
}
