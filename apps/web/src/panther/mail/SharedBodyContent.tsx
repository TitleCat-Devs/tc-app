import { formatBytes } from "@t3tools/shared/formatBytes";
import { PaperclipIcon } from "lucide-react";
import type { CrmActivity } from "../crm/crmApi";
import { MailContent, type MailImage } from "./MailMessageView";
import { sharedAttachmentUrl } from "./sharedMail";
import { fetchSharedImage, type MailImageSource, type SharedBody } from "./sharedMailApi";

export function ActivityMailContent({ activity }: { readonly activity: CrmActivity }) {
  const { data } = activity;
  return (
    <SharedBodyContent
      messageId={activity.id}
      source="activity"
      content={{
        body: data.text ?? "",
        ...(data.html && { html: data.html }),
        truncated: data.truncated ?? false,
        attachments: (data.attachments ?? []).map((file) => ({
          ...file,
          size: file.size ?? 0,
          url: file.url ?? null,
        })),
      }}
    />
  );
}

export function SharedBodyContent({
  content,
  messageId,
  source,
}: {
  readonly content: SharedBody;
  readonly messageId: string;
  readonly source?: MailImageSource;
}) {
  const images = new Map<string, MailImage>();
  for (const { contentId, image } of content.attachments) {
    if (source && contentId && image) {
      images.set(contentId, (signal) => fetchSharedImage(source, messageId, image, signal));
    }
  }
  return (
    <MailContent
      key={messageId}
      messageId={messageId}
      html={content.html}
      text={content.body}
      images={images}
      inspectRecords={!!source}
    >
      {(inline) => {
        const files = content.attachments.filter(
          (file) => !file.contentId || !inline.has(file.contentId),
        );
        return (
          <>
            {content.truncated && !content.html ? (
              <p className="text-muted-foreground text-xs">
                Showing the first part of this long message.
              </p>
            ) : null}
            {files.length > 0 ? (
              <ul className="flex flex-wrap gap-2" aria-label="Attachments">
                {files.map((file) => {
                  const url = sharedAttachmentUrl(file.url);
                  return (
                    <li
                      key={url ?? `${file.name}:${file.size}`}
                      className="flex min-h-8 min-w-0 items-center gap-2 text-sm"
                    >
                      <PaperclipIcon className="size-4 shrink-0 text-muted-foreground" />
                      {url ? (
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-info-foreground underline-offset-2 wrap-anywhere hover:underline focus-visible:underline"
                        >
                          {file.name}
                        </a>
                      ) : (
                        <span className="wrap-anywhere">{file.name} (unavailable)</span>
                      )}
                      <span className="shrink-0 text-muted-foreground text-xs">
                        {formatBytes(file.size)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </>
        );
      }}
    </MailContent>
  );
}
