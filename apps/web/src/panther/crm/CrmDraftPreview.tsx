import { useState } from "react";

import { Button } from "../../components/ui/button";
import { MailHtmlFrame } from "../mail/MailHtmlFrame";
import { LinkedText } from "../mail/MailMessageView";
import { prepareMailHtml } from "../mail/mailHtml";
import { type CrmDraft } from "./crmApi";
import { splitPlaceholders } from "./crmModel";

export function CrmDraftPreview({ draft }: { readonly draft: CrmDraft }) {
  return (
    <DraftPreview
      key={draft.version}
      body={draft.bodyHtml ?? draft.bodyText ?? ""}
      html={draft.bodyHtml !== null && draft.bodyHtml !== undefined}
      placeholderFormat={draft.placeholderFormat}
    />
  );
}

const NO_INLINE_IMAGES = new Map<string, string>();

function CrmDraftHtml({ html }: { readonly html: string }) {
  const [showRemoteImages, setShowRemoteImages] = useState(false);
  const prepared = prepareMailHtml(html, { showRemoteImages, inlineImages: NO_INLINE_IMAGES });
  return (
    <div className="min-w-0 overflow-hidden">
      {!showRemoteImages && prepared.remoteImageCount ? (
        <Button
          size="xs"
          variant="outline"
          className="mb-2"
          onClick={() => setShowRemoteImages(true)}
        >
          Load external images
        </Button>
      ) : null}
      <MailHtmlFrame prepared={prepared} />
    </div>
  );
}

function DraftPreview({
  body,
  html,
  placeholderFormat,
}: {
  readonly body: string;
  readonly html: boolean;
  readonly placeholderFormat: number;
}) {
  const parts = splitPlaceholders(body, placeholderFormat);
  if (html) {
    const marked = parts
      .map((part) => (part.placeholder ? `<mark>${part.text}</mark>` : part.text))
      .join("");
    return (
      <div className="px-3 py-3 @lg/reader:px-4">
        <CrmDraftHtml html={marked} />
      </div>
    );
  }
  return (
    <div className="min-w-0 whitespace-pre-wrap wrap-anywhere px-3 py-3 @lg/reader:px-4 text-sm leading-relaxed">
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
