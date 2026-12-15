import { SendIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { DialogFooter, DialogPanel } from "../../components/ui/dialog";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { formatMailDate } from "./compose";
import { prepareMailHtml } from "./mailHtml";
import { MailHtmlFrame } from "./MailHtmlFrame";
import { SharedMailError } from "./MailStates";
import {
  fetchSharedBody,
  fetchSharedThread,
  type SharedBody,
  type SharedMessage,
  type SupportDraft,
} from "./sharedMailApi";
import { SharedBodyContent } from "./SharedBodyContent";

const NO_IMAGES: ReadonlyMap<string, string> = new Map();

export function SupportPreview({
  draft,
  sender,
}: {
  readonly draft: SupportDraft;
  readonly sender: string;
}) {
  const addresses = [
    ["From", sender],
    ["To", draft.to],
    ["Cc", draft.cc],
    ["Bcc", draft.bcc],
    ["Subject", draft.subject],
    ["Attachments", draft.files.join(", ")],
  ] as const;
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-sm">
        {addresses.map(([key, value]) =>
          value ? (
            <div className="contents" key={key}>
              <dt className="text-muted-foreground text-xs">{key}</dt>
              <dd className="wrap-anywhere">{value}</dd>
            </div>
          ) : null,
        )}
      </dl>
      <div className="border-t pt-3">
        {draft.html ? (
          <MailHtmlFrame
            prepared={prepareMailHtml(draft.html, {
              showRemoteImages: false,
              inlineImages: NO_IMAGES,
            })}
          />
        ) : (
          <p className="whitespace-pre-wrap text-sm leading-6 wrap-anywhere">{draft.body}</p>
        )}
      </div>
    </div>
  );
}

async function reviewMessages(sender: string, draft: SupportDraft, signal: AbortSignal) {
  if (!draft.thread_id && !draft.reply_to) return [];
  const incomplete = "Couldn’t load the whole conversation. Reopen it before sending.";
  if (!draft.thread_id || !draft.reply_to) throw new Error(incomplete);
  const pages: { message: SharedMessage; content: SharedBody }[][] = [];
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let page: string | undefined;
  do {
    const thread = await fetchSharedThread(sender, draft.thread_id, signal, page, "text");
    if (!thread.messages.length || cursors.has(thread.next_page)) throw new Error(incomplete);
    const entries = [];
    for (const message of thread.messages) {
      if (ids.has(message.id)) throw new Error(incomplete);
      ids.add(message.id);
      if (ids.size > 500) throw new Error("This conversation is too long to review in Support.");
      if (message.truncated) throw new Error(incomplete);
      const content =
        message.body !== undefined && message.truncated === false && message.files?.length === 0
          ? { body: message.body, attachments: [], truncated: false }
          : await fetchSharedBody(sender, message.id, signal);
      if (content.truncated) throw new Error(incomplete);
      entries.push({ message, content });
    }
    pages.push(entries);
    page = thread.next_page;
    cursors.add(page);
  } while (page);
  if (!ids.has(draft.reply_to)) throw new Error(incomplete);
  return pages.reverse().flat();
}

export function SupportReview({
  sender,
  draft,
  busy,
  onEdit,
  onSend,
}: {
  readonly sender: string;
  readonly draft: SupportDraft;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onSend: (reviewedIds: readonly string[] | null) => void;
}) {
  const [reviewed, setReviewed] = useState<Awaited<ReturnType<typeof reviewMessages>> | null>(null);
  const context = useTitlecatQuery(
    `support-review:${sender}:${draft.id}:${draft.revision}`,
    (signal) => reviewMessages(sender, draft, signal),
  );
  const messages = context.status === "ready" ? context.data : [];
  const canSend =
    !busy && context.status === "ready" && (messages.length <= 1 || reviewed === messages);

  return (
    <>
      <DialogPanel>
        {context.status === "error" ? (
          <SharedMailError message={context.message} onRetry={context.reload} />
        ) : context.status === "loading" && draft.thread_id ? (
          <p role="status" className="text-muted-foreground text-sm">
            Checking the conversation…
          </p>
        ) : messages.length ? (
          <div className="divide-y divide-border">
            <h3 className="pb-2 font-semibold text-sm">
              Conversation · {messages.length} {messages.length === 1 ? "message" : "messages"}
            </h3>
            {messages.map(({ message, content }) => (
              <article key={message.id} className="space-y-2 py-3">
                <header className="space-y-0.5">
                  <p className="font-medium text-sm wrap-anywhere">
                    {message.id === draft.reply_to ? (
                      <span className="text-info-foreground">Replying to </span>
                    ) : (
                      <span className="text-muted-foreground">From </span>
                    )}
                    {message.from || "unknown sender"}
                  </p>
                  <p className="text-muted-foreground text-xs wrap-anywhere">
                    {formatMailDate(new Date(message.date))}
                    {message.subject && ` · ${message.subject}`}
                  </p>
                </header>
                <div className="space-y-2">
                  <SharedBodyContent content={content} messageId={message.id} />
                </div>
              </article>
            ))}
            {messages.length > 1 ? (
              <label className="flex min-h-12 cursor-pointer items-center gap-2.5 py-3 font-medium text-sm">
                <Checkbox
                  checked={reviewed === messages}
                  disabled={busy}
                  onCheckedChange={(checked) => setReviewed(checked ? messages : null)}
                />
                I reviewed all {messages.length} messages in this conversation.
              </label>
            ) : null}
            <h3 className="pt-4 font-semibold text-base">Your reply</h3>
          </div>
        ) : null}
        <SupportPreview draft={draft} sender={sender} />
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={onEdit}>
          Back to editing
        </Button>
        <Button
          data-agent-confirm="Sends this email from the shared Support account"
          disabled={!canSend}
          onClick={() => {
            if (canSend) onSend(draft.thread_id ? messages.map(({ message }) => message.id) : null);
          }}
        >
          <SendIcon />
          {busy ? "Sending…" : "Send from Support"}
        </Button>
      </DialogFooter>
    </>
  );
}
